# Mozia Secure Chat: React Native

> **Secure on Mozia Core >= 1.7.0 (no trusted relay).** Chat security is enforced by Core's
> generic parent-derived `access_policy` (ADR 0001): Core assigns each message's author and
> derives its read access from the conversation. The app talks to Core directly; there is no relay
> to trust. See [backend/chat/SECURE_CHAT_1.7.0.md](../../backend/chat/SECURE_CHAT_1.7.0.md).
>
> This is still an **example** on a local, disposable Core — don't put anything genuinely private
> in a demo.

A bare React Native **0.77.3** app (TypeScript) on the published
[`@mozia/react-native`](https://www.npmjs.com/package/@mozia/react-native) **0.4.0** (with
`@mozia/js` 0.9.0). The dependencies and the Android setup are the same as the
[Tasks app](../react-native/README.md): `react-native-keychain` 10.0.0, NetInfo, and `android/`
from the official template.

## Run

```bash
cd backend && npm run -s provision:chat-app   # provisions the secure, relay-free chat app
cd examples/react-native-chat
npm install
npm run config         # src/chat.config.json from backend/.generated/chat-public.env
./prepare-android.sh   # android/ from the official 0.77.3 template (app id io.mozia.examples.rnchat)
npm run android
```

**Configuration:**
- `npm run config` copies only public values (server, app id, public client key, the three
  collection ids, Reverb) and refuses a non-public key. There is no relay URL and no server key.
- On Android, `127.0.0.1` and `localhost` become `10.0.2.2` in the server and Reverb addresses.
  For a phone, set `MOZIA_ANDROID_SERVER_URL` to its `https://` development backend
  ([CHAT_PLAN.md](../../docs/CHAT_PLAN.md), "Physical-device testing").
- A release build refuses `http://`.
- A build without configuration opens on a screen that names the missing value.

## What it does

- **Accounts:** sign up, log in, restore the session (Keychain/Keystore), log out (the server
  revokes the session and its live subscriptions).
- **Conversations:** the ones Core lets you read, live when realtime is configured; start one with
  people from the **opt-in public directory** (each user publishes a public-read record naming
  themselves on sign-in). Being removed closes the conversation with a notice.
- **Messages:**
  - history with **Older messages**;
  - a send carries only `{ conversation_id, body, client_msg_id }`; Core assigns the author and
    read ACL. It shows at once and is reconciled by `client_msg_id`, whichever of the create
    response and the live event comes first. A failed send keeps **Retry**;
  - each message shows the server-assigned author ("verified by Mozia Core").
- **Membership (creator):** add or remove people with one PATCH to the conversation's read ACL.
  Removal is immediate — Core derives every message's read from the current membership, so a
  removed member loses the whole history at once.
- **Offline:** NetInfo shows a banner. When the connection returns, the app re-reads the list and
  the open conversation. After a realtime reconnect it re-reads the latest page too.

All Mozia Core calls are in `ChatStore` (`src/store.ts`), which the screens read with
`useSyncExternalStore`. The session token stays in the store and the Keychain.

## Checks

```bash
npm run typecheck   # tsc --noEmit
npm test            # Jest: configuration, timeline, the store's no-request paths, screens
```

No test sends a request.

**Qualified locally (2026-12-21):** `tsc --noEmit` clean and `npm test` 11/11. The direct-to-Core
chat contract (create, send, server-assigned author, isolation, injection and forged-sender
refusal, immediate revocation) was exercised end-to-end against a live Core 1.7.0 and passed. The
Android APK build and a device run are **not** done here — that is device-dependent, owner-operated
acceptance (below).

## CI

`rn-chat-android-build` (approval) installs dependencies, runs Jest, writes **placeholder** chat
values (the APK proves the build only), prepares `android/`, builds a debug APK, and keeps the
resolved `package-lock.json`.

## Acceptance (manual, owner-operated)

Cross-device with the Electron app: [docs/CHAT_PLAN.md](../../docs/CHAT_PLAN.md), steps 1–7, plus
removal and a member added later.

## Known limitations

- **Member names:** the list shows user ids; names come from the directory and each message's
  server-assigned author.
- **Android only** here; iOS is feasible with the same SDK but not set up.
- The directory is a convenience for demos; a production app would scope or moderate it.
