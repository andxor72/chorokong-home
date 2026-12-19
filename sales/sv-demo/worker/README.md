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

`GET /tts?text=...` → `audio/mpeg`(Edge·Google) 또는 `audio/wav`(Gemini). 직접 입력·PTT 답변처럼 미리 만들 수 없는 문장을 **한국어 여성 음성**으로 돌려줍니다. 엔진은 세 단계로 내려갑니다(2026-12-15 개편).

| 순서 | 엔진 | 목소리 | 비용·한도 |
|---|---|---|---|
| ① (기본) | Microsoft Edge 읽기용 TTS `ko-KR-SunHiNeural` | 여성 — 고정 멘트 7종과 같은 목소리 | 키 없음, 사용 한도 없음 |
| ② | Gemini TTS `gemini-3.8-flash-lite-tts` (음성 `Kore`) | 여성 | `GEMINI_API_KEY` 재사용, 무료 티어 **모델당 3 RPM / 하루 10회** |
| ③ | Google 번역 TTS (`tl=ko`, `client=tw-ob`) | 남성 | 키 없음 — 소리가 안 나지 않게 남긴 마지막 안전망 |

- 왜 ①이 기본인가: Workers AI 의 `@cf/myshell-ai/melotts` 가 **2026-11-20 지원 종료(5028)** 되어 Workers AI 에는 한국어 TTS 가 없습니다(현재는 `aura-1`·`aura-2-en`·`aura-2-es` = 영어·스페인어뿐). Gemini TTS 는 무료 티어가 하루 10회라 시연 주경로로는 부족합니다.
- Edge TTS 는 Microsoft 가 2026-10 부터 요구하는 `Sec-MS-GEC` **v2 토큰**을 `worker.js` 안에서 직접 만듭니다(edge-tts 7.4.2 와 같은 타임스탬프에서 **6/6 비트 일치 확인**). Microsoft 가 방식을 또 바꾸면 `Sec-MS-GEC v2 토큰` 블록만 고치면 됩니다.
- 엔진 고정: `wrangler.toml` 의 `TTS_ENGINE = "edge"|"gemini"|"google"`. 배포 없이 시험하려면 주소에 `&engine=...` 을 붙입니다(그 엔진만 시도하고 실패하면 502 + 이유).
- 로그: `npx wrangler tail` 에 `tts ok edge 96480B 1370ms msgs=48 text=3 bin=45 frames=44 bytes=31680 type=async:Blob unknown=0 bad=0 paths=turn.start,response,turn.end colo=ICN` 처럼 **어느 엔진이 답했는지**·크기·시간이 찍힙니다. 실패도 강제 `&engine=edge` 에서 같은 요약이 남습니다 — `tts edge error edge-upgrade-403 ...` / `tts edge empty 0B msgs=… frames=0 …`.
  - `frames`·`bytes` = 실제로 모은 오디오 프레임/바이트, `bad` = 프레임 해석 실패, `type` = Workers 가 준 바이너리 타입(정상이면 `async:Blob`), `paths` = 받은 텍스트 경로. **오디오 내용·시크릿은 찍지 않습니다.**
- Workers 바이너리 프레임 주의: Cloudflare Workers(workerd)는 WebSocket 바이너리 메시지를 **`Blob`** 으로 넘깁니다(브라우저·Node 는 `ArrayBuffer`). 2026-12-15 `edge-empty` 가 이 때문에 났고, 지금은 `frameBytes()` 가 `Blob`(비동기)까지 받아 도착 순서대로 잇습니다. 이 처리를 지우면 다시 0바이트가 됩니다.
- 제한: 글자 수 상한 200자(넘으면 400), 빈 값 400, IP당 분당 60회.

엔진별 확인(배포 후):

