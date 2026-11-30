# Mozia Tasks: iOS (SwiftUI)

**Status: implemented, not yet qualified.** The code and the Xcode project are complete for
the [Mozia Tasks contract](../../docs/CONTRACT.md), but nothing has been compiled or run yet:
not in CircleCI, and not on a device. It will be listed as working only after the macOS CI
build is green and it passes the contract against a real Mozia Core (the release `main` is
pinned to in `.circleci/continue.yml`).

A SwiftUI app (iOS 17+, `@Observable`) built on the published `Mozia` Swift package **1.0.0**
(tag `1.0.0` of `mozia-ios`, pinned exactly). Every Mozia call goes through the SDK.

## Prerequisites

- **Xcode 16** (CI pins 16.4) on a Mac.
- **Read access to `mozia-ios`** while it's private: Xcode resolves the package from GitHub.
- **The shared backend:** a local Mozia Core, provisioned with `npm run provision` (see
  [`../../backend`](../../backend/README.md)).

## Run

```bash
cd examples/ios-swiftui
scripts/write-config.sh      # Config/Mozia.local.xcconfig from ../../backend/.generated/public.env
open MoziaTasks.xcodeproj    # run the MoziaTasks scheme on a simulator
```

**`scripts/write-config.sh`** copies the four **public** values into
`Config/Mozia.local.xcconfig`, which is git-ignored. It refuses a key that isn't a public
`mz_client_…` key, and writes the URL's `//` as `/$()/`, because `//` starts a comment in an
xcconfig file. `Config/Mozia.xcconfig` includes that file when it exists. `Info.plist` carries
the values, and the app reads them at launch.

- A build without them opens on a screen that names the missing value. That's what the CI
  compile check builds.
