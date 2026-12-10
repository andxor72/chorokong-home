# chorokong-home

`chorokong.com` 회사 홈페이지입니다. GitHub Pages로 배포되는 정적 사이트입니다.

## 구성

| 파일 | 설명 |
| --- | --- |
| `index.html` | 홈페이지 전체 (스타일 포함, 외부 라이브러리 없음) |
| `CNAME` | 사용자 도메인 `chorokong.com` |
| `favicon.svg` | 사이트 아이콘 |
| `robots.txt` | 검색 로봇 허용 |

## 수정 방법

1. `index.html`을 연다.
2. 문구는 `<body>` 안의 텍스트를, 색·여백은 상단 `<style>`의 `:root` 변수를 고친다.
3. 저장하고 `main` 브랜치에 커밋·푸시하면 1~2분 뒤 사이트에 반영된다.

```bash
git add .
git commit -m "문구 수정"
git push
```

## 배포

- 브랜치: `main`, 경로: `/` (루트)
- 사용자 도메인: `chorokong.com` (`CNAME` 파일 기준)
- DNS는 가비아에서 관리한다. 루트 도메인 A 레코드 4개와 `www` CNAME 설정이 필요하다.

## 연락처

문의 이메일은 준비 중입니다. 페이지의 문의 섹션에 실제 연락처를 넣을 때까지는
`contact@chorokong.com`을 임시 주소로 표시해 두었습니다.
