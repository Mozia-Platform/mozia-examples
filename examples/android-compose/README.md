# Mozia Tasks: Android (Jetpack Compose)

A Kotlin and Jetpack Compose app built on the published Mozia Android SDK,
**`io.github.mozia-platform:mozia-android:1.2.0`** from Maven Central. Every Mozia call goes
through the SDK.

## Prerequisites

- **JDK 17** and the Android SDK with **platform 34**. Set `ANDROID_HOME`, or create a
  `local.properties`.
- **An emulator or device running Android 7.0 (API 24) or newer.** Tested on an API 36 emulator
  (see Acceptance).
- **The shared backend:** a local Mozia Core v1.1.2, provisioned with
  `npm run provision` (see [`../../backend`](../../backend/README.md)).

**Toolchain:**
- Gradle 8.4 (wrapper), Android Gradle Plugin 8.2.0, Kotlin 1.9.20, Compose BOM 2023.10.01
  (Material 3);
- `compileSdk` and `targetSdk` 34, `minSdk` 24;
- the same toolchain the SDK itself is built with.

## Configuration

`app/build.gradle.kts` reads the four **public** values from
`../../backend/.generated/public.env` (another file with `-Pmozia.publicEnv=path`):

| Variable | Becomes |
|---|---|
| `MOZIA_PUBLIC_SERVER_URL` | `BuildConfig.MOZIA_SERVER_URL`. `127.0.0.1` and `localhost` are rewritten to **`10.0.2.2`**, the emulator's address for your machine. For a physical device, set `MOZIA_ANDROID_SERVER_URL` in that file. |
| `MOZIA_PUBLIC_APP_ID` | `BuildConfig.MOZIA_APP_ID` |
| `MOZIA_PUBLIC_CLIENT_KEY` | `BuildConfig.MOZIA_CLIENT_KEY`. The build fails unless it's a **public** `mz_client_…` key. |
| `MOZIA_PUBLIC_TASKS_COLLECTION_ID` | `BuildConfig.MOZIA_TASKS_COLLECTION_ID` |

**Plain HTTP is allowed in debug builds only:**
- `src/debug/res/xml/network_security_config.xml` permits cleartext to `10.0.2.2`, `127.0.0.1`
  and `localhost`;
- the main config forbids cleartext everywhere;
- assembling a **release** build with an `http://` server URL fails the build.

## Run

```bash
cd examples/android-compose
emulator -avd <your AVD> &            # or connect a device
./gradlew installDebug                # then open "Mozia Tasks"
```

Sign in with a demo user from `../../backend/.generated/demo-users.env`, or sign up.

## What the app does

