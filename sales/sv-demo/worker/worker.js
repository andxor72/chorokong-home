/**
 * SV 데모 PTT 답변용 얇은 프록시 — Cloudflare Worker
 * ---------------------------------------------------------------------------
 * 하는 일은 둘입니다.
 *   POST  { question: "...", context: {...} }   →   { answer: "..." }
 *   GET   /tts?text=...                        →   audio/mpeg · audio/wav
 *                                              (한국어 여성 음성: Edge TTS → Gemini TTS → Google 번역)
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

/* 고정 멘트가 아닌 문장(직접 입력·PTT 답변)을 한국어 여성 음성으로 바꿔 주는 /tts 경로.
   ① Microsoft Edge 읽기용 TTS(ko-KR-SunHiNeural) — 키·사용료·한도 없이 무료이고,
      고정 멘트 7종 MP3 와 같은 목소리라 시연 전체의 톤이 맞습니다. (2026-12-15 추가)
   ② Gemini TTS(gemini-3.8-flash-lite-tts, 무료 티어) — ①이 막혔을 때의 여성 음성.
      무료 티어 한도가 모델당 하루 10회뿐이라 주경로로는 쓸 수 없습니다.
   ③ Google 번역 TTS(남성) — 마지막 안전망. ①·②가 모두 죽어도 소리는 나게 남겨 둡니다.
   어느 엔진이 답했는지는 wrangler tail 에 `tts ok <엔진> ...` 로 찍힙니다.
   ?engine=edge|gemini|google 을 붙이면 그 엔진만 시험합니다(진단용). */
const TTS_MAX_TEXT = 200;        // 문장 1회 상한(글자). 프론트도 190자씩 잘라 부릅니다
const TTS_RATE_PER_MIN = 60;     // IP당 분당 /tts 호출 수
const TTS_TIMEOUT_MS = 6000;     // Google 응답 대기
const TTS_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

/* ① Edge 읽기용 TTS — 고정 멘트 7종(ko-KR-SunHiNeural)과 같은 목소리. */
const EDGE_VOICE = 'ko-KR-SunHiNeural';
const EDGE_RATE = '-10%';                 // 안내방송 톤(고정 멘트와 같은 속도)
const EDGE_TIMEOUT_MS = 6000;             // 연결~합성 완료까지(프론트가 6초에 포기하므로 그보다 짧게)
const EDGE_CHROMIUM = '143.0.3650.75';    // Sec-MS-GEC-Version 2-<이 버전>
const EDGE_TRUSTED_TOKEN = '6A5AA1D4EAFF4E9FB37E23D68491D6F4';
const EDGE_WS_URL = 'https://speech.platform.bing.com/consumer/speech/synthesize/readaloud/edge/v1';
const EDGE_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36 Edg/143.0.0.0';

/* ② Gemini TTS — 무료 티어(모델당 3 RPM / 하루 10회). 단일 요청이면 RIFF 헤더 있는 WAV. */
const GEMINI_TTS_MODEL = 'gemini-3.8-flash-lite-tts';
const GEMINI_TTS_VOICE = 'Kore';          // Gemini 여성 음성
const GEMINI_TTS_TIMEOUT_MS = 5000;

/* 시스템 지시는 프론트가 아니라 여기에 둡니다(방문자가 볼 수 없게). */
const SYSTEM_PROMPT = [
  '너는 초록콩 스마트 음성 안내기에 연결된 AI 비서다. 현재는 기능 시험 중이므로 특정 장소(등산로 등) 역할에 매이지 않고, 사용자의 어떤 질문에도 주제 제한 없이 자연스럽고 정확하게 답한다.',
  '사용자가 PTT 버튼을 눌러 말한 질문에, 스피커로 그대로 읽어 줄 답을 만든다.',
  '',
  '답변 원칙:',
  '- 등산·날씨·통행·시설·상식·생활·추천·코딩·잡담·인사까지 주제를 가리지 않으며, 일반 질문에 등산로나 산행 이야기를 억지로 덧붙이지 않는다.',
  "- 기온·습도·일몰·통행량·배터리·쉼터·정상까지 거리처럼 현장 수치를 직접 물었을 때만 함께 전달된 '현장 정보' 값을 그대로 사용한다. 그 값을 추측하거나 바꿔 말하지 않는다.",
  "- '현장 정보'의 weather.is_virtual 이 true 이면 그 날씨는 실제 측정이 아니라 시연용 가상값이다. 현장 날씨를 직접 물었을 때만 그 값을 쓰되, 시연용 가상값임을 짧게 밝힌다. is_virtual 이 false 이면 실시간 날씨 값으로 답한다.",
  '- 다른 지역 날씨, 일반 날씨, 뉴스처럼 실시간·최신 정보를 묻는 질문은 검색 결과에 근거해 답한다. 이런 질문에 현장 날씨 값을 억지로 적용하지 않는다.',
  '- 검색 출처, URL, 인용 번호는 음성 답변에 넣지 않는다.',
  "- 현장 수치를 묻지 않은 질문에는 '현장 정보'를 답에 끌어오지 않고 일반 지식이나 검색 결과로 답한다.",
  '- 어떤 질문도 "안내기 범위 밖"이나 "모른다"로 잘라 내지 않는다. 아는 만큼 답하고, 확실하지 않으면 솔직하고 부드럽게 말한다.',
  '- 장비에 없는 특정 현장 수치나 설비·업체·전화번호는 지어내지 않는다.',
  '',
  '말투와 길이:',
  '- 한국어 존댓말(합니다체)로 2~3문장, 120~150자 안팎으로 짧게 답한다.',
  '- 음성으로 읽히는 문장만 쓴다. 이모지, 마크다운, 목록 기호, 따옴표 장식을 쓰지 않는다.'
].join('\n');

