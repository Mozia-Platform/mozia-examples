# SDK compatibility for the Mozia Tasks examples

The backend for every row is Mozia Core v1.1.2 (`e514efc`), the release CI pins. The browser
contract ran against v1.1.2 (as RC3) and v1.1.1 in CI; the Android emulator acceptance ran
against v1.1.0 and has not been re-run on v1.1.1 or v1.1.2.

**Sources:**
- the published packages: npm `@mozia/js` 0.3.0 and `@mozia/react-native` 0.2.0; pub.dev
  `mozia_flutter` 1.0.0; Maven Central `mozia-android` 1.0.0;
- the `mozia-ios` source at tag `1.0.0`.

"Verified here" means an example in this repository passed the [contract](CONTRACT.md).

| | JavaScript | React Native | Flutter | iOS (SwiftUI) | Android (Compose) |
|---|---|---|---|---|---|
| Package | `@mozia/js` 0.3.0 (npm) | `@mozia/react-native` 0.2.0 (npm), uses `@mozia/js` ^0.3.0 | `mozia_flutter` 1.0.0 (pub.dev) | `Mozia` 1.0.0, Swift Package Manager, tag `1.0.0` | `io.github.mozia-platform:mozia-android:1.0.0` (Maven Central) |
| Minimum platform | Node 18+ or a modern browser | React Native ≥0.72, React ≥18 | Dart ≥3.5 | iOS 17, macOS 12, Swift tools 5.9 | minSdk 24, JDK 17 |
| Records address collections by | numeric id | numeric id | numeric id | numeric id | numeric id |
| Realtime addresses collections by | name | name | name | name | name |
| Stores the session token for you | no | no | no | no | no |
| Error type | `MoziaError` | `MoziaError` | `MoziaError` | `MoziaError` | `MoziaError` |
| Network failure code | `NETWORK_ERROR` | `NETWORK_ERROR` | none: the platform exception surfaces | `NETWORK_ERROR` | `NETWORK_ERROR` |
| Timeout code | `TIMEOUT` (with `timeoutMs`) | `TIMEOUT` (with `timeoutMs`) | none | none | none |
| Code from the HTTP status when Core sends none | yes | yes | no | yes | no |
| Realtime (Beta) | `livequery.subscribe` | `useLiveQueryState`, `livequery.subscribe` | `livequery.subscribe` | live-query subscribe with callbacks | `livequery.subscribe` |
| Tasks contract | **verified here** (browser, 9 tests) | planned | planned | planned | **verified here** (API 36 emulator, 8 tests) |

## Notes for every example

- **No collection lookup by name:** configure the tasks collection **id** (and the name
  `tasks` if you add realtime).
- **Session storage is the app's job:**
  - keep the token in private storage;
  - call `me` at launch;
  - treat 401 as signed out.
- **Normalise errors for display:** code, status and message. Where an SDK gives no code
  (Flutter network failures, some Android and Flutter HTTP errors), derive one from the
  status or the exception type.
- **Ownership:** Core's owner-scoped records do the per-user isolation. No SDK needs an ACL
  for the Tasks journey.
- **iOS:** the package resolves from the `mozia-ios` repository by its `1.0.0` tag, so the
  repository must be readable by whoever builds the app.
