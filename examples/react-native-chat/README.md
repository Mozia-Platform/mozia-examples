# Mozia Chat: React Native

> **NOT YET SECURITY-QUALIFIED.** The Secure Chat gate is closed. Senders are verified by the
> chat relay, not by Mozia Core. Don't use it for anything private. The banner in the app says
> the same.

**Status: implemented, not yet qualified.** Nothing has been installed, built or run yet: not
in CircleCI, and not on a phone.

A bare React Native **0.77.3** app (TypeScript) on the published
[`@mozia/react-native`](https://www.npmjs.com/package/@mozia/react-native) **0.2.0** for reads
and realtime, and the [chat relay](../../backend/chat-relay/README.md) for every write. The
dependencies and the Android setup are the same as the [Tasks app](../react-native/README.md):
`react-native-keychain` 10.0.0, NetInfo, and `android/` from the official template.

## Run

```bash
cd backend && npm run -s provision:chat-app && npm run relay   # in one terminal
cd examples/react-native-chat
npm install            # no lockfile yet (see CI)
npm run config         # src/chat.config.json from backend/.generated/chat-public.env
./prepare-android.sh   # android/ from the official 0.77.3 template (app id io.mozia.examples.rnchat)
npm run android
```

**Configuration:**
- `npm run config` copies only public values and refuses a non-public key.
- On Android, `127.0.0.1` and `localhost` become `10.0.2.2` in the server, relay and Reverb
  addresses. For a phone, set `MOZIA_ANDROID_SERVER_URL` and `MOZIA_ANDROID_CHAT_RELAY_URL` to
  its `https://` development backend ([CHAT_PLAN.md](../../docs/CHAT_PLAN.md), "Physical-device
  testing").
- A release build refuses `http://`.
- A build without configuration opens on a screen that names the missing value. The
  qualification banner shows there too.

## What it does

- **Accounts:** sign up, log in, restore the session (Keychain/Keystore), log out (the server
  revokes the session and its live subscriptions).
- **Conversations:** the ones Core lets you read, live when realtime is configured; start one
  with people from the relay's directory. Being removed closes the conversation with a notice.
- **Messages:**
  - history with **Older messages**;
  - a send shows at once and is reconciled by `client_msg_id`, whichever of the relay's answer
    and the live event comes first. A failed send keeps **Retry** with the same `client_msg_id`,
    so the relay stores it once;
  - each message shows "verified by the relay".
- **Membership (creator):** add or remove people. Removal stops their sending at once, then
  removes their access to every message. The app says when that has finished.
- **Offline:** NetInfo shows a banner. When the connection returns, the app re-reads the list
  and the open conversation. After a realtime reconnect it re-reads the latest page too, because
  Core doesn't replay events.

All Mozia and relay calls are in `ChatStore` (`src/store.ts`), which the screens read with
`useSyncExternalStore`. The session token stays in the store and the Keychain. The relay key
never reaches the app.

**Guards:** list-shaped `data` is read as an object. The guards carry a TODO for
`@mozia/react-native` 0.3.0 with `@mozia/js` 0.4.0; Core 1.2.0 stops sending that shape.

## Checks

```bash
npm test   # Jest: configuration, timeline, relay client, the store's no-request paths, screens
```

No test sends a request. **None of this has run yet.**

## CI

`rn-chat-android-build` (approval, about 100–150 credits) is the same job as the Tasks app's
(`rn-android-build` with `example: react-native-chat`). It:
- installs dependencies and runs Jest;
- writes **placeholder** chat values, so the APK proves the build only;
- prepares `android/` and builds a debug APK with the bundle embedded;
- keeps the resolved `package-lock.json`.

## Acceptance (to do; manual)

Cross-device with the Electron app: [docs/CHAT_PLAN.md](../../docs/CHAT_PLAN.md), steps 1–7,
plus removal and a member added later.

## Known limitations

- **Not built or run yet;** no lockfile yet.
- **Not yet security-qualified** (see the top).
- **Member names:** the member list shows user ids. Only the directory and messages carry names.
- **Android only.**
