# Mozia examples

**Mozia Tasks**, one small app built with every official Mozia SDK, each one running against a
real, local [Mozia Core](https://github.com/Mozia-Platform/mozia-core) v1.1.2. There is no
mocked backend and there are no hard-coded keys. The app key comes from your own local
provisioning, and every user signs in for real.

Every example implements the same journey (see [the contract](docs/CONTRACT.md)):
- sign up and log in as an app user;
- list, create, update and delete your tasks;
- clear loading and error states;
- logging out revokes the session.

Mozia Core keeps each user's tasks private to them.

## Status

| Example | SDK | Status |
|---|---|---|
| [`examples/javascript-web`](examples/javascript-web) | [`@mozia/js`](https://www.npmjs.com/package/@mozia/js) 0.3.0 | **Working.** Browser acceptance tests against Core v1.1.2 in CI |
| [`examples/react-native`](examples/react-native) | [`@mozia/react-native`](https://www.npmjs.com/package/@mozia/react-native) 0.2.0 | **Implemented, not yet qualified:** no CI build or device acceptance yet |
| [`examples/flutter`](examples/flutter) | [`mozia_flutter`](https://pub.dev/packages/mozia_flutter) 1.0.0 | **Implemented, not yet qualified:** no CI build or device acceptance yet |
| [`examples/ios-swiftui`](examples/ios-swiftui) | `Mozia` Swift package 1.0.0 | **Implemented, not yet qualified:** no macOS CI build or device acceptance yet |
| [`examples/android-compose`](examples/android-compose) | [`io.github.mozia-platform:mozia-android:1.0.0`](https://central.sonatype.com/artifact/io.github.mozia-platform/mozia-android) | **Working.** Emulator acceptance (API 36) against Core v1.1.0; not yet re-run on v1.1.1 or v1.1.2 |

An example is marked working only after it passes the contract against a real Core. SDK
differences that matter to the examples are in [docs/COMPATIBILITY.md](docs/COMPATIBILITY.md).

## Mozia Chat (NOT YET SECURITY-QUALIFIED)

A second app, on a trusted relay in [`backend/chat-relay`](backend/chat-relay/README.md): the
relay writes, and the apps read through the official SDKs. **The Secure Chat gate is closed.**
The apps say "Not yet security-qualified", and nothing here should carry private messages.

| App | SDK | Status |
|---|---|---|
| [`examples/electron-chat`](examples/electron-chat) | `@mozia/js` 0.3.0 (main process) | Implemented, not yet qualified |
| [`examples/react-native-chat`](examples/react-native-chat) | `@mozia/react-native` 0.2.0 | Implemented, not yet qualified |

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

1. **Start Mozia Core v1.1.2 locally.** Follow [backend/README.md](backend/README.md):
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
