#!/usr/bin/env bash
# Fails if a tracked or staged file contains something that looks like a Mozia key, a private
# key, or a generated credentials file. Run it before every commit.
set -euo pipefail
cd "$(dirname "$0")/.."
status=0
files=$(git ls-files --cached --others --exclude-standard)
if echo "$files" | grep -E '(^|/)\.env(\.|$)' | grep -v '\.env\.example$'; then
  echo "check-secrets: an .env file is tracked"; status=1
fi
if echo "$files" | grep -E '^backend/\.generated/'; then
  echo "check-secrets: generated credentials are tracked"; status=1
fi
pattern='mz_(client|javascript|rest|master|webhook|file|dotnet)_[A-Za-z0-9]{12,}|BEGIN [A-Z ]*PRIVATE KEY|ghp_[A-Za-z0-9]{20,}|github_pat_'
if hits=$(echo "$files" | grep -v -E '(^|/)(package-lock\.json)$|^scripts/check-secrets\.sh$' | xargs grep -nIE "$pattern" -- 2>/dev/null); then
  echo "$hits" | sed 's/^/check-secrets: /'; status=1
fi
[ "$status" = 0 ] && echo "check-secrets: OK ($(echo "$files" | wc -l | tr -d ' ') files)"
exit "$status"
