#!/usr/bin/env python3
"""Zero-dependency HTTP server + /ollama and /genai streaming proxy for Ink2Web Lite."""

from __future__ import annotations

import argparse
import http.client
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import mimetypes
import os
from pathlib import Path
import ssl
import sys
import threading
from typing import Optional
from urllib.parse import unquote, urlsplit
import webbrowser

MAX_REQUEST_BODY = 128 * 1024 * 1024
DEFAULT_PORT = 5173
PORT_SCAN_COUNT = 20

HOP_BY_HOP_AND_STRIP = {
    "connection",
    "keep-alive",
    "proxy-authenticate",
    "proxy-authorization",
    "te",
    "trailers",
    "transfer-encoding",
    "upgrade",
    "host",
    "origin",
    "referer",
    "accept-encoding",
}

MIME_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".htm": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".gif": "image/gif",
    ".ico": "image/x-icon",
    ".wasm": "application/wasm",
    ".icc": "application/vnd.iccprofile",
    ".txt": "text/plain; charset=utf-8",
}


def read_dotenv_file(path: Path, out: dict[str, str]) -> None:
    """Reads KEY=VALUE pairs from a dotenv file into `out`."""
    try:
        text = path.read_text(encoding="utf-8")
    except OSError:
        return
    for raw in text.splitlines():
        line = raw.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        k, v = line.split("=", 1)
        key = k.strip()
        if not key:
            continue
        val = v.strip()
        if len(val) >= 2 and (
            (val.startswith('"') and val.endswith('"'))
            or (val.startswith("'") and val.endswith("'"))
        ):
            val = val[1:-1]
        out[key] = val


def load_env_fallbacks(base_dir: Path) -> dict[str, str]:
    """Loads `.env` then `.env.local` from `base_dir` (later files override earlier)."""
    vars_map: dict[str, str] = {}
    read_dotenv_file(base_dir / ".env", vars_map)
    read_dotenv_file(base_dir / ".env.local", vars_map)
    return vars_map


def env_or_fallback(name: str, fallbacks: dict[str, str], default: str) -> str:
    """Returns non-empty process env var, else dotenv fallback, else `default`."""
    val = os.environ.get(name, "").strip()
    if val:
        return val
    fb = fallbacks.get(name, "").strip()
    if fb:
        return fb
    return default


def strip_prefix_path(path: str, prefix: str) -> Optional[str]:
    """Strips an exact route prefix ('/ollama' or '/genai'), returning None if unmatched."""
    if path == prefix:
        return "/"
    if path.startswith(prefix + "/"):
        return path[len(prefix) :]
    return None


def guess_mime(path: Path) -> str:
    """Returns an explicit MIME type for web/WASM assets or falls back to mimetypes."""
    ext = path.suffix.lower()
    if ext in MIME_TYPES:
        return MIME_TYPES[ext]
    guessed, _ = mimetypes.guess_type(str(path))
    return guessed or "application/octet-stream"


class Ink2WebServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True

    def __init__(
        self,
        server_address: tuple[str, int],
        *,
        dist_dir: Path,
        ollama_host: str,
        genai_url: str,
        genai_api_key: str,
        quiet: bool = False,
    ) -> None:
        self.dist_dir = dist_dir.resolve()
        self.ollama_host = ollama_host.rstrip("/")
        self.genai_url = genai_url.rstrip("/")
        self.genai_api_key = genai_api_key
        self.quiet = quiet
        super().__init__(server_address, Ink2WebHandler)


