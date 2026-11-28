#!/usr/bin/env bash
# Runs the suites selected by RUN_BACKEND / RUN_WEB / RUN_REALTIME against the Core that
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
exit "$failed"