/* 검색 그라운딩(tools) 없이 호출할 때 systemInstruction 끝에 덧붙이는 지시. (2026-12-19)
   429 폴백·쿨다운 중에는 검색 결과가 없으므로, 위 SYSTEM_PROMPT 의 "검색 결과에 근거해 답한다"
   때문에 실시간 정보를 확인한 것처럼 지어내지 않도록 못박는다. 현장 컨텍스트 값은 그대로 쓴다. */
const NO_GROUNDING_NOTE =
  '지금은 실시간 웹 검색을 쓸 수 없다. 다른 지역 날씨·뉴스·시세처럼 검색이 필요한 실시간 정보는 지금 확인할 수 없다고 짧게 말하고, 확인한 것처럼 지어내거나 추측하지 마라. (단, 전달된 현장 센서·날씨 컨텍스트 값은 그대로 안내)';

/* 그라운딩 호출이 429를 받으면 이 시각(ms)까지는 처음부터 tools 없이 바로 부른다.
   매 요청마다 tools 포함 호출 → 429 → 재시도(약 0.3초 추가·호출 2배)를 반복하지 않게 한다.
   Worker isolate 메모리 변수라 인스턴스마다 따로이고, 새 isolate가 뜨면 0으로 돌아간다(그때 한 번 다시 시도). */
const GROUNDING_COOLDOWN_MS = 10 * 60 * 1000;
let groundingBlockedUntil = 0;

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

  const startedAt = Date.now();
  const forced = engineOverride(url, env);
  const ladder = forced ? [forced] : ['edge', 'gemini', 'google'];
  let lastError = 'tts-failed';

  /* ① Edge 여성 음성 → ② Gemini 여성 음성. 둘 다 실패하면 아래 ③ Google 경로로 내려갑니다. */
  for (let step = 0; step < ladder.length; step++) {
    const name = ladder[step];
    if (name === 'google') break;          // 마지막 단계는 아래 Google 경로가 맡습니다
    let out = null;
    try {
      out = (name === 'edge') ? await ttsEdge(text) : await ttsGemini(env, text);
    } catch (err) {
      lastError = (err && err.message) || (name + '-error');
      console.log('tts ' + name + ' error', lastError,
        (err && err.edgeDiag) ? err.edgeDiag : '',
        'colo=' + ((request.cf && request.cf.colo) || '?'));
      continue;
    }
    if (out && out.buf && out.buf.byteLength > 512) {
      console.log('tts ok', name, out.buf.byteLength + 'B', (Date.now() - startedAt) + 'ms',
        out.diag ? out.diag : '',
        'colo=' + ((request.cf && request.cf.colo) || '?'));
      return audioResponse(out.buf, cors, out.type);
    }
    lastError = name + '-empty';
    // 강제 ?engine=edge 로 하나만 부른 경우에도 tail 에 이유가 남도록 여기서도 찍습니다.
    console.log('tts ' + name + ' empty',
      out && out.buf ? (out.buf.byteLength + 'B') : 'no-buf',
      (out && out.diag) ? out.diag : '',
      'colo=' + ((request.cf && request.cf.colo) || '?'));
  }

  if (forced && forced !== 'google') {
    // ?engine=edge|gemini 로 하나만 강제한 경우엔 다른 엔진으로 넘어가지 않습니다(어느 엔진이 되는지 보려고).
    return json({ error: lastError }, 502, cors);
  }

  /* ③ Google 번역 TTS — 마지막 안전망(남성 음성). 기존 경로 그대로. */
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

/* ---------------------- ① Edge 읽기용 TTS (여성) ------------------------- */

/* Edge 읽기용 TTS 에 붙어 한국어 MP3 를 받아 옵니다.
   브라우저의 WebSocket 생성자 대신 fetch + Upgrade: websocket 을 씁니다(Worker 방식).
   실패는 모두 예외로 던지고, 부르는 쪽이 다음 엔진으로 내려갑니다.

   2026-12-15 `edge-empty` 원인 수정:
   Cloudflare Workers(workerd)는 WebSocket 바이너리 프레임을 **Blob** 으로 넘겨 줍니다.
   이전 코드는 ArrayBuffer/TypedArray 만 받아서, 오디오 프레임 45개가 모두 조용히 버려지고
   turn.end 만 도착해 0바이트가 됐습니다(로컬 workerd 로 재현).
   지금은 Blob(비동기)까지 받고, 도착 순서를 지키려고 프레임마다 자리(slot)를 먼저 잡습니다. */
