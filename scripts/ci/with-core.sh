#!/usr/bin/env bash
# Starts Core (serve), Reverb and a queue worker, creates a one-off administrator with a
# random password, provisions the Mozia Tasks backend, runs "$@", and stops everything.
# Everything happens in ONE CircleCI step: CircleCI ends background processes when a step ends.
set -euo pipefail
CORE_DIR=${CORE_DIR:-$HOME/mozia-core}
RUN_DIR=/tmp/core-run
mkdir -p "$RUN_DIR" test-results/core-logs
export MOZIA_SERVER_URL=http://127.0.0.1:18480
export MOZIA_REVERB_KEY=mozia-ci-key MOZIA_REVERB_HOST=127.0.0.1 MOZIA_REVERB_PORT=18481

# Logs become artifacts, so they are redacted first: Mozia keys, bearer and session tokens,
# passwords and secrets are masked. The keys and passwords of this job are throwaway anyway.
redact() {
  sed -E \
    -e 's/mz_(client|javascript|rest|master|webhook|file|dotnet|session|admin|read|write)_[A-Za-z0-9_]+/mz_\1_[REDACTED]/g' \
    -e 's/(X-Mozia-(Session-Token|App-Key|Api-Key):[[:space:]]*)[^[:space:]"]+/\1[REDACTED]/gI' \
    -e 's/(Bearer )[^ "'"'"',}]+/\1[REDACTED]/g' \
    -e 's/("?(session_token|password|password_confirmation|token|secret|raw_key|app_secret)"?[[:space:]]*[:=][[:space:]]*"?)[^",} ]+/\1[REDACTED]/gI' \
    "$1" > "$2"
}

stop() {
  for p in serve reverb worker; do kill "$(cat "$RUN_DIR/$p.pid" 2>/dev/null)" 2>/dev/null || true; done
  for f in "$RUN_DIR"/*.log "$CORE_DIR/storage/logs/laravel.log"; do
    [ -f "$f" ] && redact "$f" "test-results/core-logs/$(basename "$f")"
  done
  return 0
}
trap stop EXIT

(
  cd "$CORE_DIR"
  PHP_CLI_SERVER_WORKERS=4 nohup php artisan serve --host=127.0.0.1 --port=18480 --no-reload >> "$RUN_DIR/serve.log" 2>&1 &
  echo $! > "$RUN_DIR/serve.pid"
  nohup php artisan reverb:start --host=127.0.0.1 --port=18481 >> "$RUN_DIR/reverb.log" 2>&1 &
  echo $! > "$RUN_DIR/reverb.pid"
  nohup php artisan queue:work database --queue=realtime,default --sleep=1 --tries=1 >> "$RUN_DIR/worker.log" 2>&1 &
  echo $! > "$RUN_DIR/worker.pid"
)
for _ in $(seq 1 60); do
  curl -fs -o /dev/null "$MOZIA_SERVER_URL/up" && php -r 'exit(@fsockopen("127.0.0.1",18481)?0:1);' && break
  sleep 1
done
curl -fs -o /dev/null "$MOZIA_SERVER_URL/up" || { echo "Core did not come up"; exit 1; }

# One-off administrator. The password lives only in this process.
MOZIA_ADMIN_EMAIL=ci-admin@example.test
MOZIA_ADMIN_PASSWORD="Ci-$(openssl rand -hex 16)-Mz!"
export MOZIA_ADMIN_EMAIL MOZIA_ADMIN_PASSWORD
printf '%s\n' "$MOZIA_ADMIN_PASSWORD" | (cd "$CORE_DIR" && php artisan mozia:bootstrap-admin \
  --name="CI Admin" --email="$MOZIA_ADMIN_EMAIL" --password-stdin)

(cd backend && npm ci --no-audit --no-fund && npm run -s provision)
# The chat security fixture (its own apps) only when that suite is selected; it needs the
# administrator, so it runs before the password is dropped.
if [ "${RUN_CHAT:-false}" = true ]; then
  (cd backend && npm run -s provision:chat)
fi
# Mozia Chat (DEPRECATED relay template, its own app) when the relay suites are selected.
if [ "${RUN_CHAT_RELAY:-false}" = true ]; then
  (cd backend && npm run -s provision:chat-relay)
fi
unset MOZIA_ADMIN_PASSWORD

"$@"
