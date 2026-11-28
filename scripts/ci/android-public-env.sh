#!/usr/bin/env bash
# Writes backend/.generated/public.env for an Android build in CI, using PUBLIC values only.
#
# If the project environment variables MOZIA_DEVICE_SERVER_URL (https://…, reachable from the
# phone), MOZIA_DEVICE_APP_ID, MOZIA_DEVICE_CLIENT_KEY (a PUBLIC mz_client_… key) and
# MOZIA_DEVICE_TASKS_COLLECTION_ID are all set, the APK is configured for that development
# backend ("device"). Otherwise it gets placeholders and can only prove that the app builds
# ("build-check"). Prints the mode, never the key.
set -euo pipefail
mkdir -p backend/.generated
if [ -n "${MOZIA_DEVICE_SERVER_URL:-}" ] && [ -n "${MOZIA_DEVICE_APP_ID:-}" ] \
  && [ -n "${MOZIA_DEVICE_CLIENT_KEY:-}" ] && [ -n "${MOZIA_DEVICE_TASKS_COLLECTION_ID:-}" ]; then
  case "$MOZIA_DEVICE_CLIENT_KEY" in mz_client_*) ;; *) echo "MOZIA_DEVICE_CLIENT_KEY must be a public mz_client_ key"; exit 1 ;; esac
  case "$MOZIA_DEVICE_SERVER_URL" in https://*) ;; *) echo "MOZIA_DEVICE_SERVER_URL must be https://"; exit 1 ;; esac
  printf '%s\n' \
    "MOZIA_PUBLIC_SERVER_URL=$MOZIA_DEVICE_SERVER_URL" \
    "MOZIA_ANDROID_SERVER_URL=$MOZIA_DEVICE_SERVER_URL" \
    "MOZIA_PUBLIC_APP_ID=$MOZIA_DEVICE_APP_ID" \
    "MOZIA_PUBLIC_CLIENT_KEY=$MOZIA_DEVICE_CLIENT_KEY" \
    "MOZIA_PUBLIC_TASKS_COLLECTION_ID=$MOZIA_DEVICE_TASKS_COLLECTION_ID" > backend/.generated/public.env
  echo "device" > /tmp/apk-mode
  echo "APK configured for the development backend at $MOZIA_DEVICE_SERVER_URL"
else
  printf '%s\n' MOZIA_PUBLIC_SERVER_URL=http://127.0.0.1:8080 MOZIA_PUBLIC_APP_ID=1 \
    MOZIA_PUBLIC_CLIENT_KEY=mz_client_ci_build_placeholder MOZIA_PUBLIC_TASKS_COLLECTION_ID=1 \
    > backend/.generated/public.env
  echo "build-check" > /tmp/apk-mode
  echo "No MOZIA_DEVICE_* settings: placeholder configuration (the APK proves the build only)"
fi