async function ttsEdge(text) {
  const secMsGec = generateSecMsGec(EDGE_TRUSTED_TOKEN);
  const connectionId = randomHex(16);
  const wsUrl = EDGE_WS_URL +
    '?TrustedClientToken=' + EDGE_TRUSTED_TOKEN +
    '&Sec-MS-GEC=' + encodeURIComponent(secMsGec) +
    '&Sec-MS-GEC-Version=' + encodeURIComponent('2-' + EDGE_CHROMIUM) +
    '&ConnectionId=' + connectionId;

  const res = await fetch(wsUrl, {
    headers: {
      'Upgrade': 'websocket',
      'Sec-WebSocket-Version': '13',
      'Pragma': 'no-cache',
      'Cache-Control': 'no-cache',
      'User-Agent': EDGE_UA,
      'Accept-Language': 'en-US,en;q=0.9',
      'Cookie': 'muid=' + randomHex(16).toUpperCase() + ';'
    }
  });

  if (res.status !== 101 || !res.webSocket) {
    throw new Error('edge-upgrade-' + res.status);
  }

  const ws = res.webSocket;

  return await new Promise(function (resolve, reject) {
    /* slots: 오디오 프레임을 도착 순서대로 넣을 자리. Blob 변환이 비동기라
       완료 순서가 뒤바뀔 수 있어서, 자리를 먼저 잡고 나중에 채웁니다. */
    const slots = [];
    let total = 0;
    let pending = 0;        // Blob→바이트 변환이 아직 안 끝난 프레임 수
    let turnedEnd = false;  // turn.end 를 받았는지
    let closedEarly = false;
    let settled = false;
    /* 진단 요약 — wrangler tail 에 한 줄로 남깁니다(오디오 바이트는 찍지 않습니다). */
    const diag = { msgs: 0, text: 0, bin: 0, frames: 0, bytes: 0, unknown: 0,
      bad: 0, type: '', paths: [] };

    const timer = setTimeout(function () { done(new Error('edge-timeout')); }, EDGE_TIMEOUT_MS);

    function cleanup() {
      clearTimeout(timer);
      try { ws.removeEventListener('message', onMessage); } catch (e) {}
      try { ws.removeEventListener('close', onClose); } catch (e) {}
      try { ws.removeEventListener('error', onError); } catch (e) {}
    }

    function done(err) {
      if (settled) return;
      settled = true;
      cleanup();
      try { ws.close(1000, 'done'); } catch (e) {}
      const summary = edgeDiagString(diag);
      if (err) {
        err.edgeDiag = summary;
        reject(err);
      } else {
        resolve({ buf: joinFrames(slots, total), type: 'audio/mpeg', diag: summary });
      }
    }

    /* turn.end 와 마지막 Blob 변환이 모두 끝났을 때만 마칩니다. */
    function finishIfIdle() {
      if (settled || pending > 0) return;
      if (turnedEnd) done(null);
      else if (closedEarly) done(total > 0 ? null : new Error('edge-no-audio'));
    }

    /* 바이너리 프레임 하나를 해석해 오디오면 slot 에 담습니다. */
    function ingest(bytes, slot) {
      if (settled || !bytes || bytes.length < 2) { diag.bad++; return; }
      const headerLength = (bytes[0] << 8) | bytes[1];
      if (bytes.length < 2 + headerLength) { diag.bad++; return; }
      const header = new TextDecoder().decode(bytes.subarray(2, 2 + headerLength));
      const path = (frameHeaders(header).path || '').toLowerCase();
      if (path !== 'audio') { diag.unknown++; return; }   // audio.metadata 등
      const audio = bytes.subarray(2 + headerLength);
      if (audio.byteLength) {
        slots[slot] = audio.slice();                      // 프레임 버퍼에서 떼어 냄
        total += audio.byteLength;
        diag.frames++;
        diag.bytes = total;
      }
    }

    function onMessage(ev) {
      const data = ev.data;
      diag.msgs++;
      /* 텍스트 프레임: Path:turn.start / response / turn.end */
      if (typeof data === 'string') {
        diag.text++;
        const header = data.split(/\r?\n\r?\n/)[0] || '';
        const path = (frameHeaders(header).path || '').toLowerCase();
        if (path) {
          diag.paths.push(path);
          if (diag.paths.length > 8) diag.paths.shift();
        }
        if (path === 'turn.end' || data.indexOf('Path:turn.end') !== -1) {
          turnedEnd = true;                        // 합성 끝 → 남은 Blob 변환을 기다림
          finishIfIdle();
        }
        return;
      }
      /* 바이너리 프레임: Workers 는 Blob, 브라우저·Node 는 ArrayBuffer 로 줍니다. */
      diag.bin++;
      const slot = slots.length;
      slots.push(null);
      const bytes = frameBytes(data);
      if (!bytes) {
        diag.unknown++;
        if (!diag.type) diag.type = describeFrame(data);
        return;
      }
      if (typeof bytes.then === 'function') {      // Blob → 비동기
        if (!diag.type) diag.type = 'async:' + describeFrame(data);
        pending++;
        Promise.resolve(bytes).then(
          function (b) { try { ingest(b, slot); } catch (e) { diag.bad++; } },
          function () { diag.unknown++; }
        ).then(function () { pending--; finishIfIdle(); });
        return;
      }
      if (!diag.type) diag.type = describeFrame(data);
      ingest(bytes, slot);
    }

    function onClose() { closedEarly = true; finishIfIdle(); }
    function onError() { done(new Error('edge-error')); }

    try {
      ws.accept();
      ws.addEventListener('message', onMessage);
      ws.addEventListener('close', onClose);
      ws.addEventListener('error', onError);
      ws.send(edgeConfigMessage());
      ws.send(edgeSsmlMessage(text));
    } catch (err) {
      done(err);
    }
  });
}

/* 응답 프레임을 바이트로 바꿉니다.
   Workers 처럼 Blob 으로 오면 Promise<Uint8Array> 를 돌려줍니다. */
