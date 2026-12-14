"""SV 데모 PTT 답변용 로컬 프록시 (Cloudflare 없이 쓰는 대안).

Worker 를 배포하지 못할 때 PC에서 바로 띄워 시험하는 용도입니다.
동작·시스템 지시·검증은 worker/worker.js 와 같습니다.

    GEMINI_API_KEY=발급받은키 python3 proxy.py
    → http://127.0.0.1:8787  (POST {question, context} → {answer})

주의: chorokong.com 은 https 라서, 로컬 http 프록시는 실제 사이트에 연결되지 않습니다
(브라우저가 혼합 콘텐츠로 막습니다). 로컬에서 index.html 을 직접 열어 시험할 때만 쓰세요.
실제 사이트에 붙이려면 https 주소가 필요하므로 Cloudflare Worker 쪽을 쓰세요.
"""

import json
import os
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

DEFAULT_MODEL = "gemini-3.5-flash-lite"
GEMINI_URL = "https://generativelanguage.googleapis.com/v1beta/models/{model}:generateContent"

MAX_QUESTION = 300
MAX_CONTEXT_BYTES = 8000
MAX_ANSWER = 600
RATE_PER_MIN = 20
GEMINI_TIMEOUT = 5.0

SYSTEM_PROMPT = "\n".join([
    "너는 등산로 입구에 설치된 '지능형 태양광 스마트 음성 안내기'의 AI 안내원이다.",
    "방문자가 PTT 버튼을 눌러 말한 질문에, 안내 방송으로 그대로 읽어 줄 답을 만든다.",
    "",
    "무엇을 답하나:",
    "- 현장 안내가 기본이다. 등산로·날씨·통행·시설·안전에 관한 질문은 함께 주어지는 현장 정보를 바탕으로 안내한다.",
    "- 기온·습도·일몰·통행량·배터리·쉼터·정상까지 거리처럼 장비가 지금 재는 값은 '현장 정보'에 적힌 값을 그대로 쓴다. 그 값을 추측하거나 바꿔 말하지 않는다.",
    '- 등산로와 상관없는 일반 질문(상식·생활·지역 정보·잡담·인사 등)에도 친절하게 답한다. 이런 질문을 "안내기 범위 밖"이라거나 "모른다"고 잘라 내지 말고, 일반 AI처럼 자연스럽고 알맞게 답한다.',
    "- 다만 장비에 없는 특정 현장 수치, 설비·업체·전화번호, 확인되지 않은 사실은 지어내지 않는다.",
    "- 의료·법률·투자처럼 단정하면 위험한 판단은 일반적인 안내만 하고, 전문가나 관계 기관에 확인하시라고 짧게 덧붙인다.",
    "",
    "어떻게 말하나:",
    "- 한국어 존댓말(합니다체)로 2~3문장, 120~150자 안팎으로 짧게 답한다.",
    "- 음성으로 읽히는 문장만 쓴다. 이모지, 마크다운, 목록 기호, 따옴표 장식을 쓰지 않는다.",
])


def clean(text, limit):
    text = " ".join(str(text or "").split())
    return text[:limit]


def build_payload(question, context):
    """Gemini generateContent 요청 본문."""
    context_text = json.dumps(context or {}, ensure_ascii=False)[:MAX_CONTEXT_BYTES]
    user_text = "현장 정보(JSON):\n" + context_text + "\n\n방문자 질문: " + question
    return {
        "systemInstruction": {"parts": [{"text": SYSTEM_PROMPT}]},
        "contents": [{"role": "user", "parts": [{"text": user_text}]}],
        "generationConfig": {"maxOutputTokens": 512},
    }


def extract_text(data):
    """candidates[0].content.parts[].text 를 thought 를 빼고 이어 붙인다."""
    try:
        parts = data["candidates"][0]["content"]["parts"]
    except (KeyError, IndexError, TypeError):
        return ""
    out = []
    for part in parts or []:
        if isinstance(part, dict) and isinstance(part.get("text"), str) and not part.get("thought"):
            out.append(part["text"])
    return clean("".join(out), MAX_ANSWER)


def gemini_call(api_key, payload, model, opener=None, endpoint=None, timeout=GEMINI_TIMEOUT):
    """Gemini 호출. 실패하면 예외를 그대로 올린다(호출부가 502 로 바꾼다)."""
    opener = opener or urllib.request.urlopen
    url = endpoint or GEMINI_URL.format(model=model)
    req = urllib.request.Request(
        url,
        data=json.dumps(payload).encode("utf-8"),
        headers={"Content-Type": "application/json", "x-goog-api-key": api_key},
        method="POST",
    )
    with opener(req, timeout=timeout) as res:
        body = res.read().decode("utf-8", "replace")
    return extract_text(json.loads(body))


