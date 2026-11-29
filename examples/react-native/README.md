# Mozia Tasks: React Native

**Status: implemented, not yet qualified.** The code is complete for the
[Mozia Tasks contract](../../docs/CONTRACT.md), but it has not been installed, built or run
yet: not in CircleCI, and not on a phone. It will be listed as working only after the CI build
is green and it passes the contract against a real Mozia Core (the release `main` is pinned to
in `.circleci/continue.yml`).

A bare React Native **0.77.3** app (TypeScript) built on the published
[`@mozia/react-native`](https://www.npmjs.com/package/@mozia/react-native) **0.2.0**, with
`@mozia/js` 0.3.0 underneath. Every Mozia call goes through the SDK.

| Package | Version | Why |
|---|---|---|
| `react-native` | 0.77.3 | the version the SDK is tested on |
| `@mozia/react-native` | 0.2.0 | the SDK |
| `@react-native-community/netinfo` | 11.4.1 | the SDK's peer dependency; also tells the app when it's offline |
| `react-native-keychain` | 10.0.0 | session token in the Keystore/Keychain. 11.x needs React Native ≥0.82. |

## Prerequisites

- **Node.js 18+**, **JDK 17** and the Android SDK.
- **An emulator or phone running Android.** Not tested on any device yet (see Status).
- **The shared backend:** a local Mozia Core, provisioned with `npm run provision` (see
  [`../../backend`](../../backend/README.md)).

## Run

```bash
cd examples/react-native
npm install            # no lockfile yet (see CI)
npm run config         # src/mozia.config.json from ../../backend/.generated/public.env
./prepare-android.sh   # android/ from the official React Native 0.77.3 template
npm run android
```

**`npm run config`** copies the four **public** values (and `MOZIA_ANDROID_SERVER_URL` if set)
into `src/mozia.config.json`, which is git-ignored. It refuses a key that isn't a public
`mz_client_…` key. Run it again after re-provisioning.

**`prepare-android.sh`** takes `android/` from `@react-native-community/template@0.77.3`, the
files `react-native init` would copy, and changes only:
- the app id (`io.mozia.examples.rntasks`), the project and component name (`MoziaTasks`) and
  the label;
- `debuggableVariants = []`, so even a debug APK embeds the JS bundle and runs on a phone
  without Metro.

Every change is checked, and the script fails if the template changes under it. It's the same
path the `@mozia/react-native` SDK's own Android CI uses. Cleartext HTTP stays debug-only and
backups stay off, as in the template. `android/` isn't committed.

**On Android,** `127.0.0.1` and `localhost` become **`10.0.2.2`**, the emulator's address for
your machine. For a phone, set `MOZIA_ANDROID_SERVER_URL` to its `https://` development backend
([CHAT_PLAN.md](../../docs/CHAT_PLAN.md), "Physical-device testing"). A release build refuses
an `http://` server URL. A build without configuration opens on a screen that names the missing
value.

## What the app does

- **Accounts:** sign up, log in, and **restore the session** when the app starts again.
- **Tasks:** list newest first, 50 per page with **Load more** (Core's cursor) and **Refresh**;
  add, complete or uncomplete, rename and delete.
- **States:**
  - a busy indicator while a request runs, with controls disabled;
  - an error banner with Core's code and status, the wait from `Retry-After` on
    `RATE_LIMIT (429)`, or the SDK's `NETWORK_ERROR` / `TIMEOUT` (15 s);
  - a blank title is refused before anything is sent.
- **Offline:** NetInfo shows an offline banner. When the connection returns, the list is read
  from Core again, or a session check that failed for lack of network is retried.
- **Start-up without a network:** the stored session is **kept**, with **Try again** and **Use
  another account**.
- **Log out** revokes the session on the server. A session revoked elsewhere, or expired (401),
  returns you to sign-in with a notice.
- **Deleting a task that is already gone** (404) removes it from the list with a notice.

All Mozia calls are in `TasksStore` (`src/store.ts`); the screens (`src/App.tsx`) read it with
`useSyncExternalStore`.

| Step | Call |
|---|---|
| Client | `new Mozia({ serverURL, appKey, timeoutMs: 15000 })` from `@mozia/react-native`, then `withSession(token)` |
| Auth | `auth.signup(appId, {...})`, `auth.login(appId, {...})`, `auth.me(appId)`, `auth.logout(appId)` |
| Tasks | `records.query(appId, collectionId, { limit: 50, cursor })`, `records.create(…, { title, done: false })`, `records.patch(…, id, {…})`, `records.delete(…, id)` |

## Core shapes the app guards against

`src/records.ts` turns records into tasks. `@mozia/react-native` 0.2.0 passes these Core 1.1.2
shapes through unchanged; 0.3.0 (with `@mozia/js` 0.4.0) handles them, and each guard carries a
TODO to be removed then:
- **Write receipts:** a create or update may answer `readable: false` with no `data` when the
  caller can't read the record. The app keeps the values it sent.
- **List-shaped `data`:** `[]` when every field is hidden, or a list when the keys are exactly
  `0..n-1`. The app reads it as an index-keyed object, never losing values.

Tasks records are owner-scoped and always have a title, so neither shape occurs in this journey.

## Session security

`src/session.ts` keeps the token with `react-native-keychain`:
- encrypted with an Android Keystore key, or in the iOS Keychain with
  `WHEN_UNLOCKED_THIS_DEVICE_ONLY`;
- never written in the clear or logged;
- cleared on logout and whenever Core answers 401. If it can't be read (a lost key), it is
  discarded and the user signs in again;
- if the device can't store it, you stay signed in for this launch, with a notice.

## Checks

```bash
npm test          # Jest: errors, configuration, record guards, the store's no-request paths, screens
npm run typecheck # tsc --noEmit (not part of CI yet)
```

No test sends a request; the journey against a real Core is the manual acceptance below.
**None of this has run yet.**

## Acceptance (to do; manual, against a real Core)

Recorded with date, device and Android version:
1. sign up, add, complete, rename and delete a task; each change survives an app restart;
2. another user can't list, read or change the task (403/404);
3. Refresh shows a task created from another client; Load more appears after 50 tasks;
4. a wrong password shows Core's error, and nothing is stored;
5. airplane mode shows the offline banner and `NETWORK_ERROR`; turning it off re-reads the list;
6. a blank title is refused before anything is sent;
7. logout clears the stored session, and the old token then gets 401;
8. a session revoked elsewhere leads back to sign-in with a notice.

## CI

`rn-android-build` (approval) installs dependencies, runs Jest, writes the bundle configuration
(`build-check` placeholders, or the `device` backend), prepares `android/` and builds a debug
APK with the bundle embedded, on JDK 17. It stores the APK and the resolved `package-lock.json`
([docs/CI.md](../../docs/CI.md)). Commit that lockfile after the first green build; the job
then switches to `npm ci`.

## Known limitations

- **Not installed, built or run yet** (see Status). No lockfile yet.
- **Android only.** iOS needs `ios/` from the template, CocoaPods and a macOS runner.
- **Realtime (Beta) isn't included yet.** The SDK's `useLiveQueryState` starts empty and
  appends without an id check, so a Tasks list would subscribe through `livequery.subscribe`
  with id-keyed merging, as the web example does.
