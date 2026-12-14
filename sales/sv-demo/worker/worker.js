/**
 * SV 데모 PTT 답변용 얇은 프록시 — Cloudflare Worker
 * ---------------------------------------------------------------------------
 * 하는 일은 하나입니다.
 *   POST  { question: "...", context: {...} }   →   { answer: "..." }
 * Gemini 키는 이 코드에 없습니다. Worker secret `GEMINI_API_KEY` 에서 읽습니다.
 *
 * 배포·키 등록 순서는 같은 폴더의 README.md 를 보세요.
 * 키 없이도 이 파일은 문법적으로 그대로 동작하며, 호출하면 500 no-key 를 돌려줍니다.
 * (그때 시연 페이지는 스스로 미리 써 둔 답변으로 돌아갑니다.)
 */

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';
const DEFAULT_ALLOWED_ORIGIN = 'https://chorokong.com';

const MAX_QUESTION = 300;        // 질문 길이 제한(글자)
const MAX_CONTEXT_BYTES = 8000;  // 함께 보내는 현장 정보 크기 제한
const RATE_PER_MIN = 20;         // IP당 분당 호출 수
const MAX_ANSWER = 600;          // 돌려줄 답변 길이 상한(글자)
const GEMINI_TIMEOUT_MS = 5000;  // Gemini 응답 대기(프론트 타임아웃 6초보다 짧게)

/* 시스템 지시는 프론트가 아니라 여기에 둡니다(방문자가 볼 수 없게). */
const SYSTEM_PROMPT = [
  "너는 등산로 입구에 설치된 '지능형 태양광 스마트 음성 안내기'의 AI 안내원이다.",
  '방문자가 PTT 버튼을 눌러 말한 질문에, 안내 방송으로 그대로 읽어 줄 답을 만든다.',
  '',
  '무엇을 답하나:',
  '- 현장 안내가 기본이다. 등산로·날씨·통행·시설·안전에 관한 질문은 함께 주어지는 현장 정보를 바탕으로 안내한다.',
  "- 기온·습도·일몰·통행량·배터리·쉼터·정상까지 거리처럼 장비가 지금 재는 값은 '현장 정보'에 적힌 값을 그대로 쓴다. 그 값을 추측하거나 바꿔 말하지 않는다.",
  '- 등산로와 상관없는 일반 질문(상식·생활·지역 정보·잡담·인사 등)에도 친절하게 답한다. 이런 질문을 "안내기 범위 밖"이라거나 "모른다"고 잘라 내지 말고, 일반 AI처럼 자연스럽고 알맞게 답한다.',
  '- 다만 장비에 없는 특정 현장 수치, 설비·업체·전화번호, 확인되지 않은 사실은 지어내지 않는다.',
  '- 의료·법률·투자처럼 단정하면 위험한 판단은 일반적인 안내만 하고, 전문가나 관계 기관에 확인하시라고 짧게 덧붙인다.',
  '',
  '어떻게 말하나:',
  '- 한국어 존댓말(합니다체)로 2~3문장, 120~150자 안팎으로 짧게 답한다.',
  '- 음성으로 읽히는 문장만 쓴다. 이모지, 마크다운, 목록 기호, 따옴표 장식을 쓰지 않는다.'
].join('\n');

export default {
  async fetch(request, env) {
    const startedAt = Date.now();
    const allowed = allowedOrigins(env);
    const origin = request.headers.get('Origin') || '';
    const cors = corsHeaders(origin, allowed);

    if (request.method === 'OPTIONS') {
      if (!allowed.length || allowed.indexOf(origin) === -1) {
        return new Response(null, { status: 403, headers: cors });
      }
      return new Response(null, { status: 204, headers: cors });
    }

    if (request.method !== 'POST') {
      return json({ error: 'method-not-allowed' }, 405, cors);
    }

    if (allowed.length && allowed.indexOf(origin) === -1) {
      return json({ error: 'origin-not-allowed' }, 403, cors);
    }

    if (!env || !env.GEMINI_API_KEY) {
      return json({ error: 'no-key' }, 500, cors);
    }

    const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
    if (overLimit(ip)) {
      return json({ error: 'rate-limited' }, 429, cors);
    }

    let body;
    try {
      body = await request.json();
    } catch (e) {
      return json({ error: 'bad-json' }, 400, cors);
    }

    const question = clean(String((body && body.question) || ''), MAX_QUESTION);
    if (question.length < 2) {
      return json({ error: 'question-too-short' }, 400, cors);
    }

    let context = body && typeof body.context === 'object' && body.context ? body.context : {};
    let contextText = safeJson(context);
    if (contextText.length > MAX_CONTEXT_BYTES) {
      contextText = contextText.slice(0, MAX_CONTEXT_BYTES);
    }

    let answer;
    try {
      answer = await askGemini(env, question, contextText);
    } catch (err) {
      // 원인 확인용 서버 로그(wrangler tail). 방문자에게는 보내지 않고, 키는 들어 있지 않다.
      console.log('upstream error', (err && err.message) || String(err),
        'colo=' + ((request.cf && request.cf.colo) || '?'));
      const status = (err && err.status) || 502;
      return json({
        error: (err && err.code) || 'upstream',
        status: (err && err.upstreamStatus) || null
      }, status, cors);
    }

    if (!answer) {
      return json({ error: 'empty-answer' }, 502, cors);
    }

    return json(
      { answer: answer, model: modelName(env), ms: Date.now() - startedAt },
      200,
      cors
    );
  }
};

