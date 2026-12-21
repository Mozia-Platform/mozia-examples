# Mozia Tasks: Flutter

**Status: implemented, not yet qualified.** The code is complete for the
[Mozia Tasks contract](../../docs/CONTRACT.md), but it has not been built, analysed or run yet:
not in CircleCI, and not on a device. It will be listed as working only after the CI build is
green and it passes the contract against a real Mozia Core (the release `main` is pinned to in
`.circleci/continue.yml`).

A Flutter app (Material 3) built on the published Mozia Flutter SDK,
[`mozia_flutter`](https://pub.dev/packages/mozia_flutter) **1.0.0** from pub.dev. Every Mozia
call goes through the SDK.

## Prerequisites

- **Flutter 3.44.0** (the version CI pins), with the Android SDK.
- **An emulator or device running Android.** Not tested on any device yet (see Status).
- **The shared backend:** a local Mozia Core, provisioned with `npm run provision` (see
  [`../../backend`](../../backend/README.md)).

## Prepare the Android project

The Android project is **generated, not committed**:

```bash
cd examples/flutter
./prepare-android.sh
```

- It runs `flutter create --platforms=android` with the installed Flutter, so the Gradle,
  plugin and Kotlin versions always match that Flutter.
- It then copies the Android files this example changes from `platform/android/` over the
  generated ones:
  - the main manifest, which grants `INTERNET` to every build (Flutter's template grants it to
    debug builds only) and turns backups off;
  - a debug-only network security config that allows plain HTTP to `10.0.2.2`, `127.0.0.1` and
    `localhost`. Release builds keep Android's default: no cleartext.
- `flutter create` never overwrites `lib/`, `test/`, `pubspec.yaml` or this README. Run the
  script again after changing Flutter versions.

## Configuration

The four **public** values from provisioning are compiled in at build time:

```bash
flutter run --dart-define-from-file=../../backend/.generated/public.env
```

| Variable | Use |
|---|---|
| `MOZIA_PUBLIC_SERVER_URL` | the server. On Android, `127.0.0.1` and `localhost` become **`10.0.2.2`**, the emulator's address for your machine. |
| `MOZIA_ANDROID_SERVER_URL` | optional, Android only: replaces the server, for example a phone's `https://` development backend ([CHAT_PLAN.md](../../docs/CHAT_PLAN.md), "Physical-device testing") |
| `MOZIA_PUBLIC_APP_ID` | the numeric app id |
| `MOZIA_PUBLIC_CLIENT_KEY` | refused unless it's a **public** `mz_client_…` key |
| `MOZIA_PUBLIC_TASKS_COLLECTION_ID` | the numeric tasks collection id |

- A build without these values starts on a screen that names the missing value, instead of
  failing at the first request.
- A **release** build refuses an `http://` server URL.

## What the app does

- **Accounts:** sign up, log in, and **restore the session** when the app starts again.
- **Tasks:**
  - list your tasks, newest first, with **Refresh** and **Load more** (Core's cursor, 50 per
    page);
  - add, complete or uncomplete, rename and delete a task.
- **States:**
  - a progress bar while a request runs, with controls disabled so nothing is sent twice;
  - an error banner showing Core's code and status (`VALIDATION_ERROR (422)`), with the wait
    from `Retry-After` on `RATE_LIMIT (429)`;
  - a blank title is refused before anything is sent.
- **Offline and slow networks:** a failed connection shows `NETWORK_ERROR`, and a request with no
  answer after 15 seconds shows `TIMEOUT`. If the server can't be reached at start-up, the
  stored session is **kept**, with **Try again** and **Use another account**.
- **Log out** revokes the session on the server. A session revoked elsewhere, or expired (401),
  returns you to sign-in with a notice.
- **Deleting a task that is already gone** (404) removes it from the list with a notice.

**SDK calls:**

| Step | Call |
|---|---|
| Client | `Mozia(config: MoziaConfig(serverURL: …, appKey: …))` and `withSession(token)` |
| Auth | `auth.signup(appId, SignupParams(…))`, `auth.login(appId, LoginParams(…))`, `auth.me(appId)`, `auth.logout(appId)` |
| Tasks | `records.query(appId, collectionId, QueryParams(limit: 50, cursor: …))`, `records.create(…, {'title': …, 'done': false})`, `records.patch(…, id, {…})`, `records.delete(…, id)` |

All of them run in `TasksController` (`lib/src/tasks_controller.dart`), which the screens
listen to.

## What the app handles that mozia_flutter 1.0.0 does not

| SDK behaviour (1.0.0) | What the app does |
|---|---|
| No request timeout | every call gets a 15-second timeout (`TIMEOUT`) |
| Network failures arrive as the platform's exceptions, not `MoziaError` | shown as `NETWORK_ERROR` |
| No code when Core's body has none (a proxy's 429 or 502) | derived from the HTTP status |
| A write may answer with a **receipt** without `data` (Core 1.1.2), which the SDK decodes as an empty map | a field missing from the answer keeps the value the app sent, instead of blanking the task |
| A record whose `data` arrives as a JSON list makes the SDK throw a `TypeError` | shown as `UNEXPECTED_RESPONSE`. The Tasks schema never produces that shape; the SDK fix is pending. |

## Session security

`SecureTokenStore` (`lib/src/session_store.dart`) keeps the session token across restarts with
[`flutter_secure_storage`](https://pub.dev/packages/flutter_secure_storage):
- **Encryption:** with a key held in the Android Keystore (the Keychain on iOS). The raw token is
  never written in the clear or logged.
- **No backups:** `allowBackup="false"`.
- **Cleared on logout,** and whenever Core answers 401. If the stored value can't be decrypted
  (a lost key), it is discarded and the user signs in again.
- **If the device can't store it,** you stay signed in for this launch, with a notice.

## Checks

```bash
flutter analyze
flutter test        # unit and widget tests; none of them sends a request
```

The tests cover error descriptions, configuration checks, task mapping (including receipts),
the controller's no-request paths, and the screens. The journey against a real Core is the
manual acceptance below. None of this has run yet.

## Acceptance (to do; manual, against a real Core)

Recorded with date, device and Android version when done:
1. sign up, add, complete, rename and delete a task; each change survives an app restart;
2. another user can't list, read or change the task (403/404);
3. Refresh shows a task created from another client; Load more appears after 50 tasks;
4. a wrong password shows Core's error, and nothing is stored;
5. an unreachable server shows `NETWORK_ERROR`, and the stored session is kept;
6. a blank title is refused before anything is sent;
7. logout clears the stored session, and the old token then gets 401;
8. a session revoked elsewhere leads back to sign-in with a notice.

## CI

`flutter-android-build` (approval) runs `prepare-android.sh`, `flutter analyze`, `flutter test`
and a debug APK build, and stores the APK and the resolved `pubspec.lock`
([docs/CI.md](../../docs/CI.md)). Commit that `pubspec.lock` after the first green build: it
can't be generated without running `flutter pub get`.

## Known limitations

- **Not built or run yet** (see Status).
- **No lockfile yet** (see CI).
- **Android only.** An iOS build needs `flutter create --platforms=ios` and a macOS runner.
- **Realtime (Beta) isn't included.** It needs Reverb on Core.