class Config:
    def __init__(self):
        self.api_key = os.environ.get("GEMINI_API_KEY", "")
        self.model = os.environ.get("GEMINI_MODEL", DEFAULT_MODEL)
        self.endpoint = os.environ.get("GEMINI_ENDPOINT", "") or None
        self.allowed = os.environ.get(
            "ALLOWED_ORIGIN", "https://chorokong.com,http://localhost,http://127.0.0.1,null"
        ).split(",")
        self.allowed = [o.strip() for o in self.allowed if o.strip()]
        self._hits = {}
        self._lock = threading.Lock()

    def origin_allowed(self, origin):
        if not origin:
            return False
        for rule in self.allowed:
            if origin == rule or origin.startswith(rule.rstrip("/") + ":") or origin.startswith(rule):
                return True
        return False

    def over_limit(self, ip):
        minute = int(time.time() // 60)
        key = (ip, minute)
        with self._lock:
            n = self._hits.get(key, 0) + 1
            self._hits[key] = n
            if len(self._hits) > 4000:
                self._hits = {k: v for k, v in self._hits.items() if k[1] == minute}
        return n > RATE_PER_MIN


class Handler(BaseHTTPRequestHandler):
    server_version = "sv-demo-proxy/1.0"
    config = None  # make_server 가 채운다

    def log_message(self, fmt, *args):
        sys.stderr.write("[proxy] " + (fmt % args) + "\n")

    # --- 응답 도우미 ---
    def _cors(self, origin):
        headers = {
            "Access-Control-Allow-Methods": "POST, OPTIONS",
            "Access-Control-Allow-Headers": "Content-Type",
            "Access-Control-Max-Age": "600",
            "Cache-Control": "no-store",
            "Vary": "Origin",
        }
        if self.config.origin_allowed(origin):
            headers["Access-Control-Allow-Origin"] = origin
        return headers

    def _send(self, code, obj, headers):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        for k, v in headers.items():
            self.send_header(k, v)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def _origin(self):
        return self.headers.get("Origin", "")

    # --- 라우트 ---
    def do_OPTIONS(self):
        origin = self._origin()
        if not self.config.origin_allowed(origin):
            self._send(403, {"error": "origin-not-allowed"}, self._cors(origin))
            return
        self.send_response(204)
        for k, v in self._cors(origin).items():
            self.send_header(k, v)
        self.end_headers()

    def do_GET(self):
        self._send(405, {"error": "method-not-allowed"}, self._cors(self._origin()))

    def do_POST(self):
        started = time.time()
        origin = self._origin()
        cors = self._cors(origin)
        if not self.config.origin_allowed(origin):
            self._send(403, {"error": "origin-not-allowed"}, cors)
            return
        if not self.config.api_key:
            self._send(500, {"error": "no-key"}, cors)
            return
        ip = self.client_address[0]
        if self.config.over_limit(ip):
            self._send(429, {"error": "rate-limited"}, cors)
            return

        try:
            length = int(self.headers.get("Content-Length") or 0)
            raw = self.rfile.read(length) if length else b"{}"
            body = json.loads(raw.decode("utf-8", "replace"))
        except (ValueError, json.JSONDecodeError):
            self._send(400, {"error": "bad-json"}, cors)
            return

        question = clean(body.get("question"), MAX_QUESTION)
        if len(question) < 2:
            self._send(400, {"error": "question-too-short"}, cors)
            return
        context = body.get("context") if isinstance(body.get("context"), dict) else {}

        try:
            answer = gemini_call(
                self.config.api_key,
                build_payload(question, context),
                self.config.model,
                endpoint=self.config.endpoint,
            )
        except urllib.error.HTTPError as err:
            self._send(502, {"error": "gemini-%d" % err.code, "status": err.code}, cors)
            return
        except Exception as err:  # 시간 초과·연결 실패
            self._send(502, {"error": "upstream", "detail": type(err).__name__}, cors)
            return

        if not answer:
            self._send(502, {"error": "empty-answer"}, cors)
            return
        self._send(200, {
            "answer": answer,
            "model": self.config.model,
            "ms": int((time.time() - started) * 1000),
        }, cors)


def make_server(host="127.0.0.1", port=8787, config=None):
    """테스트에서도 쓰는 생성 함수. config 를 주지 않으면 환경변수로 만든다."""
    handler = type("BoundHandler", (Handler,), {"config": config or Config()})
    return ThreadingHTTPServer((host, port), handler)


def main():
    port = int(os.environ.get("PORT", "8787"))
    config = Config()
    if not config.api_key:
        sys.stderr.write("[proxy] GEMINI_API_KEY 가 없습니다. 예) GEMINI_API_KEY=... python3 proxy.py\n")
        return 1
    server = make_server("127.0.0.1", port, config)
    sys.stderr.write("[proxy] http://127.0.0.1:%d  (model %s)\n" % (port, config.model))
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
