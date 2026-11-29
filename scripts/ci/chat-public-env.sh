#!/usr/bin/env bash
# Writes backend/.generated/chat-public.env with PLACEHOLDER public values for a chat app build
# in CI. The APK proves that the app builds ("build-check"); it can't reach a backend. A device
# build for the owner is made by hand from a real provisioning (examples/react-native-chat).
set -euo pipefail
mkdir -p backend/.generated
printf '%s\n' MOZIA_PUBLIC_SERVER_URL=http://127.0.0.1:8080 MOZIA_PUBLIC_APP_ID=1 \
  MOZIA_PUBLIC_CLIENT_KEY=mz_client_ci_build_placeholder MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID=1 \
  MOZIA_PUBLIC_MESSAGES_COLLECTION_ID=2 MOZIA_PUBLIC_CHAT_RELAY_URL=http://127.0.0.1:8790 \
  > backend/.generated/chat-public.env
echo "build-check" > /tmp/apk-mode
echo "Placeholder chat configuration (the APK proves the build only)"
