"""Unit and integration tests for serve.py (stdlib only)."""

from __future__ import annotations

import gzip
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import os
from pathlib import Path
import sys
import tempfile
import threading
import time
import unittest
from urllib.error import HTTPError
from urllib.request import Request, urlopen

ROOT = Path(__file__).resolve().parent.parent
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import serve  # noqa: E402


class MockUpstreamHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def log_message(self, format: str, *args: object) -> None:
        return

    def _record_and_reply(self) -> None:
        length = int(self.headers.get("Content-Length") or "0")
        body = self.rfile.read(length) if length > 0 else b""
        record = {
            "method": self.command,
            "path": self.path,
            "headers": {k.lower(): v for k, v in self.headers.items()},
            "body": body.decode("utf-8", errors="replace"),
        }
        self.server.recorded.append(record)  # type: ignore[attr-defined]

        if self.path.startswith("/api/stream"):
            self.send_response(200)
            self.send_header("Content-Type", "application/x-ndjson")
            self.send_header("Transfer-Encoding", "chunked")
            self.end_headers()
            for part in (b'{"chunk":1}\n', b'{"chunk":2}\n'):
                frame = f"{len(part):x}\r\n".encode("ascii") + part + b"\r\n"
                self.wfile.write(frame)
                self.wfile.flush()
                time.sleep(0.05)
            self.wfile.write(b"0\r\n\r\n")
            self.wfile.flush()
            return

        if "/api/gzip" in self.path:
            raw = json.dumps(record).encode("utf-8")
            compressed = gzip.compress(raw)
            self.send_response(200)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Encoding", "gzip")
            self.send_header("Content-Length", str(len(compressed)))
            self.end_headers()
            if self.command != "HEAD":
                self.wfile.write(compressed)
            return

        payload = json.dumps(record).encode("utf-8")
        self.send_response(200)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Retry-After", "3")
        self.send_header("Content-Length", str(len(payload)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def do_GET(self) -> None:
        self._record_and_reply()

    def do_POST(self) -> None:
        self._record_and_reply()

    def do_HEAD(self) -> None:
        self._record_and_reply()

    def do_OPTIONS(self) -> None:
        self._record_and_reply()


class ServeHelpersTest(unittest.TestCase):
    def test_load_env_fallbacks_and_precedence(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            base = Path(tmp)
            (base / ".env").write_text(
                "# comment\nGENAI_API_KEY='from-env'\nOLLAMA_HOST=\"http://localhost:11434\"\n",
                encoding="utf-8",
            )
            (base / ".env.local").write_text(
                "GENAI_API_KEY=from-local\nEMPTY_VAL=\n",
                encoding="utf-8",
            )
            fb = serve.load_env_fallbacks(base)
            self.assertEqual(fb["GENAI_API_KEY"], "from-local")
            self.assertEqual(fb["OLLAMA_HOST"], "http://localhost:11434")

            prev = os.environ.get("GENAI_API_KEY")
            try:
                os.environ["GENAI_API_KEY"] = "from-process"
                self.assertEqual(serve.env_or_fallback("GENAI_API_KEY", fb, "def"), "from-process")
                os.environ.pop("GENAI_API_KEY", None)
                self.assertEqual(serve.env_or_fallback("GENAI_API_KEY", fb, "def"), "from-local")
                self.assertEqual(serve.env_or_fallback("EMPTY_VAL", fb, "def"), "def")
            finally:
                if prev is not None:
                    os.environ["GENAI_API_KEY"] = prev
                else:
                    os.environ.pop("GENAI_API_KEY", None)

    def test_strip_prefix_path(self) -> None:
        self.assertEqual(serve.strip_prefix_path("/ollama", "/ollama"), "/")
        self.assertEqual(serve.strip_prefix_path("/ollama/api/tags", "/ollama"), "/api/tags")
        self.assertIsNone(serve.strip_prefix_path("/ollama2/api/tags", "/ollama"))
        self.assertIsNone(serve.strip_prefix_path("/assets/app.js", "/ollama"))


class ServeIntegrationTest(unittest.TestCase):
    def setUp(self) -> None:
        self.tmp = tempfile.TemporaryDirectory()
        self.dist = Path(self.tmp.name) / "dist"
        (self.dist / "pdfjs" / "wasm").mkdir(parents=True)
        (self.dist / "assets").mkdir(parents=True)
        (self.dist / "index.html").write_text("<html><body>Ink2Web</body></html>", encoding="utf-8")
        (self.dist / "pdfjs" / "wasm" / "openjpeg.wasm").write_bytes(b"\x00asm")
        (self.dist / "assets" / "worker.mjs").write_text("export default 1;", encoding="utf-8")
        (Path(self.tmp.name) / "secret.txt").write_text("top-secret", encoding="utf-8")

        self.upstream = ThreadingHTTPServer(("127.0.0.1", 0), MockUpstreamHandler)
        self.upstream.recorded = []  # type: ignore[attr-defined]
        self.upstream_thread = threading.Thread(target=self.upstream.serve_forever, daemon=True)
        self.upstream_thread.start()
        up_port = self.upstream.server_address[1]

        self.server = serve.create_server(
            "127.0.0.1",
            0,
            dist_dir=self.dist,
            ollama_host=f"http://127.0.0.1:{up_port}",
            genai_url=f"http://127.0.0.1:{up_port}/v1beta",
            genai_api_key="sk-test-secret",
            quiet=True,
        )
        self.server_thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.server_thread.start()
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}"

    def tearDown(self) -> None:
        self.server.shutdown()
        self.server.server_close()
        self.upstream.shutdown()
        self.upstream.server_close()
        self.tmp.cleanup()

    def test_static_files_mime_and_traversal(self) -> None:
        with urlopen(f"{self.base_url}/") as r:
            self.assertEqual(r.status, 200)
            self.assertIn("text/html", r.headers.get("Content-Type", ""))
            self.assertIn(b"Ink2Web", r.read())

        with urlopen(f"{self.base_url}/pdfjs/wasm/openjpeg.wasm") as r:
            self.assertEqual(r.headers.get("Content-Type"), "application/wasm")
            self.assertEqual(r.read(), b"\x00asm")

        with urlopen(f"{self.base_url}/assets/worker.mjs") as r:
            self.assertIn("javascript", r.headers.get("Content-Type", ""))

        with self.assertRaises(HTTPError) as missing:
            urlopen(f"{self.base_url}/missing.js")
        self.assertEqual(missing.exception.code, 404)

        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1])
        conn.request("GET", "/../secret.txt")
        resp = conn.getresponse()
        resp.read()
        conn.close()
        self.assertEqual(resp.status, 403)

    def test_ollama_proxy_and_streaming(self) -> None:
        req = Request(
            f"{self.base_url}/ollama/api/generate?foo=bar",
            data=b'{"model":"test"}',
            headers={"Content-Type": "application/json", "Origin": "http://127.0.0.1:5173"},
            method="POST",
        )
        with urlopen(req) as r:
            self.assertEqual(r.status, 200)
            self.assertEqual(r.headers.get("Retry-After"), "3")
            data = json.loads(r.read().decode("utf-8"))
        self.assertEqual(data["method"], "POST")
        self.assertEqual(data["path"], "/api/generate?foo=bar")
        self.assertEqual(data["body"], '{"model":"test"}')
        self.assertNotIn("origin", data["headers"])

        # Streaming chunked response yields first chunk before second arrives
        conn = http.client.HTTPConnection("127.0.0.1", self.server.server_address[1])
        conn.request("POST", "/ollama/api/stream", body=b"{}")
        resp = conn.getresponse()
        self.assertEqual(resp.status, 200)
        first = resp.readline()
        self.assertEqual(first, b'{"chunk":1}\n')
        second = resp.readline()
        self.assertEqual(second, b'{"chunk":2}\n')
        conn.close()

    def test_genai_proxy_auth_and_cookie_strip(self) -> None:
        req = Request(
            f"{self.base_url}/genai/api/models",
            headers={
                "Origin": "http://127.0.0.1:5173",
                "Referer": "http://127.0.0.1:5173/",
                "Sec-Fetch-Mode": "cors",
                "Accept-Encoding": "gzip, deflate, br",
                "Cookie": "session=abc",
            },
            method="GET",
        )
        with urlopen(req) as r:
            data = json.loads(r.read().decode("utf-8"))
        self.assertEqual(data["path"], "/v1beta/api/models")
        self.assertNotIn("origin", data["headers"])
        self.assertNotIn("referer", data["headers"])
        self.assertNotIn("sec-fetch-mode", data["headers"])
        self.assertNotIn("cookie", data["headers"])
        self.assertEqual(data["headers"].get("accept-encoding"), "identity")
        self.assertEqual(data["headers"].get("authorization"), "Bearer sk-test-secret")

        # If upstream ignores Accept-Encoding: identity and returns gzip anyway, Content-Encoding is preserved
        req_gz = Request(f"{self.base_url}/genai/api/gzip", method="GET")
        with urlopen(req_gz) as r:
            self.assertEqual(r.headers.get("Content-Encoding"), "gzip")
            decompressed = gzip.decompress(r.read()).decode("utf-8")
            self.assertEqual(json.loads(decompressed)["path"], "/v1beta/api/gzip")

        # Preserves explicit incoming Authorization header
        req2 = Request(
            f"{self.base_url}/genai/api/models",
            headers={"Authorization": "Bearer custom-key"},
            method="GET",
        )
        with urlopen(req2) as r:
            data2 = json.loads(r.read().decode("utf-8"))
        self.assertEqual(data2["headers"].get("authorization"), "Bearer custom-key")

    def test_unreachable_upstream_returns_502_json(self) -> None:
        bad_server = serve.create_server(
            "127.0.0.1",
            0,
            dist_dir=self.dist,
            ollama_host="http://127.0.0.1:1",
            genai_url="http://127.0.0.1:1",
            genai_api_key="",
            quiet=True,
        )
        t = threading.Thread(target=bad_server.serve_forever, daemon=True)
        t.start()
        try:
            with self.assertRaises(HTTPError) as err:
                urlopen(f"http://127.0.0.1:{bad_server.server_address[1]}/ollama/api/tags")
            self.assertEqual(err.exception.code, 502)
            payload = json.loads(err.exception.read().decode("utf-8"))
            self.assertIn("Proxy failed reaching", payload["error"])
        finally:
            bad_server.shutdown()
            bad_server.server_close()


if __name__ == "__main__":
    unittest.main()