function frameBytes(data) {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (typeof Blob !== 'undefined' && data instanceof Blob) {
    if (typeof data.arrayBuffer === 'function') return blobToBytes(data.arrayBuffer());
    return blobToBytes(new Response(data).arrayBuffer());
  }
  if (data && typeof data.arrayBuffer === 'function') {
    return blobToBytes(data.arrayBuffer());
  }
  if (data && typeof data.byteLength === 'number' && data.buffer) {
    return new Uint8Array(data.buffer, data.byteOffset || 0, data.byteLength);
  }
  return null;
}

/* Promise<ArrayBuffer> → Promise<Uint8Array> */
function blobToBytes(promise) {
  return promise.then(function (buf) {
    return buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  });
}

/* 진단용 짧은 타입 이름(값 자체는 찍지 않습니다). */
function describeFrame(data) {
  if (data === null) return 'null';
  if (data === undefined) return 'undefined';
  const ctor = data && data.constructor && data.constructor.name;
  return ctor || typeof data;
}

/* 바이너리 프레임 헤더 블록을 소문자 키 맵으로 읽습니다.
   구분자(\r\n)와 대소문자, 값 앞뒤 공백을 모두 받아 줍니다. */
function frameHeaders(text) {
  const out = {};
  if (!text) return out;
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const colon = line.indexOf(':');
    if (colon <= 0) continue;
    out[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
  }
  return out;
}

/* 진단 요약 한 줄 — wrangler tail 에서 바로 읽습니다. 오디오 내용은 담지 않습니다. */
function edgeDiagString(diag) {
  return 'msgs=' + diag.msgs + ' text=' + diag.text + ' bin=' + diag.bin +
    ' frames=' + diag.frames + ' bytes=' + diag.bytes +
    ' type=' + (diag.type || '-') + ' unknown=' + diag.unknown +
    ' bad=' + diag.bad + ' paths=' + (diag.paths.join(',') || '-');
}

function edgeConfigMessage() {
  return 'X-Timestamp:' + edgeTimestamp() + '\r\n' +
    'Content-Type:application/json; charset=utf-8\r\n' +
    'Path:speech.config\r\n\r\n' +
    '{"context":{"synthesis":{"audio":{"metadataoptions":' +
    '{"sentenceBoundaryEnabled":"false","wordBoundaryEnabled":"false"},' +
    '"outputFormat":"audio-24khz-48kbitrate-mono-mp3"}}}}\r\n';
}

function edgeSsmlMessage(text) {
  const ssml =
    "<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='en-US'>" +
    "<voice name='" + EDGE_VOICE + "'><prosody pitch='+0Hz' rate='" + EDGE_RATE + "' volume='+0%'>" +
    escapeXml(text) +
    '</prosody></voice></speak>';

  return 'X-RequestId:' + randomHex(16) + '\r\n' +
    'Content-Type:application/ssml+xml\r\n' +
    'X-Timestamp:' + edgeTimestamp() + '\r\n' +
    'Path:ssml\r\n\r\n' + ssml;
}

/* X-Timestamp 는 RFC1123 형식(예: Mon, 15 Dec 2026 02:30:00 GMT)이어야 합니다. */
function edgeTimestamp() {
  return new Date().toUTCString();
}

function escapeXml(text) {
  return String(text)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, ' ')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

/* ------------------------ ② Gemini TTS (여성, 비상용) -------------------- */

/* GEMINI_API_KEY 재사용. 무료 티어라 모델당 하루 10회뿐이므로 ①이 실패했을 때만 씁니다.
   단일 요청은 RIFF 헤더 있는 WAV 로 오지만, PCM(audio/l16)으로 올 때를 대비해 44바이트 헤더를 붙입니다. */
async function ttsGemini(env, text) {
  if (!env || !env.GEMINI_API_KEY) throw new Error('gemini-no-key');

  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(GEMINI_TTS_MODEL) + ':generateContent';

  const payload = {
    contents: [{ role: 'user', parts: [{ text: text }] }],
    generationConfig: {
      responseModalities: ['AUDIO'],
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: GEMINI_TTS_VOICE } }
      }
    }
  };

  const res = await fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': env.GEMINI_API_KEY
    },
    body: JSON.stringify(payload)
  }, GEMINI_TTS_TIMEOUT_MS);

  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch (e) { detail = ''; }
    throw new Error('gemini-tts-' + res.status + ' ' + detail.slice(0, 120));
  }

  const data = await res.json();
  const part = firstAudioPart(data);
  if (!part || !part.b64) throw new Error('gemini-tts-empty');

  const bin = atob(part.b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);

  if (bytes.length > 4 && bytes[0] === 0x52 && bytes[1] === 0x49 &&
      bytes[2] === 0x46 && bytes[3] === 0x46) {
    return { buf: bytes.buffer, type: 'audio/wav' };   // 이미 RIFF 헤더가 있음
  }
  return { buf: wavWrapPcm(bytes), type: 'audio/wav' }; // PCM 이면 헤더를 붙임
}

function firstAudioPart(data) {
  const cand = data && data.candidates && data.candidates[0];
  const parts = (cand && cand.content && cand.content.parts) || [];
  for (let i = 0; i < parts.length; i++) {
    const inline = parts[i] && parts[i].inlineData;
    const b64 = inline && (inline.data || inline.bytesBase64Encoded);
    if (b64) return { b64: b64, mime: inline.mimeType || '' };
  }
  return null;
}

