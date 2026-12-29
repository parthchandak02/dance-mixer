#!/usr/bin/env bash
# Run Mixer: the editor server and, when library/.venv is there, the song library behind it. Reads .env.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -f .env ]; then set -a; . ./.env; set +a; fi
[ -f dist/index.html ] || npm run build
pids=()
trap 'kill "${pids[@]}" 2>/dev/null || true' EXIT INT TERM
if [ -x library/.venv/bin/python ]; then
  port="${LIBRARY_PORT:-8830}"
  export LIBRARY_URL="${LIBRARY_URL:-http://127.0.0.1:$port}"
  library/.venv/bin/python -m uvicorn --app-dir library mixer_library.app:app --host 127.0.0.1 --port "$port" --no-proxy-headers &
  pids+=($!)
  for _ in $(seq 60); do (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null && break; sleep 0.5; done
else
  echo "Running the editor only. For the song library and Claude, see the README."
fi
node server/server.mjs &
pids+=($!)
wait -n
