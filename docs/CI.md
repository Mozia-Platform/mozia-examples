# CI policy and build matrix

**Status:** connected and running. The first Core integration passed **20/20**
(pipeline #2, `e90930e`): backend contract 3/3, web acceptance 9/9, realtime 8/8.

**Owner rule:** all automated builds and tests run on **CircleCI only**:
- never on a developer Mac;
- no emulators or simulators anywhere;
- native GUI acceptance stays manual on real devices.

## How a pipeline runs

1. **`.circleci/config.yml`** (a dynamic-config setup workflow) runs one small job,
   `select`.
   - `scripts/ci/select-jobs.sh` compares the push with `origin/main`, or with the previous
     commit on `main`, and turns the changed paths into flags.
   - The flags go to `.circleci/continue.yml` through CircleCI's continuation API, with the
     job's own short-lived `CIRCLE_CONTINUATION_KEY`.
   - If nothing relevant changed (for example a docs-only push), the pipeline **stops here**.
2. **`.circleci/continue.yml`** runs one workflow per flagged area:

| Area (paths) | Workflow and jobs | Runs |
|---|---|---|
| `.circleci/` | `ci-config` → `ci-config-check` (script syntax) | **automatically** (small) |
| `examples/javascript-web/`, `backend/`, `scripts/ci/` | `web-tasks` → `web-tasks-build` (npm ci, Vite build) | **automatically** (medium, short) |
| `examples/android-compose/` | `android-tasks` → `approve-android-tasks-build` → `android-tasks-build` | after **approval** |
| `examples/electron-chat/` | `electron` → approval → `electron-linux-build` | after **approval** |
| `examples/react-native/` | `rn-android` → approval → `rn-android-build` | after **approval** |
| `examples/react-native-chat/` | `rn-chat-android` → approval → `rn-chat-android-build` (the same job, `example: react-native-chat`) | after **approval** |
| `examples/flutter/` | `flutter-android` → approval → `flutter-android-build` | after **approval** |
| `backend/`, `examples/javascript-web/`, `backend/realtime/`, `backend/chat/`, `backend/chat-relay/`, `backend/templates/chat/` | `integration` → `approve-core-integration` → `core-integration` | after **approval** |
| API trigger `full_matrix=true` | `full-matrix` → approval → web build → Core integration → Android build (serialized) | after **approval** |
| API trigger `run_macos=true` | `macos` → `approve-macos` → `macos-builds` | after **approval**; never selected by a push |

**Approval semantics:**
- A pending approval costs nothing.
- When a newer push arrives, auto-cancel drops the older pending workflows on branches
  other than `main`.
- **Approving runs the code of that commit, so review the diff first.**

**`core-integration`** starts **one** real Mozia Core per pipeline:
- Core **v1.7.0** (`d50aa53`, the `core_sha` pipeline parameter in `.circleci/continue.yml`),
  checked out read-only;
- **PostgreSQL 16** (service container), Core, **Reverb** and a **database queue worker**,
  all in one step, because CircleCI ends background processes when a step ends;
- a one-off administrator with a random password that exists only inside that step;
- provisioning through the official tools.

It then runs only the selected suites:
- `backend/setup/verify.mjs`;
- the JavaScript example's Playwright acceptance (headless Chromium);
- `backend/realtime/smoke.mjs` ([REALTIME.md](REALTIME.md));
- `backend/chat/security.mjs`, the **chat security qualification**, when `backend/chat/`,
  `backend/package*.json` or `scripts/ci/` changed. It provisions its own apps
  (`npm run -s provision:chat`, a security test fixture), runs last, and writes
  `test-results/chat/` (`junit.xml`, `security-findings.json`, `security-findings.md`).
  - On Core >= 1.7.0 it provisions the **secure** template (`chat-secure-1.7.0.fixture.json`,
    `access_policy` on `messages`), so every case asserts the secure behaviour. Executed against
    published Core v1.7.0 the result is **PASS 35 / 0 / 0 / 0** — **a green result means the secure
    behaviour holds.** (With no policy set, the suite instead measures the v1.1.x baseline and the
    findings appear as XFAIL; that is the historical mode.)
  - The job fails on any FAIL (unexpected result or harness error) or XPASS (a documented
    vulnerability stopped reproducing on the baseline, so its marker needs review).
  - The secure-chat **release gate** (a separate product sign-off) remains an owner decision.
  - **Pacing:** the suite keeps itself under Core's 120 requests per minute per app,
    because the budget is shared by all users (finding F5). It adds about 3–5 minutes to the
    job. Estimate: **about 30–50 credits** on top of the Tasks suites (not measured yet).

- **The chat relay suites** (`backend/chat-relay/`) are **DEPRECATED.** The trusted relay is
  superseded by Core 1.7.0's `access_policy`; the example chat apps no longer use it (see
  [backend/chat-relay/README.md](../backend/chat-relay/README.md)). The suites are retained as the
  historical record and still run when `backend/chat-relay/`, `backend/templates/chat/`,
  `backend/package*.json` or `scripts/ci/` change:
  1. the relay's unit tests;
  2. provisioning of the deprecated relay app (`provision:chat-relay`);
  3. the relay started next to Core;
  4. `contract.mjs` and `security.mjs`, written to `test-results/chat-relay-*/`.
  
  They leave `backend/chat/security.mjs` untouched, and the Secure Chat gate stays CLOSED.
  Estimate: about 5–10 credits on top of the other suites (not measured).

