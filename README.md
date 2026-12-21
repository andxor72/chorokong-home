# chorokong-home

`chorokong.com` 회사 홈페이지입니다. GitHub Pages로 배포되는 정적 사이트입니다.

## 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 홈페이지 전체 (스타일 포함, 외부 라이브러리 없음). 섹션: 히어로 · 기술 분야(`#capabilities`) · 적용 분야(`#fields`) · 실적(`#work`) · 만든 도구(`#tools`) · 진행 방식(`#process`) · 문의(`#contact`) |
| `assets/` | 일러스트 이미지 (`hero-hardware`, `cap-firmware`, `cap-hardware`, `cap-iot-power`, `cap-automation`; png 원본 + webp 경량본) |
| `assets/video/` | 히어로 인트로 영상 `iprotek-chorokong-intro.mp4` (10초, 1440×810, 무음·자동 반복, 620KB)와 포스터 `iprotek-chorokong-intro-poster.jpg/webp` |
| `CNAME` | 사용자 도메인 `chorokong.com` |
| `favicon.svg` | 사이트 아이콘 |
| `robots.txt` | 검색 로봇 허용 (`/sales/` 비노출 처리) |
| `sales/` | 영업 담당자 배포용 비노출 페이지 (`noindex, nofollow`, 메인에서 링크하지 않음) |

## 수정 방법

1. `index.html`을 연다.
2. 문구는 `<body>` 안의 텍스트를, 색·여백은 상단 `<style>`의 `:root` 변수를 고친다.
3. 저장하고 `main` 브랜치에 커밋·푸시하면 1~2분 뒤 사이트에 반영된다.

```bash
git add .
git commit -m "문구 수정"
git push
```

## 영업용 자료 페이지 (`sales/`)

`sales/sv-guide/`는 영업 담당자에게만 링크로 전달하는 비노출 다운로드 페이지입니다.

`sales/sv-demo/`는 휴대폰에서 바로 여는 **가상 장비 시연 페이지**입니다. 보행자 감지·딩동 알림음·한국어 음성 안내를 웹에서 재현하며, 외부 라이브러리 없이 단일 `index.html`로 동작합니다(Web Audio + `speechSynthesis`). `sales/sv-guide/`의 `🎙️ 가상 장비 시연하기` 버튼이 이 페이지로 연결됩니다.

- 주소: `https://chorokong.com/sales/sv-demo/`

- 주소: `http://chorokong.com/sales/sv-guide/`
- 파일 교체: `sales/sv-guide/smart-solar-voice-guide-proposal.pptx`(관공서 도입 제안서 Rev. B · 14슬라이드, 원본은 `downloads/스마트_태양광_음성안내기_관공서_도입제안서.pptx`)·`smart-solar-voice-guide-buyer-easy.pdf`(구매담당자용 쉬운 설명서 A4 6쪽) 파일만 같은 이름으로 바꿔 커밋하면 링크는 그대로다. 구버전 `smart-solar-voice-guide-brochure.pdf`·`smart-solar-voice-guide-deck.pdf`는 2026-12-11에 내렸다.
- 쉬운 설명서는 `andxor72/sv-esp32` 저장소 `docs/product/구매담당자용_쉬운_설명서.md` 내용을 그대로 A4로 조판했다. 문의처만 `iprotek@naver.com`으로 채웠다.
- 메인 `index.html`에서 이 경로로 링크를 걸지 않는다. `<meta name="robots" content="noindex, nofollow">`와 `robots.txt`의 `Disallow: /sales/`로 검색 노출을 막는다.

## 만든 도구 섹션 (`#tools`)

하드웨어·펌웨어 외에 직접 만든 AI 스킬과 웹 도구를 소개하는 섹션입니다. 무료 데모 두 개로 연결됩니다.

| 도구 | 주소 | Cloudflare Pages 원본 |
| --- | --- | --- |
| K-Name Studio — 한국 이름 만들기 | `https://kname.chorokong.com/` (`kname.chorokong.com`) | `knamestudio.pages.dev` |
| Saju Studio — 사주풀이 · 이름 진단 · 운세 · 궁합 | `https://saju.chorokong.com/` (`saju.chorokong.com`) | `sajustudio.pages.dev` |

두 도구는 각각 `kname.chorokong.com`·`saju.chorokong.com` 서브도메인으로 연결되어 있고, 가비아 DNS의 CNAME(`kname` → `knamestudio.pages.dev`, `saju` → `sajustudio.pages.dev`)과 Cloudflare Pages Custom domains·HTTPS로 운영합니다. 하단 안내 상자에는 아직 사례가 공개되지 않은 역량으로 IoT 서버·원격 대시보드 UI를 적어 두었습니다. 기존 실적은 장비 펌웨어에서 IoT 서버와 MQTT 프로토콜로 인터페이스한 경험이며, 서버 자체를 자체 개발했다고 쓰지 않습니다.

## 히어로 인트로 영상

첫 화면 오른쪽 `hero-media` 자리에 10초 브랜드 영상이 `autoplay muted loop playsinline`로 반복 재생된다(포스터는 `.jpg`, 재생 실패·`prefers-reduced-motion: reduce`일 때는 포스터 장면 유지). 원본은 `downloads/hyperframes-test/iprotek-chorokong-intro-10s.mp4`(1920×1080, 6.4MB)이고, 웹 배포본은 오디오를 빼고 1440×810·crf 24로 다시 인코딩한 `assets/video/iprotek-chorokong-intro.mp4`(620KB)다. 영상은 프레임워크 없이 정적 파일로만 올린다.

## 배포

- 브랜치: `main`, 경로: `/` (루트)
- 사용자 도메인: `chorokong.com` (`CNAME` 파일 기준)
- DNS는 가비아에서 관리한다. 루트 도메인 A 레코드 4개와 `www` CNAME 설정이 필요하다.

## 연락처

문의 이메일은 `iprotek@naver.com`입니다. 페이지 문의 섹션의 메일 버튼이 이 주소로 연결됩니다.

## 브랜드 표기

초록콩(CHOROKONG)은 임베디드·IoT 전문 기업 아이프로텍(IPROTEK)의 공식 브랜드 및 홍보 페이지다. 이 문구는 메인 `index.html` 히어로(lead 아래 배지)와 푸터에 들어가 있고, `<meta name="description">`에도 포함한다.

- **상단 헤더 브랜드**: `chorokong` 소문자 워드마크(`choro`는 잉크색, `kong`은 초록색)와 **새싹 + 회로 트레이스** 심볼 마크. 심볼은 초록 그라데이션 둥근 사각형 안에 새싹(잎 두 장과 줄기)을 두고, 줄기 아래를 회로 트레이스와 패드 두 개로 이은 모양이다.
- **파비콘**: `favicon.svg`에 같은 심볼 마크 사용. 푸터의 작은 심볼도 같은 마크로 맞췄다.
- **푸터 법적 표기**: `아이프로텍(IPROTEK)` 공식 브랜드 표기는 그대로 둔다.