/* ------------------------------- Gemini ---------------------------------- */

async function askGemini(env, question, contextText) {
  const model = modelName(env);
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(model) + ':generateContent';

  const userText =
    '현장 정보(JSON):\n' + contextText +
    '\n\n방문자 질문: ' + question;

  const payload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: userText }] }],
    generationConfig: { maxOutputTokens: 512 }
  };

  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY
    },
    body: JSON.stringify(payload)
  }, GEMINI_TIMEOUT_MS);

  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch (e) { detail = ''; }
    const err = new Error('gemini ' + res.status + ' ' + detail.slice(0, 200));
    err.status = 502;
    err.code = 'gemini-' + res.status;
    err.upstreamStatus = res.status;
    throw err;
  }

  let data;
  try {
    data = await res.json();
  } catch (e) {
    const err = new Error('gemini bad json');
    err.status = 502;
    err.code = 'bad-upstream-json';
    throw err;
  }

  return pickText(data);
}

function pickText(data) {
  const cand = data && data.candidates && data.candidates[0];
  const parts = cand && cand.content && cand.content.parts;
  if (!parts || !parts.length) return '';
  let out = '';
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (p && typeof p.text === 'string' && !p.thought) out += p.text;
  }
  return clean(out, MAX_ANSWER);
}

async function fetchWithTimeout(url, opts, ms) {
  if (typeof AbortSignal !== 'undefined' && typeof AbortSignal.timeout === 'function') {
    const o = Object.assign({}, opts, { signal: AbortSignal.timeout(ms) });
    return fetch(url, o);
  }
  const ctrl = new AbortController();
  const timer = setTimeout(function () { ctrl.abort(); }, ms);
  try {
    return await fetch(url, Object.assign({}, opts, { signal: ctrl.signal }));
  } finally {
    clearTimeout(timer);
  }
}

/* ------------------------------- 도우미 ---------------------------------- */

function modelName(env) {
  return (env && env.GEMINI_MODEL) ? String(env.GEMINI_MODEL) : DEFAULT_MODEL;
}

function allowedOrigins(env) {
  const raw = (env && env.ALLOWED_ORIGIN) ? String(env.ALLOWED_ORIGIN) : DEFAULT_ALLOWED_ORIGIN;
  return raw.split(',').map(function (s) { return s.trim(); }).filter(Boolean);
}

function corsHeaders(origin, allowed) {
  const h = {
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Access-Control-Max-Age': '600',
    'Cache-Control': 'no-store',
    'Vary': 'Origin'
  };
  if (origin && allowed.indexOf(origin) !== -1) {
    h['Access-Control-Allow-Origin'] = origin;
  }
  return h;
}

function json(obj, status, extraHeaders) {
  const headers = Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, extraHeaders || {});
  return new Response(JSON.stringify(obj), { status: status, headers: headers });
}

function clean(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  return t.length > max ? t.slice(0, max) : t;
}

function safeJson(v) {
  try {
    return JSON.stringify(v) || '{}';
  } catch (e) {
    return '{}';
  }
}

/* IP당 분당 제한 — Worker 인스턴스 메모리에만 셉니다.
   여러 인스턴스로 퍼지면 정확도가 떨어지지만, 무료 티어 남용을 막는 목적에는 충분합니다. */
const hits = new Map();

function overLimit(ip) {
  const minute = Math.floor(Date.now() / 60000);
  const key = ip + '|' + minute;
  const n = (hits.get(key) || 0) + 1;
  hits.set(key, n);
  if (hits.size > 4000) {
    const stale = [];
    hits.forEach(function (v, k) {
      if (k.slice(k.lastIndexOf('|') + 1) !== String(minute)) stale.push(k);
    });
    for (let i = 0; i < stale.length; i++) hits.delete(stale[i]);
  }
  return n > RATE_PER_MIN;
}
