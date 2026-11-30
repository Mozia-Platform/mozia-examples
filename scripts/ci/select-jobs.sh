#!/usr/bin/env bash
# Prints the continuation parameters (JSON) for .circleci/continue.yml from the paths a push
# changed. Usage: select-jobs.sh <full_matrix> <run_macos>
#
# Changed paths are computed against origin/main (the merge base) on branches, and against the
# previous commit on main. Docs-only changes select nothing.
set -euo pipefail
full_matrix=${1:-false}
run_macos=${2:-false}

git fetch --quiet origin main || true
if [ "${CIRCLE_BRANCH:-}" = "main" ]; then
  base=$(git rev-parse HEAD~1 2>/dev/null || git rev-parse HEAD)
else
  base=$(git merge-base origin/main HEAD 2>/dev/null || git rev-parse HEAD~1)
fi
changed=$(git diff --name-only "$base" HEAD)

touched() { echo "$changed" | grep -Eq "$1"; }

if [ "$full_matrix" = "true" ]; then
  all=true
else
  all=false
fi

flag() { # flag <name> <regex>
  if [ "$all" = "true" ] || touched "$2"; then echo "\"$1\": true"; else echo "\"$1\": false"; fi
}

{
  echo "{"
  flag web_tasks         '^(examples/javascript-web/|backend/|scripts/ci/)'
  echo ","
  flag android_tasks     '^examples/android-compose/'
  echo ","
  flag backend           '^(backend/|scripts/ci/)'
  echo ","
  flag realtime          '^(backend/realtime/|scripts/ci/)'
  echo ","
  flag chat              '^(backend/chat/|backend/package(-lock)?\.json$|scripts/ci/)'
  echo ","
  flag chat_relay        '^(backend/chat-relay/|backend/templates/chat/|backend/package(-lock)?\.json$|scripts/ci/)'
  echo ","
  flag electron          '^examples/electron-chat/'
  echo ","
  flag rn_android        '^examples/react-native/'
  echo ","
  flag rn_chat_android   '^examples/react-native-chat/'
  echo ","
  flag flutter_android   '^examples/flutter/'
  echo ","
  flag ci_config         '^\.circleci/'
  echo ","
  echo "\"full_matrix\": $full_matrix"
  echo ","
  echo "\"run_macos\": $run_macos"
  echo "}"
} | jq -c .
