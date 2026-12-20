#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

FORCE_BUILD=0
OPEN_BROWSER=1
if [[ "${NO_OPEN:-0}" == "1" ]]; then
  OPEN_BROWSER=0
fi

PY_ARGS=()

usage() {
  cat <<'EOF'
Usage: ./start.sh [options]

Starts Ink2Web Lite using Python 3's built-in HTTP server and proxy (serve.py),
without needing Vite running.

Options:
  --build          Rebuild dist/ via `npm run build` before starting
  --no-open        Do not open the browser automatically (or set NO_OPEN=1)
  --host <addr>    Bind address (default: HOST env or 127.0.0.1)
  --port <port>    Bind port (default: PORT env or 5173)
  --dist <dir>     Serve a custom dist/ directory
  -h, --help       Show this help message

Environment variables (also read from .env / .env.local):
  OLLAMA_HOST      Ollama URL (default: http://127.0.0.1:11434)
  GENAI_URL        Purdue GenAI Studio URL (default: https://genai.rcac.purdue.edu)
  GENAI_API_KEY    API key for Purdue GenAI Studio
  HOST, PORT       Bind host and port
  NO_OPEN=1        Skip opening the browser
EOF
}

while [[ $# -gt 0 ]]; do
  case "$1" in
    --build)
      FORCE_BUILD=1
      shift
      ;;
    --no-open)
      OPEN_BROWSER=0
      shift
      ;;
    --host|--port|--dist)
      if [[ $# -lt 2 ]]; then
        echo "Error: $1 requires a value." >&2
        exit 1
      fi
      PY_ARGS+=("$1" "$2")
      shift 2
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "Error: unknown option '$1' (try --help)." >&2
      exit 1
      ;;
  esac
done

if ! command -v python3 >/dev/null 2>&1; then
  echo "Error: python3 is required to run start.sh, but it was not found on PATH." >&2
  exit 1
fi

if [[ "$FORCE_BUILD" -eq 1 || ! -f "$SCRIPT_DIR/dist/index.html" ]]; then
  if command -v npm >/dev/null 2>&1 && [[ -d "$SCRIPT_DIR/node_modules" ]]; then
    echo "Building Ink2Web Lite frontend (dist/)..."
    (cd "$SCRIPT_DIR" && npm run build)
  else
    echo "Error: $SCRIPT_DIR/dist/index.html is missing and cannot be built automatically." >&2
    echo "Run \`npm install && npm run build\` in $SCRIPT_DIR, or place a prebuilt dist/ folder alongside start.sh." >&2
    exit 1
  fi
fi

if [[ "$OPEN_BROWSER" -eq 1 ]]; then
  PY_ARGS+=("--open")
fi

exec python3 "$SCRIPT_DIR/serve.py" "${PY_ARGS[@]}"
