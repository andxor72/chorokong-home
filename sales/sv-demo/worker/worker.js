/**
 * SV 데모 PTT 답변용 얇은 프록시 — Cloudflare Worker
 * ---------------------------------------------------------------------------
 * 하는 일은 둘입니다.
 *   POST  { question: "...", context: {...} }   →   { answer: "..." }
 *   GET   /tts?text=...                        →   audio/mpeg (한국어 음성, Google 번역 TTS 중계)
 * Gemini 키는 이 코드에 없습니다. Worker secret `GEMINI_API_KEY` 에서 읽습니다.
 * /tts 는 키가 없어도 동작합니다(키 없이도 시연 페이지의 직접 입력·PTT 답변 소리가 보장됩니다).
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

/* 고정 멘트가 아닌 문장(직접 입력·PTT 답변)을 한국어 음성으로 바꿔 주는 /tts 경로.
   ① Workers AI MeloTTS (env.AI 바인딩 — 키 불필요, 한국어 여성) 를 먼저 시도하고,
   ② 없거나 실패하면 지금까지 쓰던 Google 번역 TTS(남성)로 내려갑니다.
   ②가 그대로 남아 있으니 ①이 죽어도 소리가 나지 않는 일은 없습니다. */
const TTS_MAX_TEXT = 200;        // Google TTS q 파라미터 한도(글자)
const TTS_RATE_PER_MIN = 60;     // IP당 분당 /tts 호출 수
const TTS_TIMEOUT_MS = 6000;     // Google 응답 대기
const TTS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
const MELO_MODEL = '@cf/myshell-ai/melotts';  // Cloudflare Workers AI 한국어(kr) 여성 음성
const MELO_LANG = 'kr';
const MELO_TIMEOUT_MS = 8000;

