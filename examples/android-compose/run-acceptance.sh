#!/usr/bin/env bash
# Runs the real-backend acceptance tests on a connected emulator or device.
#
#   ./run-acceptance.sh
#
# Needs: a local Mozia Core provisioned by backend/setup/provision.mjs, and one emulator running
# (adb devices). The demo users' credentials are read from backend/.generated/demo-users.env and
# handed to the tests through the environment, never written into the project.
set -euo pipefail
cd "$(dirname "$0")"
demo=../../backend/.generated/demo-users.env
[ -f "$demo" ] || { echo "run the backend provisioning first (see ../../backend/README.md)" >&2; exit 1; }
set -a
# shellcheck disable=SC1090
. "$demo"
set +a
export ANDROID_HOME="${ANDROID_HOME:-$HOME/Library/Android/sdk}"
./gradlew connectedDebugAndroidTest "$@"
