#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
planner_port="${PLANNER_PORT:-8000}"

if lsof -nP -iTCP:"$planner_port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $planner_port is already in use; leaving the existing server running."
  exit 0
fi

# Skip broken or outdated system Python installations, including Intel-only
# interpreters on Apple Silicon. uv-managed installations are also supported.
for planner_python in "${PLANNER_PYTHON:-python3.13}" python3 /usr/bin/python3 \
  "$HOME"/.local/share/uv/python/cpython-3.13-*/bin/python3.13; do
  if "$planner_python" -c 'import sys; sys.exit(sys.version_info < (3, 10))' >/dev/null 2>&1; then
    export PLANNER_DATA_DIR="${PLANNER_DATA_DIR:-$PWD/planner-data}"
    export PYTHONUNBUFFERED=1
    exec "$planner_python" server.py
  fi
done

echo "No working Python 3.10+ was found. Install Python or set PLANNER_PYTHON to its executable." >&2
exit 1