**Redis** isn't started: Core 1.1 with `REVERB_SCALING_ENABLED=false` and a database queue
doesn't need it.

## Artifacts (clearly debug; never releases)

| Job | Artifact path (CircleCI "Artifacts" tab) | Built from | Notes |
|---|---|---|---|
| `android-tasks-build` | `debug-apk/mozia-tasks-android-DEBUG-<mode>-<sha>.apk` | `examples/android-compose/app/build/outputs/apk/debug/app-debug.apk` (path confirmed by a build of this project) | `<mode>` is `device` or `build-check` (below) |
| `android-tasks-build` | `android-tasks-reports/` | `app/build/reports` (lint, unit tests) | |
| `rn-android-build` | `debug-apk/mozia-react-native-DEBUG-<sha>.apk` | `android/app/build/outputs/apk/debug/app-debug.apk` | React Native 0.77 default path; confirm when the example exists |
| `flutter-android-build` | `debug-apk/mozia-flutter-DEBUG-<sha>.apk` | `build/app/outputs/flutter-apk/app-debug.apk` | Flutter default; confirm when the example exists |
| `electron-linux-build` | `electron-chat-linux/` | `examples/electron-chat/dist` | unsigned Linux package |
| `core-integration` | `core-integration/` | JUnit results and **redacted** Core, Reverb, worker and Laravel logs | keys, tokens and passwords masked |

**What a debug APK is:**
- It's signed with the **debug key that Gradle generates inside that job**. A new job means a
  new key, so installing a newer artifact over an older one fails: uninstall first.
- It's **not** production-signed, and no keystore or signing credential is used or stored.

**Two kinds of Tasks APK:**

| Kind | When | What it's for |
|---|---|---|
| **`build-check`** (default) | no device settings | placeholder configuration; it proves the app builds, **but it can't reach a backend** |
| **`device`** | the owner has set four **public** values as project environment variables | an APK configured for a development backend the phone can reach ([CHAT_PLAN.md](CHAT_PLAN.md), physical devices) |

The four public values:
- `MOZIA_DEVICE_SERVER_URL` (https only);
- `MOZIA_DEVICE_APP_ID`;
- `MOZIA_DEVICE_CLIENT_KEY` (a **public** `mz_client_` key; refused otherwise);
- `MOZIA_DEVICE_TASKS_COLLECTION_ID`.

**Retention:** set artifact and test-result retention to the shortest your plan allows
(owner setup, step 4).

## macOS and iOS: what the macOS job really does

- **`macos-builds`** is an **unsigned compile against the iOS Simulator SDK**
  (`CODE_SIGNING_ALLOWED=NO`):
  - it produces **no installable iPhone app (no `.ipa`)**;
  - it boots no simulator;
  - it uses no certificate or profile.
- It runs only from an API trigger with `run_macos=true`, after approval. Today it fails
  closed, because no iOS example exists yet.

**Future signed device builds** (not configured; each step needs owner approval):
1. **Decide the distribution:**
   - Ad Hoc (registered device UDIDs);
   - TestFlight (App Store Connect; simplest for a few test phones);
   - Developer ID for Electron macOS (notarized `.dmg`).
2. **Signing material:**
   - created by the owner in the Apple Developer account;
   - stored only in a **restricted CircleCI context**, for example `apple-signing`, limited
     to an owner-only security group;
   - for example a fastlane match private repository plus an App Store Connect API key;
   - never in git, project environment variables or logs.