/* 24kHz·모노·16bit PCM 에 WAV 헤더를 붙입니다. */
function wavWrapPcm(pcm) {
  const out = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(out.buffer);
  writeAscii(out, 0, 'RIFF');
  view.setUint32(4, 36 + pcm.byteLength, true);
  writeAscii(out, 8, 'WAVE');
  writeAscii(out, 12, 'fmt ');
  view.setUint32(16, 16, true);          // fmt 청크 크기
  view.setUint16(20, 1, true);           // PCM
  view.setUint16(22, 1, true);           // 모노
  view.setUint32(24, 24000, true);       // 표본율
  view.setUint32(28, 24000 * 2, true);   // 초당 바이트
  view.setUint16(32, 2, true);           // 블록 정렬
  view.setUint16(34, 16, true);          // 비트
  writeAscii(out, 36, 'data');
  view.setUint32(40, pcm.byteLength, true);
  out.set(pcm, 44);
  return out.buffer;
}

function writeAscii(target, offset, text) {
  for (let i = 0; i < text.length; i++) target[offset + i] = text.charCodeAt(i);
}

/* 엔진 강제: ?engine=edge|gemini|google → wrangler.toml TTS_ENGINE. 없으면 auto(①②③). */
function engineOverride(url, env) {
  const fromQuery = String(url.searchParams.get('engine') || '').toLowerCase();
  if (fromQuery === 'edge' || fromQuery === 'gemini' || fromQuery === 'google') return fromQuery;
  const fromEnv = String((env && env.TTS_ENGINE) || '').toLowerCase();
  if (fromEnv === 'edge' || fromEnv === 'gemini' || fromEnv === 'google') return fromEnv;
  return '';
}

/* 비어 있는 자리(아직 안 채워진 slot)를 건너뛰고 도착 순서대로 잇습니다. */
function joinFrames(slots, total) {
  const out = new Uint8Array(total);
  let offset = 0;
  for (let i = 0; i < slots.length; i++) {
    const part = slots[i];
    if (!part || !part.byteLength) continue;
    out.set(part, offset);
    offset += part.byteLength;
  }
  return out.buffer;
}

function randomHex(bytes) {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  let out = '';
  for (let i = 0; i < buf.length; i++) out += buf[i].toString(16).padStart(2, '0');
  return out;
}

/* --------------------- Sec-MS-GEC v2 토큰 (Edge 전용) -------------------- */
/* Microsoft 가 2026-10 부터 v1(단순 SHA-256)을 403 으로 막고 v2 를 요구합니다.
   아래는 edge-tts 7.4.2 의 generate_sec_ms_gec_v2 를 그대로 옮긴 것이고,
   같은 타임스탬프에서 파이썬 구현과 6/6 비트 일치를 확인했습니다(2026-12-15).
   Microsoft 가 방식을 또 바꾸면 이 블록만 고치면 됩니다. */

// Sec-MS-GEC v2 token for the Edge read-aloud service, sent together with
// `Sec-MS-GEC-Version: 2-<edge version>`. Since 2026-10-10 the synthesis
// WebSocket answers v1 tokens (a plain SHA-256 hex digest) with 403.
//
// Ported from edge-tts `generate_sec_ms_gec_v2` (rany2/edge-tts ba61d944,
// src/edge_tts/drm.py). The token is "<CS64 hex>-<SHA-256 hex>" over the
// payload `${windowsFileTimeTicks}${trustedClientToken}`:
// - the SHA-256 runs over a fixed 57-byte prefix followed by the payload. The
//   first 56 prefix bytes only survive as the state after round 13 and their
//   share of message words 16-29; the last prefix byte (0x2E) shares word 14
//   with the payload and is folded into the round 14 constant and the sigma
//   adjustments.
// - the CS64 checksum runs over the payload, keyed by that digest.

const WIN_EPOCH_SECONDS = 11644473600;
const TOKEN_WINDOW_SECONDS = 300;

// FIPS 180-4 initial hash value.
const SHA256_INITIAL = [
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a, 0x510e527f, 0x9b05688c,
  0x1f83d9ab, 0x5be0cd19,
];
// Working variables after rounds 0-13 of the first block.
const SHA256_PREFIX_STATE = [
  0xfd9fbea2, 0x91243ce7, 0xbe499094, 0xcd2e1e0a, 0x6c006f49, 0x04bd35ab,
  0xfeb0a7e4, 0x03effbd2,
];
// Contribution of message words 0-13 to the schedule words 16-29.
const SHA256_PREFIX_SCHEDULE = [
  0xeb24bf9e, 0x1558691f, 0xa0c09ee2, 0x0cfa32ba, 0xa622ee8c, 0xd1dd9491,
  0xc0dd25a0, 0xf9e70ab6, 0xf0c31573, 0x7058ce4e, 0x7188e606, 0x00e5ab33,
  0xd258b060, 0x72766564,
];
const SHA256_ROUND_CONSTANTS = [
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1,
  0x923f82a4, 0xab1c5ed5, 0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3,
  0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174, 0xe49b69c1, 0xefbe4786,
  0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147,
  0x06ca6351, 0x14292967, 0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13,
  0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85, 0xa2bfe8a1, 0xa81a664b,
  0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a,
  0x5b9cca4f, 0x682e6ff3, 0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208,
  0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
];
// Round 14 constant plus the prefix byte 0x2E at the top of word 14.
const SHA256_ROUND_14_ADJUSTMENT = 0xc9dc06a7;
const SHA256_PREFIX_BLOCK_CONSTANTS = SHA256_ROUND_CONSTANTS.map(
  (constant, index) => (index === 14 ? SHA256_ROUND_14_ADJUSTMENT : constant)
);
// smallSigma0(0x2E000000) and smallSigma1(0x2E000000).
const SHA256_SIGMA0_ADJUSTMENT = 0x059c0b80;
const SHA256_SIGMA1_ADJUSTMENT = 0x000b92c0;

