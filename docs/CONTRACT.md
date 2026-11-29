# The Mozia Tasks contract

Every example implements the same behaviour against the same backend. The SDK calls differ
between platforms; what the user sees and what Core stores must not.

## Configuration

| Value | Meaning |
|---|---|
| server URL | the local Mozia Core |
| app id | numeric |
| public client key | `mz_client_…`; never a server key |
| tasks collection id | numeric; record routes use the id |

- **Source:** each platform reads them from its usual configuration mechanism, filled by
  `backend/setup/provision.mjs`.
- **Never hard-coded,** and never committed.

## Journey

| # | Behaviour | Pass when |
|---|---|---|
| 1 | Sign up (name, email, password, confirmation) | Core returns a session; the task list opens |
| 2 | Log in | same; a wrong password shows Core's error, and the list stays closed |
| 3 | Restore | after a restart or reload, a stored token is checked with `me`; on 401 the user returns to sign-in |
| 4 | List | the user's tasks, newest first; an empty state when there are none |
| 5 | Create | a non-empty title; the new task appears and is still there after a reload |
| 6 | Complete | toggling `done` is stored in Core |
| 7 | Rename | the new title is stored in Core |
| 8 | Delete | the task is gone after a reload |
| 9 | Loading | a visible busy state while a request is pending; controls can't be used twice |
| 10 | Errors | Core's error code and status, or the SDK's network error, shown to the user; nothing silently ignored |
| 11 | Isolation | another user can't list, read or change the task (Core answers 403 or 404) |
| 12 | Log out | the server revokes the session (`auth.logout`); the local token is deleted; the old token then gets 401 |

## Rules

- **Real Core only:**
  - no mocked backend, and no fake success;
  - tests may cut the network to check the error state.
- **No ACL code in the apps:** isolation comes from Core's owner-scoped records.
- **Validate the title in the app.** Since 1.1.1, Core rejects an empty required string with `422`
  (Core 1.1.0 stored it as `null`); validating first shows the message without a round trip.
- **Keep the session token** in the platform's private storage, and delete it on logout:
  - browser: `sessionStorage`;
  - iOS: Keychain;
  - Android: encrypted with an Android Keystore key;
  - Flutter and React Native: a secure-storage plugin.
- **Optional features, clearly marked:**
  - **Realtime is Beta.** Show it only where the SDK supports it, and say it is Beta.
  - **Files** are a separate example.
