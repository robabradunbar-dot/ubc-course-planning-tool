#!/bin/bash
set -euo pipefail
cd -- "$(dirname -- "$0")/.."

planner_python="${PLANNER_PYTHON:-python3}"
"$planner_python" -c 'import sys; sys.exit(0 if sys.version_info >= (3, 10) else "Python 3.10+ is required.")'
export PLANNER_HOST=127.0.0.1
export PLANNER_PORT="${PLANNER_PORT:-8000}"
export PLANNER_PUBLIC_ORIGIN="${PLANNER_PUBLIC_ORIGIN:-https://open.jupyter.ubc.ca}"
export PLANNER_DATA_DIR="${PLANNER_DATA_DIR:-$PWD/planner-data}"
export PYTHONUNBUFFERED=1

if [ -n "${JUPYTERHUB_SERVICE_PREFIX:-}" ]; then
  echo "Open this path on your Jupyter site: ${JUPYTERHUB_SERVICE_PREFIX%/}/proxy/$PLANNER_PORT/"
else
  echo "Open your Jupyter user URL followed by /proxy/$PLANNER_PORT/ (with the trailing slash)."
fi
exec "$planner_python" server.py
