#!/usr/bin/env bash
# Start the Remembering audio server on this Mac.
#   ./server/run.sh                      uv-managed venv in server/.venv (created on first run)
#   PYTHON=/path/to/python ./server/run.sh   use an existing environment instead
# Extra flags go to the server, e.g. ./server/run.sh --port 9000 --no-vlm  (see --help)
set -euo pipefail
HERE="$(cd "$(dirname "$0")" && pwd)"
cd "$HERE"

if [[ "$(uname -s)" != "Darwin" || "$(uname -m)" != "arm64" ]]; then
  echo "warning: Stable Audio 3 MLX needs an Apple Silicon Mac (this is $(uname -s)/$(uname -m))." >&2
fi

if [[ -n "${PYTHON:-}" ]]; then
  exec "$PYTHON" -m remembering_audio.app "$@"
fi

if ! command -v uv >/dev/null 2>&1; then
  echo "uv not found: install it (https://docs.astral.sh/uv/) or run with PYTHON=/path/to/python" >&2
  exit 1
fi
if [[ ! -x .venv/bin/python ]]; then
  echo "Creating server/.venv (one-time setup)..."
  uv venv --python 3.12 .venv
  uv pip install --python .venv/bin/python -r requirements-lock.txt
fi
exec .venv/bin/python -m remembering_audio.app "$@"
