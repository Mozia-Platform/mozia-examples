#!/usr/bin/env bash
# Read-only clone of Mozia-Platform/mozia-core at $CORE_SHA, with the deploy key from the
# restricted CircleCI context `mozia-core-read`. The key exists only for this step.
set -euo pipefail
: "${CORE_SHA:?}"
CORE_DIR=${CORE_DIR:-$HOME/mozia-core}
if [ -z "${MOZIA_CORE_DEPLOY_KEY_B64:-}" ]; then
  echo "MOZIA_CORE_DEPLOY_KEY_B64 is missing: run this job with the context mozia-core-read. Nothing was run."
  exit 1
fi
install -d -m 700 ~/.ssh
trap 'rm -f ~/.ssh/mozia_core_ro' EXIT
printf '%s' "$MOZIA_CORE_DEPLOY_KEY_B64" | base64 -d > ~/.ssh/mozia_core_ro
chmod 600 ~/.ssh/mozia_core_ro
echo 'github.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOMqqnkVzrm0SdG6UOoqKLsabgH5C9okWi0dh2l9GKJl' >> ~/.ssh/known_hosts
GIT_SSH_COMMAND='ssh -i ~/.ssh/mozia_core_ro -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes' \
  git clone --quiet --no-tags git@github.com:Mozia-Platform/mozia-core.git "$CORE_DIR"
git -C "$CORE_DIR" checkout --quiet "$CORE_SHA"
echo "mozia-core at $(git -C "$CORE_DIR" rev-parse HEAD)"