3. **A separate approval-only job** builds and signs the IPA (or `.dmg`), uploads to
   TestFlight (or notarizes), and stores no signing files as artifacts.
4. **Cost:** macOS credits per run (about 500–800 on `m4pro.medium`), only when triggered.

## Security review (configuration as of this PR)

| Topic | Finding | Status, or what the owner must set |
|---|---|---|
| Fork pull requests | Fork builds would run untrusted code | **Set "Build forked pull requests: OFF"** and "Pass secrets to forked PRs: OFF" |
| Context `mozia-core-read` (read-only Core deploy key) | Used only by `core-integration`, which always sits behind an approval. But a collaborator's branch can edit `continue.yml` and remove that approval, and the setup job runs automatically. | **Restrict the context to an owner-only security group.** CircleCI then lets a job use it only when the person who triggers or approves it is in that group. Also restrict it to the `mozia-examples` and SDK projects. |
| Deploy-key handling | Written to `~/.ssh` with mode 600 only for the clone, deleted by a trap, with GitHub's host key pinned and nothing echoed | OK |
| Dynamic-config continuation | The continuation key is short-lived and job-scoped; it's sent in a request body and never printed | OK. **Enable "dynamic config using setup workflows".** |
| Secret masking | CircleCI masks project and context secrets in logs. The admin password and the provisioned keys exist only inside the `core-integration` step and are never printed. | OK |
| Logs as artifacts | Core, Reverb, worker and Laravel logs could contain keys or tokens | **Fixed:** redacted before storing (`scripts/ci/with-core.sh`) |
| Automatic credit use | Earlier draft: Android, Electron, React Native and Flutter builds ran automatically per path | **Fixed:** only `select`, `ci-config-check` and `web-tasks-build` are automatic |
| Auto-cancel | Redundant workflows on non-default branches | **Set "Auto-cancel redundant workflows: ON"** |
| Branch filters | No job needs one: area selection plus approvals bound cost, and no workflow is scheduled | OK |
| Generated configuration | `backend/.generated/*`, written in CI by provisioning (throwaway keys and passwords), is never stored as an artifact | OK |

## Owner setup and first run

1. **Connect the project:** CircleCI → Projects → `mozia-examples` → **Set Up Project** →
   "use the `.circleci/config.yml` in my repo", branch `ci/circleci-foundation-01`.
2. **Project Settings → Advanced:**
   - dynamic config using setup workflows **ON**;
   - build forked PRs **OFF**;
   - pass secrets to forked PRs **OFF**;
   - auto-cancel redundant workflows **ON**.
3. **Organization Settings → Contexts → `mozia-core-read`:** restrict it to an **owner-only
   security group** and to the projects that need it.
4. **Retention:** set artifact and test-result retention to the shortest your plan allows.
5. **First run:** push to the branch, or re-run the pipeline. Expect:
   - **`select`:** it prints the flags. For this branch: `web_tasks`, `backend`, `realtime`
     and `ci_config` are true.
   - **Automatic:** `ci-config-check` and `web-tasks-build`.
   - **Waiting:** `approve-core-integration`.
6. **Inspect** the logs and the **actual credit usage** in CircleCI's Insights or Plan
   usage, and compare them with the estimates below.
7. **Only after reviewing:** approve `approve-core-integration` **once**.
8. **Keep any failure as evidence.** Don't re-run until green, and don't weaken a test.
   - **Realtime failures may be genuine Core bugs**, for example the suspected missing
     creator in realtime snapshots ([REALTIME.md](REALTIME.md) §1.7). Download the JUnit
     report and the redacted logs, and file the result in mozia-core.

## Costs (credits)

**Measured** on this project, from CircleCI Insights, pipelines #1–#6 (2026-11-28):