- **Accounts:** sign up, log in, and **restore the session** when the app starts again.
- **Tasks:**
  - list your tasks, newest first, 50 per page with **Load more** (Core's cursor), and an
    explicit **Refresh** button;
  - add, complete or uncomplete, rename and delete a task.
- **States:**
  - a progress bar while a request runs, with controls disabled so nothing is sent twice;
  - an error banner showing Core's code and status (`VALIDATION_ERROR (422)`) or the SDK's
    `NETWORK_ERROR`;
  - a blank title is refused before anything is sent.
- **Log out** revokes the session on the server.
- **Ended sessions:** a session that was revoked elsewhere, or has expired (401), returns you
  to sign-in with a notice.
- **Rate limits:** `RATE_LIMIT (429)` shows the wait from `Retry-After`.
- **Deleting a task that is already gone** (404) removes it from the list with a notice.

**SDK calls:**

| Step | Call |
|---|---|
| Client | `Mozia(MoziaConfig(serverURL, appKey))` and `withSession(token)` |
| Auth | `auth.signup(appId, SignupParams(name, email, password, passwordConfirmation))`, `auth.login(appId, LoginParams(email, password))`, `auth.me(appId)`, `auth.logout(appId)` |
| Tasks | `records.query(appId, collectionId, QueryParams(limit = 50))`, then `QueryParams(limit = 50, cursor = meta.nextCursor)`, `records.create(…, mapOf("title" to …, "done" to false))`, `records.patch(…, id, mapOf(…))`, `records.delete(…, id)` |

All of them are `suspend` functions, called from the `ViewModel`. The SDK does its own I/O on
`Dispatchers.IO`.

**Errors:** network failures arrive as `MoziaError` with status 0 and code `NETWORK_ERROR`.
When Core sends no code, the app derives one from the HTTP status.

## Core shapes the app guards against

`Records.kt` reads every record through `fieldsOrEmpty()`. Each guard carries a TODO naming
the SDK version that makes it unnecessary.

| Core 1.1.2 shape | mozia-android 1.0.0 | What the app does |
|---|---|---|
| A write answered with a **receipt** (`readable: false`, no `data`) | Gson leaves the non-null `data` null, so reading it throws a `NullPointerException` | `fieldsOrEmpty()` returns an empty map, and a field missing from a write's answer keeps the value the app sent. Fixed in the SDK by 1.0.1. |
| `data: []` (every field hidden) | decodes as an empty map | the task shows empty fields |
| `data` as a non-empty list (keys exactly `0..n-1`) | the whole call fails with `INVALID_RESPONSE` | shown as that error. The app can't recover the record; 1.0.1 decodes it. |

Tasks records are owner-scoped and always have a title, so none of these occurs in this
journey. Unit tests decode a real receipt with Gson, as the SDK does (`RecordsTest`).

## Session security

`SessionStore` keeps the session token across restarts:
- **Encryption:** AES-256-GCM, with a key generated in the **Android Keystore** (API 23+). The
  key never leaves the Keystore.
- **What's written:** only the ciphertext and IV, to the app's private preferences. The raw
  token is never written or logged.
- **No backups:** `allowBackup="false"`, plus data-extraction rules that exclude the
  preferences.
- **Cleared on logout,** and whenever Core answers 401. If the ciphertext can't be decrypted
  (a lost or invalidated key), the entry is discarded and the user signs in again.
- **No extra library:** the Keystore is used directly. The deprecated
  `androidx.security:security-crypto` isn't needed.

## Acceptance

```bash
./gradlew testDebugUnitTest lintDebug   # JVM unit tests and lint
./run-acceptance.sh                     # emulator or device, against the real local Core
```

`run-acceptance.sh` passes the demo users' credentials to the tests through the environment.
They are never written into the project.

**Results:**
- **Compile (2026-12-21):** `./gradlew :app:assembleDebug` **BUILD SUCCESSFUL** against the
  published `mozia-android` **1.2.0** on Core v1.7.0 — a debug APK is produced. This is
  compile-and-link evidence only.
- **Unit tests:** 5/5 (Release 38B). `RecordsTest` and the Retry-After and 404 cases in
  `ErrorsTest` were added later and have **not run yet**; paging and 404 handling have no
  emulator test yet.
- **Lint:** 0 errors.
- **Emulator** (`connectedDebugAndroidTest`): the instrumented run below is **device-dependent and
  was NOT re-run** in this round (it needs a running AVD). It last ran **8/8** on the Pixel 9 Pro XL
  AVD, Android 16 (API 36, x86_64), against Mozia Core v1.1.0; re-running it against v1.7.0 on a
  device is owner-operated acceptance:

| Test | What it proves |
|---|---|
| `newUserCreatesCompletesRenamesAndDeletesATaskThatSurvivesRestarts` | sign up, add, complete, rename, delete; the task and session survive two app restarts (new activity and ViewModel, session read back from the Keystore), and Core holds no task afterwards |
| `coreKeepsAUsersTaskAwayFromOtherUsers` | another user's SDK session can't list, read or change the task (403/404) |
| `refreshShowsATaskCreatedElsewhere` | explicit refresh picks up a change made from another client |
| `wrongPasswordShowsCoresError` | Core's `VALIDATION_ERROR (422)` is shown, and nothing is stored |
| `unreachableServerShowsNetworkError` | `NETWORK_ERROR` is shown |
| `blankTitleIsRefusedBeforeAnythingIsSent` | the app's own title check |
| `logoutRevokesTheSessionOnTheServerAndForgetsItLocally` | the stored session is cleared, and the old token then gets 401 |
| `aSessionRevokedElsewhereReturnsToSignInOnTheNextStart` | a revoked session leads back to sign-in with a notice |

## Known limitations

- **Devices:**
  - only the API 36 emulator above was tested; API 24–35 and physical devices were not;
  - "restart" in the tests recreates the activity and ViewModel in the same process; a
    cold process start was not automated.
- **`targetSdk` is 34,** the highest the AGP 8.2 toolchain supports.
- **Realtime (Beta) isn't included.** It needs Reverb on Core.
- **A Compose 1.5 test quirk:** `LazyColumn` keeps a removed item's slot in the test semantics
  tree. The tests therefore check the visible summary line and Core's own data after a delete,
  not the row's test tag.
