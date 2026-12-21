# Mozia examples

**Mozia Tasks**, one small app built with every official Mozia SDK, each one running against a
real, local [Mozia Core](https://github.com/Mozia-Platform/mozia-core) v1.7.1. There is no
mocked backend and there are no hard-coded keys. The app key comes from your own local
provisioning, and every user signs in for real.

Every example implements the same journey (see [the contract](docs/CONTRACT.md)):
- sign up and log in as an app user;
- list, create, update and delete your tasks;
- clear loading and error states;
- logging out revokes the session.

Mozia Core keeps each user's tasks private to them.

## Status

Each example is pinned to the current published SDK set (unchanged since Core 1.7.0). **Build-qualified**
means the project compiles and its unit/widget tests pass in CI against the published SDK;
**runtime acceptance** (the contract run against a live Core, on a device or emulator) is
tracked separately below.

| Example | SDK | Status |
|---|---|---|
| [`examples/javascript-web`](examples/javascript-web) | [`@mozia/js`](https://www.npmjs.com/package/@mozia/js) 0.9.0 | **Build-qualified in CI** (`npm ci` and production build). Browser acceptance last run against Core v1.7.0 (runtime 11/11) |
| [`examples/react-native`](examples/react-native) | [`@mozia/react-native`](https://www.npmjs.com/package/@mozia/react-native) 0.4.0 | **Build-qualified in CI** (Jest and a release Android debug APK). iOS build and device acceptance not run |
| [`examples/flutter`](examples/flutter) | [`mozia_flutter`](https://pub.dev/packages/mozia_flutter) 1.2.1 | **Build-qualified in CI** (`flutter analyze`, widget tests and a debug APK) |
| [`examples/ios-swiftui`](examples/ios-swiftui) | `Mozia` Swift package 1.2.0 | **Implemented.** macOS CI build and device acceptance not yet run; the SwiftPM `1.2.0` tag resolves |
| [`examples/android-compose`](examples/android-compose) | [`io.github.mozia-platform:mozia-android:1.2.0`](https://central.sonatype.com/artifact/io.github.mozia-platform/mozia-android) | **Build-qualified in CI** (`assembleDebug`, unit tests and lint) against the published Maven Central SDK. Device/emulator acceptance not re-run since an earlier Core release |

SDK differences that matter to the examples are in
[docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

## Mozia Secure Chat (Core 1.7.0 `access_policy`, no relay)

Two chat apps that talk to Mozia Core **directly**. Core's generic parent-derived `access_policy`
(ADR 0001) enforces chat membership, assigns each message's author, and derives its read access
from the conversation — so the old trusted relay is no longer needed. The model is qualified by
the 35-case suite ([`backend/chat/security.mjs`](backend/chat/README.md), PASS 35/0/0/0 against
published Core v1.7.0). The provisioning keeps **no server key**. These are still examples on a
local, disposable Core; don't put anything genuinely private in a demo.

> The obsolete trusted relay ([`backend/chat-relay`](backend/chat-relay/README.md)) is kept as the
> historical record of that architecture and the review that led to ADR 0001. It is **deprecated**
> and no longer used by the apps.

| App | SDK | Status |
|---|---|---|
| [`examples/electron-chat`](examples/electron-chat) | `@mozia/js` 0.9.0 (main process) | Secure on Core 1.7.0; unit + lint + renderer build + live contract qualified; packaging/GUI = manual |
| [`examples/react-native-chat`](examples/react-native-chat) | `@mozia/react-native` 0.4.0 | Secure on Core 1.7.0; typecheck + unit + live contract qualified; APK/device run = manual |

## Layout

```
backend/        shared local backend: provisioning (official mozia CLI + @mozia/js) and fixtures
  setup/        provision.mjs
  fixtures/     tasks schema, sample tasks
examples/       one directory per SDK
scripts/        repository checks
docs/           the example contract and SDK compatibility notes
```

## Quick start (JavaScript)

1. **Start Mozia Core v1.7.1 locally.** Follow [backend/README.md](backend/README.md):
   PostgreSQL 16, then one administrator account.
2. **Provision the Tasks backend:**
   ```bash
   cd backend
   cp .env.example .env        # point MOZIA_SERVER_URL at your local Core
   npm ci
   npm run provision           # prompts for the administrator password
   ```
3. **Run the web app:**
   ```bash
   cd ../examples/javascript-web
   npm ci
   npm run dev                 # http://127.0.0.1:5173
   ```
   Sign in with a demo user from `backend/.generated/demo-users.env`, or sign up a new one.

## Documentation

| Document | Contents |
|---|---|
| [docs/CONTRACT.md](docs/CONTRACT.md) | the Tasks journey every example implements |
| [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md) | SDK differences that matter to the examples |
| [docs/CI.md](docs/CI.md) | CircleCI-only build policy, matrix, costs, owner setup |
| [docs/TEMPLATES.md](docs/TEMPLATES.md) | what Core's templates and features really provide, per domain |
| [docs/REALTIME.md](docs/REALTIME.md) | realtime (Beta): how it works, per-SDK support, CI smoke |
| [docs/CHAT_PLAN.md](docs/CHAT_PLAN.md) | the Electron and React Native chat plan, and physical-device testing |
| [docs/DEVTOOLS.md](docs/DEVTOOLS.md) | Core DevTools pages: requirements and known defects |
| [docs/ROADMAP.md](docs/ROADMAP.md) | structure, dependency decisions, release gates |

## Security

- **Apps get the PUBLIC client key only.** It identifies the app and grants nothing on its
  own. Provisioning also creates a server key; it stays in `backend/.generated/server.env`
  (mode 0600) and is never given to an app.
- **Generated configuration is git-ignored.** Run `scripts/check-secrets.sh` before committing.
- **Local Core only.** The provisioning script refuses any server that isn't local.

## License

[Apache License 2.0](LICENSE). See [NOTICE](NOTICE).