/* 시스템 지시는 프론트가 아니라 여기에 둡니다(방문자가 볼 수 없게). */
const SYSTEM_PROMPT = [
  "너는 등산로 입구에 설치된 '지능형 태양광 스마트 음성 안내기'의 AI 안내원이다.",
  '방문자가 PTT 버튼을 눌러 말한 질문에, 안내 방송으로 그대로 읽어 줄 답을 만든다.',
  '방문자의 어떤 질문에도 친절하게 답한다. 등산로·날씨·통행·시설 같은 현장 질문은 물론이고 상식·생활·지역 정보·추천·코딩·잡담·인사까지 주제를 가리지 않는다.',
  '',
  '답변 원칙:',
  "- 기온·습도·일몰·통행량·배터리·쉼터·정상까지 거리처럼 장비가 지금 재는 값을 묻는 질문에는 함께 주어지는 '현장 정보'의 값을 그대로 쓴다. 그 값을 추측하거나 바꿔 말하지 않는다.",
  "- 그 밖의 질문에는 '현장 정보'에 매이지 말고 일반 지식으로 자연스럽고 알맞게 답한다.",
  '- 어떤 질문도 "안내기 범위 밖"이나 "모른다"로 잘라 내지 않는다. 아는 만큼 답하고, 확실하지 않으면 솔직하고 부드럽게 말한다.',
  '- 장비에 없는 특정 현장 수치나 설비·업체·전화번호는 지어내지 않는다.',
  '',
  '말투와 길이:',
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

    /* GET /tts?text=... — 직접 입력·PTT 답변을 한국어 MP3 로 바꿔 준다.
       Origin 검사는 하지 않습니다. <audio> 로 부르면 브라우저가 Origin 을 보내지 않기 때문입니다.
       (POST / 의 Gemini 경로는 아래에서 그대로 Origin 검사를 합니다.) */
    if (request.method === 'GET') {
      const pathname = new URL(request.url).pathname.replace(/\/+$/, '') || '/';
      if (pathname === '/tts') {
        return handleTts(request, cors, env);
      }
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

/* --------------------------------- TTS ----------------------------------- */

async function handleTts(request, cors, env) {
  const url = new URL(request.url);
  const raw = String(url.searchParams.get('text') || '');
  if (!raw.trim()) {
    return json({ error: 'text-required' }, 400, cors);
  }
  if (raw.length > TTS_MAX_TEXT) {
    return json({ error: 'text-too-long', max: TTS_MAX_TEXT }, 400, cors);
  }

  const ip = request.headers.get('CF-Connecting-IP') || 'unknown';
  if (ttsOverLimit(ip)) {
    return json({ error: 'rate-limited' }, 429, cors);
  }

  const text = clean(raw, TTS_MAX_TEXT);

  /* ① 여성 음성(Workers AI MeloTTS) — 없거나 실패하면 null 을 돌려주고 ②로 내려갑니다. */
  const female = await ttsMelo(env, text);
  if (female) {
    return audioResponse(female, cors);
  }

  /* ② Google 번역 TTS — 기존 경로 그대로. */
  let buf;
  try {
    const res = await fetchWithTimeout(ttsUrl(text), {
      headers: {
        'User-Agent': TTS_UA,
        'Accept': 'audio/mpeg,*/*',
        'Accept-Language': 'ko-KR,ko;q=0.9',
        'Referer': 'https://translate.google.com/'
      }
    }, TTS_TIMEOUT_MS);
    if (!res.ok) {
      const err = new Error('tts ' + res.status);
      err.status = 502;
      err.code = 'tts-' + res.status;
      throw err;
    }
    buf = await res.arrayBuffer();
  } catch (err) {
    console.log('tts upstream error', (err && err.message) || String(err),
      'colo=' + ((request.cf && request.cf.colo) || '?'));
    return json({ error: (err && err.code) || 'tts-upstream' }, 502, cors);
  }

  if (!buf || buf.byteLength < 512) {
    return json({ error: 'tts-empty' }, 502, cors);
  }
  return audioResponse(buf, cors);
}

/* Workers AI MeloTTS 로 여성 음성을 만들어 봅니다.
   바인딩이 없으면(env.AI 없음) 곽바로 null — 배포 설정과 상관없이 Worker 는 그대로 돕니다.
   TTS_ENGINE=google 로 두면 이 경로를 건너뜁니다(지난 음성으로 되돌릴 때). */
async function ttsMelo(env, text) {
  if (!env || !env.AI || typeof env.AI.run !== 'function') return null;
  if (String(env.TTS_ENGINE || '').toLowerCase() === 'google') return null;
  let out;
  try {
    out = await Promise.race([
      env.AI.run(MELO_MODEL, { prompt: text, lang: MELO_LANG }),
      new Promise(function (_, reject) {
        setTimeout(function () { reject(new Error('melo-timeout')); }, MELO_TIMEOUT_MS);
      })
    ]);
  } catch (err) {
    console.log('melo tts error', (err && err.message) || String(err));
    return null;
  }
  let b64 = out && (out.audio || out.mp3 || out.audio_base64 ||
    (out.result && (out.result.audio || out.result.mp3)));
  if (!b64 || typeof b64 !== 'string') return null;
  const comma = b64.indexOf(',');
  if (b64.slice(0, 5) === 'data:' && comma > 0) b64 = b64.slice(comma + 1);
  try {
    const bin = atob(b64);
    const buf = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) buf[i] = bin.charCodeAt(i);
    return buf.byteLength > 512 ? buf.buffer : null;
  } catch (err) {
    console.log('melo tts decode error', (err && err.message) || String(err));
    return null;
  }
}

function audioResponse(buf, cors) {
  const headers = Object.assign({}, cors, {
    'Content-Type': 'audio/mpeg',
    'Content-Length': String(buf.byteLength),
    'Cache-Control': 'public, max-age=86400'
  });
  return new Response(buf, { status: 200, headers: headers });
}

function ttsUrl(text) {
  return 'https://translate.google.com/translate_tts?ie=UTF-8' +
    '&q=' + encodeURIComponent(text) + '&tl=ko&client=tw-ob';
}

const ttsHits = new Map();

function ttsOverLimit(ip) {
  const minute = Math.floor(Date.now() / 60000);
  const key = ip + '|' + minute;
  const n = (ttsHits.get(key) || 0) + 1;
  ttsHits.set(key, n);
  if (ttsHits.size > 4000) {
    const stale = [];
    ttsHits.forEach(function (v, k) {
      if (k.slice(k.lastIndexOf('|') + 1) !== String(minute)) stale.push(k);
    });
    for (let i = 0; i < stale.length; i++) ttsHits.delete(stale[i]);
  }
  return n > TTS_RATE_PER_MIN;
}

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
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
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
