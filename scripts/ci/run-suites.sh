#!/usr/bin/env bash
# Runs the suites selected by RUN_BACKEND / RUN_WEB / RUN_REALTIME / RUN_CHAT against the Core that
# with-core.sh started and provisioned. Every suite runs; the step fails if any failed.
set -uo pipefail
failed=0
run() { echo "== $1"; shift; if ! "$@"; then echo "FAILED"; failed=1; fi; }

if [ "${RUN_BACKEND:-false}" = true ]; then
  run "backend contract (schema, permissions, owner scoping)" node backend/setup/verify.mjs
fi
if [ "${RUN_WEB:-false}" = true ]; then
  run "web example dependencies" bash -c 'cd examples/javascript-web && npm ci --no-audit --no-fund && npx playwright install --with-deps chromium'
  run "web example acceptance (Playwright, real Core)" bash -c \
    'cd examples/javascript-web && PLAYWRIGHT_JUNIT_OUTPUT_NAME=../../test-results/web/junit.xml npx playwright test --reporter=list,junit'
fi
if [ "${RUN_REALTIME:-false}" = true ]; then
  run "realtime smoke (Reverb, @mozia/js)" node backend/realtime/smoke.mjs
fi
if [ "${RUN_CHAT_RELAY:-false}" = true ]; then
  mkdir -p test-results/chat-relay-unit
  run "chat relay unit tests (node:test, no Core)" bash -c 'cd backend && node --test --test-reporter=junit --test-reporter-destination=../test-results/chat-relay-unit/junit.xml --test-reporter=spec --test-reporter-destination=stdout "chat-relay/test/*.test.mjs"'
  # The relay runs next to Core for the two suites, and is stopped afterwards. Its log goes to
  # /tmp/core-run, which with-core.sh redacts into the artifacts like Core's own logs (the relay
  # never prints tokens or keys; the redaction is a second line of defence).
  node backend/chat-relay/server.mjs > /tmp/core-run/chat-relay.log 2>&1 &
  relay_pid=$!
  for _ in $(seq 1 30); do curl -fs -o /dev/null http://127.0.0.1:8790/v1/health && break; sleep 1; done
  run "chat relay contract (journey; NOT a security qualification)" node backend/chat-relay/contract.mjs
  run "chat relay SECURITY suite (new; the Secure Chat gate stays CLOSED)" node backend/chat-relay/security.mjs
  kill "$relay_pid" 2>/dev/null || true
fi
# Last: it paces itself under the per-app request limit and exhausts two rate-test apps.
# A green result means the baseline reproduced as documented, NOT that chat is secure.
if [ "${RUN_CHAT:-false}" = true ]; then
  run "chat SECURITY QUALIFICATION (baseline with known vulnerabilities; NOT a release gate)" node backend/chat/security.mjs
fi
exit "$failed"