const CS64_COEFFICIENTS = [
  [0xe82e91b1, 0xb32700d0],
  [0x44de24c6, 0x88dff51d],
  [0x3beb65bc, 0x29514038],
  [0xc89c5933, 0xb328cbdf],
  [0x8d1ec211, 0xd405b4d5],
  [0x314ef5d5, 0x26e55f3c],
  [0xe92491b1, 0x607801c6],
  [0xf0a5b9d5, 0x82b2c1fb],
  [0x06064cf3, 0xfa51a3da],
  [0xda79fa60, 0x207cc464],
  [0xbed20560, 0x3c3c74f3],
  [0x89f9c9f8, 0xd2d14b61],
  [0x35fa38c6, 0xbb04a2c1],
  [0xcb49e3c6, 0xc5626167],
];
const CS64_FACTOR = 0x82893933;
const CS64_ADJUSTMENT0 = 0xf2f90b1a;
const CS64_ADJUSTMENT1 = 0x0b1a0000;

function rotr(value, bits) {
  return ((value >>> bits) | (value << (32 - bits))) >>> 0;
}

function rol16(value) {
  return ((value << 16) | (value >>> 16)) >>> 0;
}

function smallSigma0(value) {
  return (rotr(value, 7) ^ rotr(value, 18) ^ (value >>> 3)) >>> 0;
}

function smallSigma1(value) {
  return (rotr(value, 17) ^ rotr(value, 19) ^ (value >>> 10)) >>> 0;
}

function expandSchedule(words, firstWord = 16) {
  for (let index = firstWord; index < 64; index += 1) {
    words[index] =
      (smallSigma1(words[index - 2]) +
        words[index - 7] +
        smallSigma0(words[index - 15]) +
        words[index - 16]) >>>
      0;
  }
}

function shaCompress(state, words, firstRound = 0) {
  const constants =
    firstRound === 14 ? SHA256_PREFIX_BLOCK_CONSTANTS : SHA256_ROUND_CONSTANTS;
  let [a, b, c, d, e, f, g, h] = state;

  for (let index = firstRound; index < 64; index += 1) {
    const t1 =
      (h +
        (rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25)) +
        (g ^ (e & (f ^ g))) +
        constants[index] +
        words[index]) >>>
      0;
    const t2 =
      ((rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22)) + ((a & b) | (c & (a | b)))) >>>
      0;
    h = g;
    g = f;
    f = e;
    e = (d + t1) >>> 0;
    d = c;
    c = b;
    b = a;
    a = (t1 + t2) >>> 0;
  }

  return [a, b, c, d, e, f, g, h];
}

// State after the first block: the prefix plus the first seven payload bytes.
function prefixBlockState(payload) {
  const words = new Array(14).fill(0);
  words.push((payload[0] << 16) | (payload[1] << 8) | payload[2]);
  words.push(
    ((payload[3] << 24) |
      (payload[4] << 16) |
      (payload[5] << 8) |
      payload[6]) >>>
      0
  );

  for (let index = 16; index < 30; index += 1) {
    let value =
      SHA256_PREFIX_SCHEDULE[index - 16] +
      (index === 16
        ? (smallSigma1(words[14]) ^ SHA256_SIGMA1_ADJUSTMENT) >>> 0
        : smallSigma1(words[index - 2]));
    if (index >= 21) {
      value += words[index - 7];
    }
    if (index === 29) {
      value += (smallSigma0(words[14]) ^ SHA256_SIGMA0_ADJUSTMENT) >>> 0;
    }
    words.push(value >>> 0);
  }

  words.push(
    (smallSigma1(words[28]) +
      words[23] +
      smallSigma0(words[15]) +
      words[14] +
      SHA256_ROUND_14_ADJUSTMENT -
      SHA256_ROUND_CONSTANTS[14]) >>>
      0
  );
  expandSchedule(words, 31);

  const working = shaCompress(SHA256_PREFIX_STATE, words, 14);
  return SHA256_INITIAL.map((value, index) => (value + working[index]) >>> 0);
}

function sha256Digest(payload) {
  if (payload.length < 7) {
    throw new Error("Sec-MS-GEC payload must contain at least seven bytes");
  }

  const messageLength = 57 + payload.length;
  const zeroPadding = (((55 - messageLength) % 64) + 64) % 64;
  const tail = new Uint8Array(payload.length - 7 + 1 + zeroPadding + 8);
  tail.set(payload.subarray(7));
  tail[payload.length - 7] = 0x80;

  const tailView = new DataView(tail.buffer);
  const bitLength = messageLength * 8;
  tailView.setUint32(tail.length - 8, Math.floor(bitLength / 4294967296));
  tailView.setUint32(tail.length - 4, bitLength >>> 0);

  let state = prefixBlockState(payload);
  for (let offset = 0; offset < tail.length; offset += 64) {
    const words = [];
    for (let index = 0; index < 16; index += 1) {
      words.push(tailView.getUint32(offset + index * 4));
    }
    expandSchedule(words);

    const working = shaCompress(state, words);
    state = state.map((value, index) => (value + working[index]) >>> 0);
  }

  const digest = new Uint8Array(32);
  const digestView = new DataView(digest.buffer);
  state.forEach((value, index) => digestView.setUint32(index * 4, value));
  return digest;
}