| Job | Measured | Trigger |
|---|---|---|
| `select` (small) | **1** per push | automatic |
| `ci-config-check` (small) | **1–2** | automatic |
| `web-tasks-build` (medium) | **2** | automatic |
| `core-integration` (pinned Core + PostgreSQL 16 + Reverb + worker; measured on Core v1.1.0 runs with 3 suites, 20 tests) | **15–18** per run (about 90 s; the first run on a cold Composer cache cost 18) | approval |
| `android-tasks-build` (large; debug build, 5 unit tests, lint) | **61** on a cold Gradle cache (181 s, pipeline #6). A run that failed on the image's default JDK 21 cost 44. | approval |

A typical push that only touches the web or backend paths costs **about 4–5**, plus about
15–18 if Core integration is approved. A warm-cache Android run isn't measured yet.

**Not measured yet** (estimates, from this organisation's other projects):

| Job | Estimate | Trigger |
|---|---|---|
| Electron / React Native / Flutter Android builds | about 30 / 100–150 / 100–150 | approval |
| Full Linux matrix | about 80–100 (from the measured jobs; mostly the Android build) | API trigger plus approval |
| `macos-builds` (`m4pro.medium`) | about 500–800 (an iOS run on another project cost about 722) | API trigger plus approval |

## Pinned toolchain

| Tool | Version |
|---|---|
| Base | `cimg/base:2026.11-24.04` (Ubuntu 24.04) |
| PostgreSQL | `cimg/postgres:16.16` |
| Android | `cimg/android:2026.11.4`, switched to its JDK 17 (the image default, 21, fails AGP 8.2's JDK image transform) |
| PHP | 8.3 (Ubuntu packages) with Composer 2.11.2 (checksum-verified) |
| Node.js | 22.23.4 (checksum-verified) |
| Flutter | 3.44.0 (git tag) |
| Playwright | `@playwright/test` 1.65.1 (lockfile) |
| Xcode | 16.4.0 (macOS, approval only) |

The image tags were confirmed on Docker Hub. The base, PostgreSQL, PHP, Node.js, Playwright
and Android entries are proven by runs; Flutter and Xcode are not yet.

## Known limitations

- **No GUI tests:** no emulator, simulator or device farm, so native GUI behaviour is
  verified manually on devices.
- **Electron:** `electron-linux-build` installs dependencies, runs the security lint
  (`scripts/check-security.mjs`) and the unit tests, and builds an unsigned Linux `tar.gz` with
  no configuration. It has not run yet.
- **React Native:** `rn-android-build` runs Jest, writes the bundle configuration, takes
  `android/` from the official 0.77.3 template (`examples/react-native/prepare-android.sh`) and
  builds a debug APK with the JS bundle embedded, on JDK 17. It has not run yet; its APK path
  is React Native's default, to confirm with the first build.
- **Flutter:** `flutter-android-build` generates the Android project with `flutter create`
  (`examples/flutter/prepare-android.sh`), applies the example's Android files, then analyses,
  tests and builds a debug APK (`build-check` or `device`, like the Android Tasks APK). It has
  not run yet; its APK path is Flutter's default, to confirm with the first build.
- **No iOS app files:** the macOS job yields no installable artifact (see above).
- **iOS needs `mozia-ios` read access:** `macos-builds` compiles `examples/ios-swiftui`
  (hand-written Xcode project, Mozia 1.0.0 from the private `mozia-ios`). It first checks that
  tag `1.0.0` is readable and fails closed otherwise. Granting that access is an owner action.
  It has not run yet.

## Qualifying PR #1 (Android) under this CI

**Done (2026-11-28):** pipeline #6 at `fd39875` ran Gradle on JDK 17; debug build, unit tests
5/5 and lint (0 errors) passed; artifact
`debug-apk/mozia-tasks-android-DEBUG-build-check-fd39875.apk`. PR #1 merged as `235a2e0`.
The steps that were followed:

PR #1 (`feat/android-compose-01`) and this PR are disjoint except for `README.md`, where they
edit different sections. When the owner approves:
1. **Merge this PR (#3) into `main`** with a merge commit.
   - The merge push runs `select`, then `ci-config-check` and `web-tasks-build`.
   - The Core integration waits for approval.
2. **Update PR #1:** merge `main` into `feat/android-compose-01` (a merge commit, not a
   rebase, so no history rewrite) and push.
   - Resolve the README if Git asks: keep both changes.
   - `select` flags `android_tasks`.
3. **Approve `approve-android-tasks-build`.**
   - **Expected:** debug build, unit tests (5) and lint (0 errors) green.
   - **Artifacts:** `debug-apk/mozia-tasks-android-DEBUG-build-check-<sha>.apk`, or a
     `device` APK if the device variables are set.
4. **Merge PR #1** after review. Its emulator acceptance (8/8 on API 36, Release 38B) stays
   the recorded GUI evidence; CI adds the build, unit and lint proof, not emulator runs.