class Ink2WebHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    server: Ink2WebServer

    def log_message(self, format: str, *args: object) -> None:
        if not self.server.quiet:
            super().log_message(format, *args)

    def _send_json_error(self, status: int, message: str) -> None:
        body = json.dumps({"error": message}).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)
            self.wfile.flush()

    def _handle_request(self) -> None:
        parsed = urlsplit(self.path)
        req_path = parsed.path or "/"

        ollama_rest = strip_prefix_path(req_path, "/ollama")
        if ollama_rest is not None:
            self._proxy(self.server.ollama_host, ollama_rest, parsed.query, is_genai=False)
            return

        genai_rest = strip_prefix_path(req_path, "/genai")
        if genai_rest is not None:
            self._proxy(self.server.genai_url, genai_rest, parsed.query, is_genai=True)
            return

        if self.command not in ("GET", "HEAD"):
            self._send_json_error(405, "Method not allowed.")
            return

        self._serve_static(req_path)

    def do_GET(self) -> None:
        self._handle_request()

    def do_HEAD(self) -> None:
        self._handle_request()

    def do_POST(self) -> None:
        self._handle_request()

    def do_PUT(self) -> None:
        self._handle_request()

    def do_DELETE(self) -> None:
        self._handle_request()

    def do_PATCH(self) -> None:
        self._handle_request()

    def do_OPTIONS(self) -> None:
        self._handle_request()

    def _serve_static(self, req_path: str) -> None:
        rel = unquote(req_path).lstrip("/")
        if not rel:
            rel = "index.html"
        candidate = (self.server.dist_dir / rel).resolve()
        try:
            candidate.relative_to(self.server.dist_dir)
        except ValueError:
            self.send_error(403, "Forbidden")
            return

        if candidate.is_dir():
            candidate = (candidate / "index.html").resolve()
            try:
                candidate.relative_to(self.server.dist_dir)
            except ValueError:
                self.send_error(403, "Forbidden")
                return

        if not candidate.is_file():
            self.send_error(404, "Not Found")
            return

        try:
            data = candidate.read_bytes()
        except OSError:
            self.send_error(500, "Failed to read file")
            return

        self.send_response(200)
        self.send_header("Content-Type", guess_mime(candidate))
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Connection", "close")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(data)
            self.wfile.flush()

    def _proxy(self, base_url: str, stripped_path: str, query: str, *, is_genai: bool) -> None:
        raw_len = self.headers.get("Content-Length")
        body: Optional[bytes] = None
        if raw_len is not None:
            try:
                length = int(raw_len)
            except ValueError:
                self._send_json_error(400, "Invalid Content-Length header.")
                return
            if length < 0:
                self._send_json_error(400, "Invalid Content-Length header.")
                return
            if length > MAX_REQUEST_BODY:
                self._send_json_error(413, "Request body exceeds 128 MiB limit.")
                return
            if length > 0:
                body = self.rfile.read(length)
        elif self.headers.get("Transfer-Encoding", "").lower() == "chunked":
            self._send_json_error(411, "Chunked request bodies are not supported.")
            return

        upstream = urlsplit(base_url)
        base_path = upstream.path.rstrip("/")
        target_path = f"{base_path}{stripped_path}"
        if query:
            target_path = f"{target_path}?{query}"
        full_target = f"{upstream.scheme}://{upstream.netloc}{target_path}"

        out_headers: dict[str, str] = {}
        has_auth = False
        for k, v in self.headers.items():
            kl = k.lower()
            if kl in HOP_BY_HOP_AND_STRIP or kl.startswith("sec-fetch-"):
                continue
            if is_genai and kl == "cookie":
                continue
            if kl == "authorization":
                has_auth = True
            out_headers[k] = v

        out_headers["Accept-Encoding"] = "identity"
        if is_genai and not has_auth and self.server.genai_api_key:
            out_headers["Authorization"] = f"Bearer {self.server.genai_api_key}"

        conn: Optional[http.client.HTTPConnection] = None
        try:
            host = upstream.hostname
            if not host:
                raise ValueError(f"Invalid upstream URL: {base_url}")
            if upstream.scheme == "https":
                ssl_ctx = ssl.create_default_context()
                if ssl_ctx.cert_store_stats().get("x509_ca", 0) == 0 and Path("/etc/ssl/cert.pem").is_file():
                    ssl_ctx.load_verify_locations(cafile="/etc/ssl/cert.pem")
                conn = http.client.HTTPSConnection(
                    host,
                    upstream.port or 443,
                    timeout=600,
                    context=ssl_ctx,
                )
            elif upstream.scheme == "http":
                conn = http.client.HTTPConnection(host, upstream.port or 80, timeout=600)
            else:
                raise ValueError(f"Unsupported upstream scheme: {upstream.scheme}")

            conn.request(self.command, target_path, body=body, headers=out_headers)
            resp = conn.getresponse()

            self.send_response(resp.status, resp.reason)
            is_chunked = "chunked" in resp.getheader("Transfer-Encoding", "").lower()
            for header_name in ("Content-Type", "Content-Encoding", "Retry-After", "Cache-Control"):
                val = resp.getheader(header_name)
                if val is not None:
                    self.send_header(header_name, val)
            if not is_chunked:
                cl = resp.getheader("Content-Length")
                if cl is not None:
                    self.send_header("Content-Length", cl)
            self.send_header("Connection", "close")
            self.end_headers()

            if self.command != "HEAD":
                while True:
                    chunk = resp.read1(8192)
                    if not chunk:
                        break
                    self.wfile.write(chunk)
                    self.wfile.flush()
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception as exc:
            if not getattr(self, "_headers_buffer", None):
                try:
                    self._send_json_error(502, f"Proxy failed reaching {full_target}: {exc}")
                except OSError:
                    pass
        finally:
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass


def create_server(
    host: str,
    port: int,
    *,
    dist_dir: Path,
    ollama_host: str,
    genai_url: str,
    genai_api_key: str,
    auto_port: bool = False,
    quiet: bool = False,
) -> Ink2WebServer:
    """Creates an `Ink2WebServer`, optionally scanning upward if the default port is busy."""
    if not auto_port:
        return Ink2WebServer(
            (host, port),
            dist_dir=dist_dir,
            ollama_host=ollama_host,
            genai_url=genai_url,
            genai_api_key=genai_api_key,
            quiet=quiet,
        )

    last_err: Optional[OSError] = None
    for candidate in range(port, port + PORT_SCAN_COUNT):
        try:
            return Ink2WebServer(
                (host, candidate),
                dist_dir=dist_dir,
                ollama_host=ollama_host,
                genai_url=genai_url,
                genai_api_key=genai_api_key,
                quiet=quiet,
            )
        except OSError as exc:
            last_err = exc
    assert last_err is not None
    raise last_err


def parse_args(argv: Optional[list[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(description="Serve Ink2Web Lite dist/ with /ollama and /genai proxies.")
    parser.add_argument("--host", default=None, help="Bind address (default: HOST env or 127.0.0.1)")
    parser.add_argument("--port", type=int, default=None, help="Bind port (default: PORT env or 5173)")
    parser.add_argument("--dist", type=Path, default=None, help="Path to built dist/ folder")
    parser.add_argument("--open", action="store_true", help="Open the app URL in the default browser")
    return parser.parse_args(argv)


def main(argv: Optional[list[str]] = None) -> int:
    args = parse_args(argv)
    base_dir = Path(__file__).resolve().parent
    fallbacks = load_env_fallbacks(base_dir)

    host = args.host or os.environ.get("HOST", "").strip() or "127.0.0.1"
    env_port_raw = os.environ.get("PORT", "").strip()
    explicit_port = args.port is not None or bool(env_port_raw)
    if args.port is not None:
        port = args.port
    elif env_port_raw:
        try:
            port = int(env_port_raw)
        except ValueError:
            print(f"Error: invalid PORT value: {env_port_raw!r}", file=sys.stderr)
            return 1
    else:
        port = DEFAULT_PORT

    dist_dir = (args.dist or (base_dir / "dist")).resolve()
    if not (dist_dir / "index.html").is_file():
        print(
            f"Error: {dist_dir / 'index.html'} not found. Run `npm run build` first or pass --dist.",
            file=sys.stderr,
        )
        return 1

    ollama_host = env_or_fallback("OLLAMA_HOST", fallbacks, "http://127.0.0.1:11434").rstrip("/")
    genai_url = env_or_fallback("GENAI_URL", fallbacks, "https://genai.rcac.purdue.edu").rstrip("/")
    genai_api_key = env_or_fallback("GENAI_API_KEY", fallbacks, "")

    try:
        server = create_server(
            host,
            port,
            dist_dir=dist_dir,
            ollama_host=ollama_host,
            genai_url=genai_url,
            genai_api_key=genai_api_key,
            auto_port=not explicit_port,
        )
    except OSError as exc:
        print(f"Error: could not bind {host}:{port}: {exc}", file=sys.stderr)
        return 1

    bound_host, bound_port = server.server_address[:2]
    display_host = "127.0.0.1" if bound_host == "0.0.0.0" else bound_host
    url = f"http://{display_host}:{bound_port}"
    key_note = "API key configured" if genai_api_key else "API key not set"
    print(f"Ink2Web Lite running at {url}")
    print(f"  Ollama proxy: /ollama -> {ollama_host}")
    print(f"  GenAI proxy:  /genai  -> {genai_url} ({key_note})")
    print("Press Ctrl+C to stop.")

    if args.open:
        timer = threading.Timer(0.25, webbrowser.open, args=(url,))
        timer.daemon = True
        timer.start()

    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print("\nStopping Ink2Web Lite.")
    finally:
        server.server_close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