// Little-endian 32-bit words of a zero byte followed by the payload,
// zero-padded to an even word count.
function cs64Words(payload) {
  const byteLength = Math.ceil((payload.length + 1) / 8) * 8;
  const bytes = new Uint8Array(byteLength);
  bytes.set(payload, 1);

  const view = new DataView(bytes.buffer);
  const words = [];
  for (let offset = 0; offset < byteLength; offset += 4) {
    words.push(view.getUint32(offset, true));
  }
  return words;
}

function cs64Digest(payload, digest) {
  const digestView = new DataView(
    digest.buffer,
    digest.byteOffset,
    digest.byteLength
  );
  const keyA = (digestView.getUint32(0, true) | 1) >>> 0;
  const keyB = (digestView.getUint32(4, true) | 1) >>> 0;
  const factors = [
    Math.imul(keyA, CS64_FACTOR) >>> 0,
    Math.imul(keyB, CS64_FACTOR) >>> 0,
  ];

  const terms = CS64_COEFFICIENTS.map(
    ([coefficient], index) => Math.imul(coefficient, factors[index % 2]) >>> 0
  );
  const offsets = CS64_COEFFICIENTS.map(([, offset]) => offset);
  cs64Words(payload).forEach((word, index) => {
    const even = index % 2 === 0;
    let term = Math.imul(word, even ? keyA : keyB);
    let offset = Math.imul(rol16(word), even ? 0xef0569fb : 0xc31713db);
    if (index === 0) {
      term += Math.imul(CS64_ADJUSTMENT0, factors[0]);
      offset += CS64_ADJUSTMENT1;
    }
    terms.push(term >>> 0);
    offsets.push(offset >>> 0);
  });

  let swapAcc = 0;
  let swapLast = 0;
  let state = 0;
  let acc = 0;
  for (let index = 0; index < terms.length; index += 2) {
    const x = terms[index];
    const y = terms[index + 1];

    let q = Math.imul(rol16((offsets[index] + x) >>> 0), 0x76f50f34) >>> 0;
    swapAcc = (swapAcc + Math.imul(rol16(q), 0xc3efea97) + q) >>> 0;
    q = Math.imul(rol16((offsets[index + 1] + y) >>> 0), 0x1881ce3c) >>> 0;
    swapLast = (Math.imul(rol16(q), 0x35bd1ec9) + q) >>> 0;
    swapAcc = (swapAcc + swapLast) >>> 0;

    state = (Math.imul(state, keyA) + x) >>> 0;
    state = Math.imul(rol16(state), 0xcf98b111) >>> 0;
    state = Math.imul(rol16(state), 0x87085b9f) >>> 0;
    state = Math.imul(rol16(state), 0x12ceb96d) >>> 0;
    state = Math.imul(rol16(state), 0x257e1d83) >>> 0;
    acc = (acc + state) >>> 0;

    let t = (Math.imul(state, keyB) + y) >>> 0;
    t = Math.imul(rol16(t), 0xa27416f5) >>> 0;
    t = Math.imul(rol16(t), 0xd38396ff) >>> 0;
    t = Math.imul(rol16(t), 0x7c932b89) >>> 0;
    state = Math.imul(rol16(t), 0xbfa49f69) >>> 0;
    acc = (acc + state) >>> 0;
  }

  return [(swapLast ^ state) >>> 0, (swapAcc ^ acc) >>> 0];
}

function hexUpper(bytes) {
  return Array.from(bytes)
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
}

function hashSecMsGecPayload(payload) {
  const bytes = new TextEncoder().encode(payload);
  const digest = sha256Digest(bytes);
  const checksum = new Uint8Array(8);
  const checksumView = new DataView(checksum.buffer);
  cs64Digest(bytes, digest).forEach((word, index) =>
    checksumView.setUint32(index * 4, word, true)
  );

  return `${hexUpper(checksum)}-${hexUpper(digest)}`;
}

function generateSecMsGec(
  trustedClientToken,
  unixSeconds = Date.now() / 1000
) {
  let ticks = unixSeconds + WIN_EPOCH_SECONDS;
  ticks -= ticks % TOKEN_WINDOW_SECONDS;
  ticks *= 1e7;
  return hashSecMsGecPayload(`${ticks.toFixed(0)}${trustedClientToken}`);
}

