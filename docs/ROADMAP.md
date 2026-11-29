# Roadmap: structure, dependencies and release gates

**Goal:** five reference apps on the official SDKs, each against a real Mozia Core:
- **Tasks:** done for Web and Android;
- **Blog**, **Chat**, **E-commerce** and **Social**.

**Clients:**
- React (`@mozia/js`);
- React Native (`@mozia/react-native`);
- Flutter, SwiftUI and Jetpack Compose;
- Electron, first for Chat.

What Core and the SDKs actually support is in [TEMPLATES.md](TEMPLATES.md) and
[REALTIME.md](REALTIME.md). No app may claim more.

## Repository structure

**Today** (kept as is; draft PR #1 adds `examples/android-compose`):

```
backend/            shared provisioning for Tasks (+ realtime/ smoke)
examples/<platform>/  Tasks per platform
docs/  scripts/  .circleci/
```

**Target**, adopted template by template so nothing moves twice:

```
backend/
  setup/              provision.mjs (generic), verify.mjs
  templates/<name>/   schema + permissions + fixtures per template (tasks, chat, blog, ecommerce, social)
  realtime/           realtime acceptance (CI)
apps/<template>/<platform>/   e.g. apps/chat/electron, apps/chat/react-native, apps/tasks/web
shared/
  contracts/          the journey contract per template (what every platform must do)
  testing/            shared test helpers (JUnit output, env loading)
docs/  scripts/ci/  .circleci/
```

**Migration** (one PR, after PR #1 merges):
1. `git mv examples/javascript-web apps/tasks/web` and `examples/android-compose` → `apps/tasks/android`.
2. Move `backend/fixtures/tasks.*` → `backend/templates/tasks/`.
3. Update the relative paths: the Vite env copy in `provision.mjs`, and the Gradle
   `mozia.publicEnv` default.
4. Update `select-jobs.sh` and `continue.yml` path patterns. One CI run then proves it.

**Provisioning becomes generic** (`provision.mjs --template chat`) and keeps one app per
template on a single Core: one instance, apps isolated by Core's app boundary, with no
duplicate backends.

## Dependency and toolchain decisions

| Area | Decision | Why |
|---|---|---|
| Web (React) | Vite + React; `@mozia/js` 0.3.0 | Tasks stays framework-free as the minimal reference; new templates use React, as requested |
| Electron | Electron 45 (needs Node ≥22.12), electron-builder 26; `@mozia/js` in the **main** process only | tokens never reach the renderer ([CHAT_PLAN.md](CHAT_PLAN.md)) |
| React Native | **bare React Native 0.77.3** (owner decision); `@mozia/react-native` 0.2.0, which needs `@react-native-community/netinfo` ≥9 | the only React Native version the SDK was tested on |
| React Native secure storage | **`react-native-keychain` 10.0.0** | 11.0.0 requires React Native ≥0.82 and React ≥19.1.1, so it's incompatible with 0.77.3. 10.0.0 (March 2025) predates that constraint; to be proven by the CI Android build. |
| Flutter | Flutter 3.44.0; `mozia_flutter` 1.0.0; `flutter_secure_storage` (compatibility to be verified in CI) | |
| iOS | SwiftUI, Mozia Swift package `from: "1.0.0"`, Keychain | needs read access to `mozia-ios` until launch |
| Android | the Compose toolchain of `examples/android-compose` (AGP 8.2, Kotlin 1.9.20); Keystore-backed session | proven in PR #1 |

## Release gates (before any example is called "working")

1. **Real backend:**
   - it passes its template contract against a real Core v1.1.2, the release CI pins (or the
     approved patch);
   - no mocks in the acceptance path.
2. **CI:** the platform's build job is green on CircleCI. Core-backed suites are green after
   approval.
3. **Manual device acceptance** for native and desktop apps, done by the owner, recorded with
   date, device and OS.
4. **No unverified claims:** each README lists what was verified and what wasn't (devices,
   OS versions, Beta features).
5. **Security:** public client key only; secure token storage; no secrets in git
   (`scripts/check-secrets.sh`); debug-only cleartext.
6. **Core defects tracked:**
   - mozia-core#26 (required fields): fixed in Core v1.1.1 (a missing, `null`, empty or
     whitespace required value on create answers `422`); the apps still validate the title in
     the client, so the message is shown before a request is sent;
   - mozia-core#27 (DevTools Event Inspector).
7. **The public website and docs** change only after 1–6, with separate approval.
