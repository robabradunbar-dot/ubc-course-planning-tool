#!/bin/bash
set -euo pipefail

cd -- "$(dirname -- "$0")/.."
planner_port="${PLANNER_PORT:-8000}"

report_github_activity() {
  local repo="${1%.git}" upstream_ref="$2" activity
  case "$repo" in
    https://github.com/*) repo="${repo#https://github.com/}" ;;
    git@github.com:*) repo="${repo#git@github.com:}" ;;
    ssh://git@github.com/*) repo="${repo#ssh://git@github.com/}" ;;
    *) return 0 ;;
  esac
  if [[ ! "$repo" =~ ^[a-zA-Z0-9-]+/[a-zA-Z0-9_.-]+$ ]]; then
    return 0
  fi
  if command -v gh >/dev/null 2>&1 &&
    activity=$(GH_PROMPT_DISABLED=1 GH_NO_UPDATE_NOTIFIER=1 gh api --hostname github.com --method GET "repos/$repo/activity" \
      -f "ref=$upstream_ref" -f direction=desc -F per_page=1 \
      --jq '.[0] | select(.actor.login) | "\(.activity_type | gsub("_"; " ")) by @\(.actor.login) (\(.after[:7]))"' 2>/dev/null) &&
    [[ -n "$activity" ]]; then
    printf 'Latest GitHub activity on %s: %s\n' "${upstream_ref#refs/heads/}" "$activity"
  else
    echo "Latest GitHub activity unavailable. Check that GitHub CLI is signed in with access to this repository."
  fi
}

if [[ "${1:-}" == "--sync" ]]; then
  if project_root=$(git rev-parse --show-toplevel 2>/dev/null) &&
    [[ "$project_root" == "$(pwd -P)" ]] &&
    branch=$(git symbolic-ref --quiet --short HEAD) &&
    remote=$(git config --get "branch.$branch.remote") &&
    [[ "$remote" != "." ]] &&
    upstream_branch=$(git config --get "branch.$branch.merge"); then
    upstream="$remote/${upstream_branch#refs/heads/}"
    echo "Checking $branch against $upstream..."
    if ! GIT_TERMINAL_PROMPT=0 git fetch -- "$remote" "$upstream_branch"; then
      echo "Git fetch failed. Could not compare with the current remote branch. Continuing with local files."
    elif counts=$(git rev-list --left-right --count 'HEAD...@{upstream}') &&
      read -r ahead behind <<< "$counts"; then
      if (( ahead == 0 && behind == 0 )); then
        echo "Local commits match $upstream."
      else
        echo "Local branch is $ahead commit(s) ahead and $behind behind $upstream."
        if (( behind > 0 )); then
          if git merge --ff-only --no-autostash --no-overwrite-ignore '@{upstream}'; then
            echo "Local commits now match $upstream."
          else
            echo "Git update could not fast-forward. Review the Git output above. Continuing with local files."
          fi
        fi
      fi
    else
      echo "Could not compare local commits with $upstream. Continuing with local files."
    fi
    if changes=$(git status --porcelain) && [[ -n "$changes" ]]; then
      echo "Local checkout has uncommitted file changes. The server will use those local files."
    fi
    if remote_url=$(git remote get-url "$remote"); then
      report_github_activity "$remote_url" "$upstream_branch"
    fi
  else
    echo "Git update skipped. This folder needs a checked-out branch that tracks a remote branch."
  fi
fi

if lsof -nP -iTCP:"$planner_port" -sTCP:LISTEN >/dev/null 2>&1; then
  echo "Port $planner_port is already in use; leaving the existing server running."
  if [[ "${1:-}" == "--sync" ]]; then
    echo "Restart that server to load any updates."
  fi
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