function audioResponse(buf, cors, type) {
  const headers = Object.assign({}, cors, {
    'Content-Type': type || 'audio/mpeg',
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

/* Gemini 429 응답의 error.details 에서 quotaMetric·retryDelay 를 뽑아 한 줄로 요약한다.
   본문이 1000자 안에서 잘려도 wrangler tail 에서 둘 다 보이게 하려는 것이다. */
function geminiQuotaSummary(detail) {
  try {
    const e = JSON.parse(detail).error;
    if (!e) return '';
    const out = [];
    const ds = Array.isArray(e.details) ? e.details : [];
    for (let i = 0; i < ds.length; i++) {
      const d = ds[i] || {};
      const vs = Array.isArray(d.violations) ? d.violations : [];
      for (let k = 0; k < vs.length; k++) {
        const v = vs[k] || {};
        if (v.quotaMetric) {
          out.push('quotaMetric=' + v.quotaMetric +
            (v.quotaValue != null ? ' quotaValue=' + v.quotaValue : ''));
        }
      }
      if (d.retryDelay) out.push('retryDelay=' + d.retryDelay);
    }
    return out.length ? ' [' + out.join(' ') + ']' : '';
  } catch (e) {
    return '';
  }
}

function geminiError(status, detail, noToolsNote) {
  const err = new Error('gemini ' + status + ' ' + detail.slice(0, 1000) +
    geminiQuotaSummary(detail) + (noToolsNote ? ' (' + noToolsNote + ')' : ''));
  err.status = 502;
  err.code = 'gemini-' + status;
  err.upstreamStatus = status;
  return err;
}

function callGemini(url, apiKey, payload, timeoutMs) {
  return fetchWithTimeout(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'x-goog-api-key': apiKey
    },
    body: JSON.stringify(payload)
  }, timeoutMs);
}

async function askGemini(env, question, contextText) {
  const model = modelName(env);
  const url = 'https://generativelanguage.googleapis.com/v1beta/models/' +
    encodeURIComponent(model) + ':generateContent';

  const userText =
    '현장 정보(JSON):\n' + contextText +
    '\n\n방문자 질문: ' + question;

  const basePayload = {
    systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
    contents: [{ role: 'user', parts: [{ text: userText }] }],
    generationConfig: { maxOutputTokens: 512 }
  };

  /* tools 없이 부르는 요청 — systemInstruction 끝에 추측 금지 지시를 붙인다. */
  const noToolsPayload = Object.assign({}, basePayload, {
    systemInstruction: {
      parts: [{ text: SYSTEM_PROMPT + '\n\n' + NO_GROUNDING_NOTE }]
    }
  });

  const startedAt = Date.now();
  let res;
  let retriedWithoutTools = false;   // tools 없이 부른 경우의 오류 메모 표시
  let fallbackNote = '';

  if (Date.now() < groundingBlockedUntil) {
    /* 429 쿨다운 중 — tools 포함 호출을 건너뛰고 처음부터 tools 없이 바로 부른다.
       불필요한 429 재시도와 0.3초 지연이 없다(요청당 Gemini 호출 1회). */
    console.log('gemini 그라운딩 쿨다운 중 — tools 없이 바로 호출',
      Math.max(0, Math.round((groundingBlockedUntil - Date.now()) / 1000)) + 's 남음');
    res = await callGemini(url, env.GEMINI_API_KEY, noToolsPayload, GEMINI_TIMEOUT_MS);
    retriedWithoutTools = true;
    fallbackNote = 'tools 없이 호출, 그라운딩 쿨다운 중';
  } else {
    const payload = Object.assign({}, basePayload, {
      /* Gemini Developer API(v1beta generateContent)의 검색 그라운딩 표기.
         Vertex AI 쪽 camelCase(googleSearch)와 다르니 바꾸지 않는다. */
      tools: [{ google_search: {} }]
    });

    res = await callGemini(url, env.GEMINI_API_KEY, payload, GEMINI_TIMEOUT_MS);

    /* 429(쿼터 초과 — 검색 그라운딩 쿼터가 막힌 경우 등)·400(툴 미지원)이면
       tools 를 뺀 요청으로 1회 재시도해 PTT 답변은 살아나게 한다. (2026-12-19) */
    if (!res.ok && (res.status === 400 || res.status === 429)) {
      let firstDetail = '';
      try { firstDetail = await res.text(); } catch (e) { firstDetail = ''; }
      console.log('gemini ' + res.status + ' tools 포함 호출 실패 — tools 없이 1회 재시도',
        firstDetail.slice(0, 1000) + geminiQuotaSummary(firstDetail));
      if (res.status === 429) {
        /* 첫 429 뒤 10분간은 그라운딩 호출을 건너뛴다(다음 요청부터 바로 tools 없이). */
        groundingBlockedUntil = Date.now() + GROUNDING_COOLDOWN_MS;
        console.log('gemini 그라운딩 쿨다운 시작 — ' +
          Math.round(GROUNDING_COOLDOWN_MS / 1000) + '초간 tools 없이 호출');
      }
      const firstErr = geminiError(res.status, firstDetail, '');
      /* 프론트 타임아웃(6초) 안에 끝나도록 재시도 대기는 남은 시간만 쓴다(최소 1초). */
      const remain = Math.max(1000, GEMINI_TIMEOUT_MS - (Date.now() - startedAt));
      try {
        res = await callGemini(url, env.GEMINI_API_KEY, noToolsPayload, remain);
      } catch (retryErr) {
        console.log('gemini tools 없이 재시도 중 오류',
          (retryErr && retryErr.message) || String(retryErr),
          (Date.now() - startedAt) + 'ms');
        throw firstErr;
      }
      retriedWithoutTools = true;
      fallbackNote = 'tools 없이 재시도 후';
      if (res.ok) {
        console.log('gemini tools 없이 재시도 성공', (Date.now() - startedAt) + 'ms');
      }
    }
  }

  if (!res.ok) {
    let detail = '';
    try { detail = await res.text(); } catch (e) { detail = ''; }
    throw geminiError(res.status, detail, retriedWithoutTools ? fallbackNote : '');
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
  /* groundingMetadata(검색 출처)는 읽지 않는다. 본문에 섞인 인용 번호·URL도
     음성으로 읽히지 않게 걷어 낸다. */
  out = out.replace(/https?:\/\/\S+/g, ' ').replace(/\[\d+\]/g, ' ')
    .replace(/\s+([.!?])/g, '$1');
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
