# CI policy and build matrix

**Status:** configuration prepared; **no CircleCI run has happened yet.** The project isn't
connected to CircleCI (see "Owner setup").

**Owner rule:** all automated builds and tests run on **CircleCI only**:
- never on a developer Mac;
- no emulators or simulators in CI either;
- native GUI acceptance stays manual on real devices.

## How a pipeline runs

1. **`.circleci/config.yml`** (a dynamic-config setup workflow) runs one small job,
   `select`.
   - `scripts/ci/select-jobs.sh` compares the push with `origin/main`, or with the previous
     commit on `main`, and turns the changed paths into flags.
   - If no example, backend or CI path changed (a docs-only push), the pipeline **stops here**.
2. **`.circleci/continue.yml`** runs one workflow per flagged area:

| Area (paths) | Workflow | Jobs | Automatic? |
|---|---|---|---|
| `.circleci/` | `ci-config` | `ci-config-check` (script syntax) | yes |
| `examples/javascript-web/`, `backend/`, `scripts/ci/` | `web-tasks` | `web-tasks-build` (npm ci, Vite build) | yes |
| `examples/android-compose/` | `android-tasks` | `android-tasks-build` (assembleDebug, JVM unit tests, lint; **no emulator**) | yes |
| `examples/electron-chat/` | `electron` | `electron-linux-build` (lint, test, Linux package) | yes, once the example exists |
| `examples/react-native/` | `rn-android` | `rn-android-build` (tests, debug APK; **no emulator**) | yes, once the example exists |
| `examples/flutter/` | `flutter-android` | `flutter-android-build` (analyze, test, debug APK; **no emulator**) | yes, once the example exists |
| `backend/`, `examples/javascript-web/`, `backend/realtime/` | `integration` | `approve-core-integration` → `core-integration` | **manual approval** |
| API trigger with `full_matrix=true` | `full-matrix` | approval → web build → Android build → Core integration (serialized) | **manual approval** |
| API trigger with `run_macos=true` | `macos` | approval → `macos-builds` | **manual approval**; never selected by a push |

**`core-integration`** starts **one** real Mozia Core per pipeline:
- Core **v1.1.0** (`d0b4a8c`), checked out read-only with the `mozia-core-read` context's
  deploy key;
- **PostgreSQL 16** (service container), Core, **Reverb** and a **database queue worker**,
  all in one step, because CircleCI ends background processes when a step ends;
- a one-off administrator with a random password that exists only in the step;
- provisioning through the official tools (`backend/setup/provision.mjs`).

It then runs only the selected suites:
- `backend/setup/verify.mjs`: schema, permissions, public-key denial, owner scoping;
- the JavaScript example's Playwright acceptance (headless Chromium);
- `backend/realtime/smoke.mjs`: realtime Beta (see [REALTIME.md](REALTIME.md)).

JUnit results go to the Tests tab; Core, Reverb and worker logs are stored as artifacts. No
key or password is printed or stored.

**Redis** isn't started: Core 1.1 with `REVERB_SCALING_ENABLED=false` and a database queue
doesn't need it. Add `cimg/redis:7.4.12` only when Reverb horizontal scaling is tested.

## Pinned toolchain

| Tool | Version | How |
|---|---|---|
| Base image | `cimg/base:2026.11-24.04` (Ubuntu 24.04) | Docker Hub tag |
| PostgreSQL | `cimg/postgres:16.16` | service container |
| Android | `cimg/android:2026.11.4` | JDK 17, Android SDK |
| PHP | 8.3 (Ubuntu packages) and Composer 2.11.2 | Composer checksum-verified |
| Node.js | 22.23.4 | tarball checksum-verified |
| Flutter | 3.44.0 | git tag |
| Playwright | `@playwright/test` 1.65.1 (lockfile) | browsers installed in the job |
| Xcode (macOS only) | 16.4.0 on `m4pro.medium` | approval-gated |

**Caches:** npm (keyed by `package-lock.json`), Composer vendor (keyed by the Core commit),
and Gradle (keyed by wrapper and build files).

## Cost estimates (credits; to be replaced by measured values after the first runs)

Based on credits measured on this organisation's other projects:
- a medium Docker job is about 10 credits per minute;
- the Android SDK `checks` workflow cost 113–119 credits per run;
- an iOS `m4pro.medium` run cost about 722.

| Job | Estimate |
|---|---|
| `select` (small, every push) | about 1–3 |
| `web-tasks-build` | about 10–20 |
| `android-tasks-build` (large) | about 80–150 (lower with a warm Gradle cache) |
| `core-integration` (all three suites) | about 80–120 |
| Electron, React Native and Flutter Android builds | about 30 / 100–150 / 100–150 |
| **Full Linux matrix (today's examples)** | **about 200–300** |
| `macos-builds` (`m4pro.medium`) | **about 500–800 per run** |

## Owner setup (required before any run)

1. **Connect the project:** CircleCI → Projects → `mozia-examples` → **Set Up Project** →
   "use the `.circleci/config.yml` in my repo", branch `ci/circleci-foundation-01` (or
   `main` after the merge).
2. **Project Settings → Advanced:**
   - **Enable dynamic config using setup workflows: ON** (required);
   - Build forked pull requests: **off**;
   - Pass secrets to builds from forked pull requests: **off**;
   - Auto-cancel redundant workflows: **on**.
3. **Context `mozia-core-read`:** if it's restricted to projects or groups, allow
   `mozia-examples`. It holds only the read-only Core deploy key.
4. **Retention:** set artifact and test-result retention to the shortest your plan allows
   (for example 7 days).
5. **macOS:** confirm the organisation's macOS entitlement before triggering `run_macos`. Its
   jobs compile unsigned only; signing needs a separate decision (below).

**First verification:** push the branch, then approve `approve-core-integration` once.
Compare the measured credits with the table above.

## Mobile, desktop and signing

| Platform | Executor | Output | Signing | Status |
|---|---|---|---|---|
| Android (Compose, React Native, Flutter) | Linux Docker `cimg/android` | debug APK (artifact) | debug keystore generated by the build; no release signing in CI | automatic per path |
| Electron Linux | Linux Docker | AppImage or directory (artifact) | none | automatic per path |
| Electron macOS | macOS | `.app` / `.dmg` | Developer ID certificate and notarization (App Store Connect API key), in a restricted context | not configured, approval only |
| iOS (SwiftUI, React Native iOS, Flutter iOS) | macOS | unsigned simulator build | for device or TestFlight: certificate and profile (for example fastlane match with a private repository), in a restricted context | not configured, approval only |

**Rules:**
- No signing material is ever committed.
- No signing secrets in project environment variables: use restricted contexts.
- **iOS builds need read access to the private `mozia-ios` repository** until it's public.
  SwiftPM resolves it from GitHub, so that's one more read-only deploy key or context.
- **No automated GUI tests anywhere:** no emulator, no simulator, no device farm. Native
  acceptance is manual on the owner's devices ([CHAT_PLAN.md](CHAT_PLAN.md)).

## Contract for a new example (so its CI job works)

| Example | Must provide |
|---|---|
| Electron | `package.json` scripts `lint`, `test` and `build:linux` (output in `dist/`) |
| React Native | `npm test`; `android/gradlew assembleDebug` |
| Flutter | `flutter analyze`, `flutter test` and `flutter build apk --debug` pass |
| Any Core-backed test | reads `backend/.generated/*.env` written by provisioning; never hard-coded keys |
