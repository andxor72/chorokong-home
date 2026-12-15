# SV 데모 PTT — Gemini 프록시 (Cloudflare Worker)

시연 페이지 `sales/sv-demo/index.html` 의 PTT 질문을 실제 Gemini 답변으로 바꾸는 얇은 프록시입니다.
키는 이 폴더에 없습니다. Worker secret 으로만 넣습니다.

## 사장님이 하실 일 (5줄)

1. 키 발급 — https://aistudio.google.com/apikey → `Create API key` → 키 복사 (이미 키가 있으면 이 줄은 건너뜀)
2. 이 폴더에서 — `npx wrangler login` (처음 한 번, 브라우저 승인)
3. 키 등록 — `npx wrangler secret put GEMINI_API_KEY` → 붙여넣고 Enter
4. 배포 — `npx wrangler deploy` → 마지막 줄 주소 `https://sv-demo-ai.<계정>.workers.dev` 확인
5. 연결 — `sales/sv-demo/index.html` 의 `var AI_ENDPOINT = "";` 에 그 주소를 넣고 저장 → 커밋·푸시

## 확인 방법

- 키를 넣기 전에도 페이지는 지금과 똑같이 동작합니다(`AI_ENDPOINT` 가 비어 있으면 미리 써 둔 답변).
- 주소를 넣은 뒤 예시 질문을 누르면 로그에 `(Gemini 프록시 0.83s)` 처럼 실제 응답 시간이 남습니다.
- AI 가 실패하거나 6초를 넘기면 로그에 `[AI] 답변을 받지 못해 기본 답변으로 대체 (timeout)` 한 줄이 남고,
  곧바로 미리 써 둔 답변이 송출됩니다. 시연은 멈추지 않습니다.

## 음성 변환 `/tts` (키 필요 없음)

- `GET /tts?text=...` → `audio/mpeg`. 직접 입력·PTT 답변처럼 미리 만들 수 없는 문장을 한국어 음성으로 돌려줍니다.
  - **① 여성 음성** — Cloudflare Workers AI `@cf/myshell-ai/melotts`(한국어 `kr`). `wrangler.toml` 의 `[ai]` 바인딩을 씁니다. **키 불필요**, 무료 티어.
  - **② 폴백** — ①이 없거나 실패하면 예전 그대로 Google 번역 TTS(`tl=ko`, `client=tw-ob`, 남성 음성)로 내려갑니다. 소리가 끊기는 일은 없습니다.
  - 예전 음성으로 되돌리려면 `wrangler.toml` 의 `TTS_ENGINE = "google"` 로 바꿔 다시 deploy 합니다.
- 글자 수 상한 200자(넘으면 400), 빈 값 400, IP당 분당 60회. `proxy.py` 는 로컬 시험용이라 Google 경로만 있습니다(남성 음성).
- 확인: `curl -s -o t.mp3 -w "%{http_code} %{content_type}\n" "https://sv-demo-ai.<계정>.workers.dev/tts?text=%EC%95%88%EB%85%95%ED%95%98%EC%84%B8%EC%9A%94"`
  → `200 audio/mpeg`. 재배포(`npx wrangler deploy`) 한 번이면 함께 올라갑니다.
  - 여성 음성인지 귀로 확인하고, `wrangler tail` 에 `melo tts error` 가 계속 찍히면 ①이 막힌 것이니 `TTS_ENGINE="google"` 로 두거나 바인딩을 점검하세요.

## 참고

- **모델**: `wrangler.toml` 의 `GEMINI_MODEL` (기본 `gemini-3.5-flash-lite`, 무료 티어). `gemini-404`/`429` 가 나오면
  AI Studio 모델 목록에서 지금 동작하는 이름으로 바꿔 다시 `deploy` 하면 됩니다.
- **CORS**: `https://chorokong.com` 만 허용합니다. 다른 주소에서 시험하려면 `ALLOWED_ORIGIN` 에 쉼표로 추가.
- **레이트 리밋**: IP당 분당 20회 (`worker.js` 의 `RATE_PER_MIN`). Gemini 무료 티어의 하루 요청 한도도 함께 보세요.
- **모두의 AI 로 바꿀 때**: 이 Worker 를 그대로 두고 새 API 를 부르도록 `askGemini()` 만 고치거나,
  새 프록시가 `{"answer": "..."}` 를 돌려주면 프론트의 `AI_ENDPOINT` 주소만 바꾸면 됩니다.
- **Cloudflare 계정이 없을 때**: 무료 계정을 만들거나, 같은 폴더의 `proxy.py` (로컬 대안)를 쓰세요.
  `proxy.py` 는 http 라서 https 인 실제 사이트에는 붙지 않고, 로컬에서 페이지를 열어 시험할 때만 됩니다.