```bash
B=https://sv-demo-ai.<계정>.workers.dev/tts
curl -s -o edge.mp3   -w "%{http_code} %{content_type} %{size_download}\n" "$B?engine=edge&text=%EC%95%88%EB%85%95%ED%95%98%EC%84%B8%EC%9A%94"
curl -s -o gemini.wav -w "%{http_code} %{content_type} %{size_download}\n" "$B?engine=gemini&text=%EC%95%88%EB%85%95%ED%95%98%EC%84%B8%EC%9A%94"
curl -s -o auto.mp3   -w "%{http_code} %{content_type} %{size_download}\n" "$B?text=%EC%95%88%EB%85%95%ED%95%98%EC%84%B8%EC%9A%94"
```

- `edge.mp3` 가 200 audio/mpeg 로 오고 **귀에 여성 음성**이면 성공입니다(고정 멘트 7종과 같은 목소리).
- `auto.mp3` 도 같은 여성 음성이어야 정상입니다. 남성이면 ①·②가 모두 막힌 것이니 위 `wrangler tail` 로그의 `tts ... error` 줄을 보세요.
- `proxy.py`(로컬 시험용)는 Google 경로만 있어 남성 음성입니다.


## 참고

- **모델**: `wrangler.toml` 의 `GEMINI_MODEL` (기본 `gemini-3.5-flash-lite`, 무료 티어). `gemini-404`/`429` 가 나오면
  AI Studio 모델 목록에서 지금 동작하는 이름으로 바꿔 다시 `deploy` 하면 됩니다.
- **429·400 폴백(2026-12-19)**: 첫 호출은 검색 그라운딩(`tools`)을 붙이고, Gemini 가 **429**(쿼터 초과)나 **400**(툴 미지원)을 돌려오면 **`tools` 를 뺀 요청으로 1회 재시도**합니다(프론트 6초 안에 끝나도록 남은 시간만 사용). 그래도 실패하면 이전처럼 `502 {"error":"gemini-429"|"gemini-400"}` 로 답합니다. `wrangler tail` 로그에는 첫 실패 본문(최대 1000자)과 `quotaMetric`·`retryDelay` 요약, 재시도 결과(`gemini tools 없이 재시도 성공 Nms`)가 찍힙니다.
- **그라운딩 쿨다운·추측 금지(2026-12-19)**: `tools` 없이 부르는 요청(429/400 폴백, 쿨다운 중)에는 `systemInstruction` 끝에 **"지금은 실시간 웹 검색을 쓸 수 없다. … 확인한 것처럼 지어내거나 추측하지 마라. (단, 전달된 현장 센서·날씨 컨텍스트 값은 그대로 안내)"** 를 덧붙입니다. 첫 429 뒤 **10분**은 isolate 메모리 변수 `groundingBlockedUntil` 로 그라운딩 호출을 건너뛰고 처음부터 `tools` 없이 한 번만 호출합니다(요청당 0.3초 지연·429 재시도 제거, 로그 `gemini 그라운딩 쿨다운 중 — tools 없이 바로 호출 Ns 남음`). 새 isolate 가 뜨면 쿨다운은 풀려 다시 `tools` 포함으로 시도합니다.
- **CORS**: `https://chorokong.com` 만 허용합니다. 다른 주소에서 시험하려면 `ALLOWED_ORIGIN` 에 쉼표로 추가.
- **레이트 리밋**: IP당 분당 20회 (`worker.js` 의 `RATE_PER_MIN`). Gemini 무료 티어의 하루 요청 한도도 함께 보세요.
- **모두의 AI 로 바꿀 때**: 이 Worker 를 그대로 두고 새 API 를 부르도록 `askGemini()` 만 고치거나,
  새 프록시가 `{"answer": "..."}` 를 돌려주면 프론트의 `AI_ENDPOINT` 주소만 바꾸면 됩니다.
- **Cloudflare 계정이 없을 때**: 무료 계정을 만들거나, 같은 폴더의 `proxy.py` (로컬 대안)를 쓰세요.
  `proxy.py` 는 http 라서 https 인 실제 사이트에는 붙지 않고, 로컬에서 페이지를 열어 시험할 때만 됩니다.
