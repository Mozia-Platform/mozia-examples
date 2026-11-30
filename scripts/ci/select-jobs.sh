#!/usr/bin/env bash
# Prints the continuation parameters (JSON) for .circleci/continue.yml from the paths a push
# changed. Usage: select-jobs.sh <full_matrix> <run_macos> [<run_integration> <db_engine> <core_sha>]
#
# The last three are the setup config's trigger parameters integration, integration_db_engine
# and integration_core_sha. integration=true also selects the backend, web and realtime suites,
# so core-integration runs whatever the push changed; the engine and a non-empty Core sha go on
# to continue.yml as db_engine and core_sha (never under the trigger names: see config.yml).
#
# Changed paths are computed against origin/main (the merge base) on branches, and against the
# previous commit on main. Docs-only changes select nothing.
set -euo pipefail
full_matrix=${1:-false}
run_macos=${2:-false}
run_integration=${3:-false}
db_engine=${4:-pgsql}
core_sha=${5:-}
case "$db_engine" in pgsql|mysql84|mariadb1011|mariadb114) ;; *) echo "unknown db_engine $db_engine" >&2; exit 2 ;; esac
case "$core_sha" in ''|[0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f][0-9a-f]*) ;; *) echo "core_sha must be a commit sha" >&2; exit 2 ;; esac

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

flag() { # flag <name> <regex> [forced by run_integration]
  if [ "$all" = "true" ] || touched "$2" || { [ "${3:-}" = integration ] && [ "$run_integration" = "true" ]; }; then
    echo "\"$1\": true"
  else
    echo "\"$1\": false"
  fi
}

{
  echo "{"
  flag web_tasks         '^(examples/javascript-web/|backend/|scripts/ci/)' integration
  echo ","
  flag android_tasks     '^examples/android-compose/'
  echo ","
  flag backend           '^(backend/|scripts/ci/)' integration
  echo ","
  flag realtime          '^(backend/realtime/|scripts/ci/)' integration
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
  echo ","
  echo "\"db_engine\": \"$db_engine\""
  if [ -n "$core_sha" ]; then echo ","; echo "\"core_sha\": \"$core_sha\""; fi
  echo "}"
} | jq -c .