- A **release** build refuses an `http://` server URL.
- **App Transport Security** allows plain HTTP to local addresses only
  (`NSAllowsLocalNetworking`), so the simulator can reach Core on your Mac. A phone needs an
  `https://` development backend ([CHAT_PLAN.md](../../docs/CHAT_PLAN.md), "Physical-device
  testing").

**The Xcode project** (`MoziaTasks.xcodeproj/project.pbxproj`) is hand-written in Xcode 16's
format, after the `mozia-ios` repository's own `Examples/MoziaSmoke`. It has one app target with
seven Swift files, `Info.plist` and `Config/Mozia.xcconfig`, and one remote package reference.
No project generator is used. Add new files in Xcode.

## What the app does

- **Accounts:** sign up, log in, and **restore the session** when the app starts again.
- **Tasks:** list newest first, 50 per page with **Load more** (Core's cursor) and **Refresh**;
  add, complete or uncomplete (toggle), rename and delete (swipe actions).
- **States:**
  - a progress bar while a request runs, with controls disabled;
  - an error banner with Core's code and status, the wait from `Retry-After` on
    `RATE_LIMIT (429)`, or `NETWORK_ERROR`. A request with no answer after 15 seconds fails
    with "The request timed out", through the app's `URLSession` setting;
  - a blank title is refused before anything is sent.
- **Start-up without a network:** the stored session is **kept**, with **Try again** and **Use
  another account**.
- **Log out** revokes the session on the server. A session revoked elsewhere, or expired (401),
  returns you to sign-in with a notice.
- **Deleting a task that is already gone** (404) removes it from the list with a notice.

All Mozia calls are in `TasksModel` (`MoziaTasks/TasksModel.swift`, `@MainActor @Observable`).

| Step | Call |
|---|---|
| Client | `Mozia(config: MoziaConfig(serverURL:appKey:session:))`, then `withSession(token)` |
| Auth | `auth.signup(appId:params:)`, `auth.login(appId:params:)`, `auth.me(appId:)`, `auth.logout(appId:)` |
| Tasks | `records.query(appId:collectionId:params: QueryParams(limit: 50, cursor:))`, `records.create(…, data: ["title": …, "done": false])`, `records.patch(…, recordId:data:)`, `records.delete(…, recordId:)` |

## Core shapes and the Mozia Swift package 1.0.0

| Core 1.1.2 shape | Package 1.0.0 | What the app does |
|---|---|---|
| A write answered with a **receipt** (`readable: false`, no `data`) | `data` decodes as `[:]` | a field missing from a write's answer keeps the value the app sent (`TaskItem(written:sent:)`) |
| `data: []` (every field hidden) | `[:]` | the task shows empty fields |
| `data` as a non-empty list (keys exactly `0..n-1`) | silently `[:]`: the values are lost in the SDK | nothing the app can recover |

The guard carries a TODO for package 1.1.0, which adds `readable` and decodes a list `data`.
Tasks records are owner-scoped and always have a title, so none of these occurs in this journey.

## Session security

`KeychainTokenStore` (`MoziaTasks/SessionStore.swift`) keeps the token as a generic password
in the Keychain:
- `kSecAttrAccessibleWhenUnlockedThisDeviceOnly`: readable only while unlocked, never migrated
  to another device or backup;
- never written elsewhere or logged;
- cleared on logout and whenever Core answers 401;
- if it can't be stored (for example an unsigned simulator build without Keychain access), you
  stay signed in for this launch, with a notice.

## Acceptance (to do; manual, against a real Core)

Recorded with date, device or simulator, and iOS version:
1. sign up, add, complete, rename and delete a task; each change survives an app restart;
2. another user can't list, read or change the task (403/404);
3. Refresh shows a task created from another client; Load more appears after 50 tasks;
4. a wrong password shows Core's error, and nothing is stored;
5. an unreachable server shows `NETWORK_ERROR`, and the stored session is kept;
6. a blank title is refused before anything is sent;
7. logout clears the stored session, and the old token then gets 401;
8. a session revoked elsewhere leads back to sign-in with a notice.

## CI

`macos-builds` runs only from an API trigger with `run_macos=true`, after approval (about 730
credits per run on `m4pro.medium`). It:
1. fails closed unless `mozia-ios` tag `1.0.0` is readable from the job (owner action);
2. builds the app **unsigned** for the iOS Simulator SDK. It produces no installable app and
   boots no simulator.

## Dependency resolution and CI access (least privilege)

The Mozia Swift package resolves from the **private** `mozia-ios` repository at the exact tag
`1.0.0` (`XCRemoteSwiftPackageReference`, `kind = exactVersion`). The manifest keeps the
**public HTTPS** URL `https://github.com/Mozia-Platform/mozia-ios.git`: no secret is committed,
and the read credential is injected only at job runtime. A `Package.resolved` is not committed;
the exact version pin in the project makes resolution deterministic.

Grant CI read access with the **narrowest** credential that resolves one repo, nothing else, in
this order of preference:

1. **Read-only per-repo deploy key (preferred).** A deploy key is scoped to exactly
   `Mozia-Platform/mozia-ios` and read-only by default, so it cannot read any other repo or
   write anything. Add it to CircleCI as an additional SSH key for `github.com`, and have Git
   use SSH for just that repo while the manifest URL stays HTTPS:
   `git config --global url."git@github.com:Mozia-Platform/mozia-ios".insteadOf "https://github.com/Mozia-Platform/mozia-ios"`.
2. **Fine-grained PAT on a machine user.** If an SSH key is not an option, a fine-grained
   token limited to the single `mozia-ios` repo with **Contents: Read-only** and no other
   scope, owned by a dedicated machine user (not a maintainer). Inject it through a job-scoped
   credential helper for that one host/repo; never a classic PAT (those span every repo the
   account can read).

In both cases: store the secret in a **restricted CircleCI context** attached only to the
`macos-builds` job, which is already behind `run_macos=true` **and** the `approve-macos` gate,
so the credential is never present on the automatic PR pipeline. The `git ls-remote` preflight
**fails the job closed** before any build time is spent when the credential is missing or has
lost access. The token/key is never echoed (no `set -x` around it) and should be rotated on a
fixed schedule and on any maintainer departure. Granting and rotating this credential is an
**owner action** (see [docs/CI.md](../../docs/CI.md)).

## Known limitations

- **Not compiled or run yet** (see Status).
- **No unit-test target yet.** The configuration, error and task-mapping code is plain Swift
  and can move into a test target once the project builds.
- **Device builds need signing**, which isn't set up ([docs/CI.md](../../docs/CI.md), "Future
  signed device builds").
- **Realtime (Beta) isn't included.** The package's `livequerySubscribe` needs Reverb
  settings (`RealtimeOptions`) as well.
