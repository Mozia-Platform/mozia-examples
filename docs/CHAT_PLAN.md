# Mozia Chat: Electron and React Native plan (not implemented yet)

**First cross-device example:** Electron on a Mac and React Native on a physical phone, both
signed in to the **same** Mozia Core, exchanging messages in real time.

What Core v1.1.0 and the SDKs can and cannot do for chat is in [REALTIME.md](REALTIME.md) and
[TEMPLATES.md](TEMPLATES.md). This plan uses only what's listed there as supported.

## Scope

| Feature | Status | How |
|---|---|---|
| Sign up, log in, log out | in scope | `auth.signup` / `login` / `logout`; sessions revoked on logout |
| Conversations | in scope | collection `conversations`; members recorded on the conversation |
| Membership enforcement | in scope | record ACLs naming the members' app-user ids (see "Data model") |
| Send and persist messages | in scope | collection `messages` (`conversation_id`, `body`), created by the sender |
| Message history | in scope | `records.query` filtered by `conversation_id`, newest first, cursor pagination |
| Realtime incoming messages | in scope, **Beta** | live query on `messages` per conversation; Reverb and a queue worker required |
| Reconnection | in scope | the SDK reconnects; the app **re-queries history** after each `onReady` (no replay in Core 1.1) |
| Secure token storage | in scope | Electron `safeStorage` (main process); React Native `react-native-keychain` 10.0.0 |
| Typing indicators, online presence | **not in scope** | Reverb client events are off and there are no presence channels. Typing as records works only at toy scale (rate limit). Needs a Core change. |
| Read receipts, delivery acknowledgements | **not in scope yet** | read receipts and unread counts are feasible app-side as "last read" records. **Delivery guarantees need Core changes** (best effort, at-most-once realtime). |
| Attachments | later | files API with ACLs, from JS, React Native and Flutter only: the iOS and Android SDKs upload without an ACL, so only the uploader can read the file |
| Offline sync | **not in scope** | no offline queue in the SDKs; the app re-queries on reconnect |

## Data model (`backend/templates/chat/`, to be verified against Core in CI)

- **`conversations`:** `title` (string, required), `member_ids` (array of app-user ids).
  - **ACL at create:** `read`/`write` for the listed members.
  - **App-user permissions:** create, read, update.
- **`messages`:** `conversation_id` (integer, required), `body` (text, required).
  - **ACL at create:** `read` for the conversation's members, `write` for the sender only.
  - **App-user permissions:** create, read.
  - No update or delete in the first slice.
**Verified constraints of Core v1.1.0** (code review, [REALTIME.md](REALTIME.md) §5; to be
re-proven by the chat CI suite):
- **Adding members:** only the conversation's **creator** can change its ACL.
- **No inheritance:** ACLs are per record. **Members added later can't read earlier
  messages, and removed members keep reading them.** The first slice therefore fixes
  membership at creation.
- **Unverifiable sender:** `created_by` is returned only to a record's creator, so a
  message's sender field is **set by the client and can't be verified** by other members.
  The UI must not present it as authenticated. A Core change is needed for a verified sender.
- **Delivery to members:** a member's live query delivers only messages whose ACL lets that
  member read them (per-delivery check).
- **Rate limit:** about 120 requests per minute **per app, shared by all users**, and every
  live subscription heartbeats once a minute. Fine for a two-device demo; a real chat needs a
  higher limit.

## Electron (`examples/electron-chat/`)

- **Electron 45, electron-builder 26, `@mozia/js` 0.3.0.** React and Vite in the renderer.
- **Security:**
  - `contextIsolation: true`, `nodeIntegration: false` and `sandbox: true` in every
    BrowserWindow; no `remote`, no `webview`;
  - a strict CSP (`default-src 'self'`; `connect-src` none for the renderer, because the
    renderer never talks to Core);
  - `will-navigate` and `setWindowOpenHandler` deny everything.
- **The SDK runs in the main process only.** The renderer never sees the session token or the
  client key.
- **The preload exposes one narrow, typed API** through `contextBridge.exposeInMainWorld('chat', …)`:
  - `auth.signUp`, `auth.logIn`, `auth.logOut`, `auth.me`;
  - `conversations.list`, `conversations.create`;
  - `messages.list(conversationId, cursor?)`, `messages.send(conversationId, body)`;
  - `messages.subscribe(conversationId)`, plus `onMessage(callback)` and `onConnection(callback)`.
  - **Main-process handlers:** each validates `event.senderFrame.url` (the app's own origin)
    and its argument types, and returns plain data, never SDK objects or errors with headers.
- **Tokens:**
  - stored with Electron **`safeStorage`** (Keychain on macOS, DPAPI on Windows, libsecret on
    Linux), encrypted to a file in `app.getPath('userData')`;
  - if `safeStorage.isEncryptionAvailable()` is false, there's no persistence: the user logs
    in each launch;
  - never logged, and never sent over IPC.
- **Configuration:** server URL, app id, public client key and Reverb settings from a
  build-time config file generated by provisioning. Never a server key.
- **CI:** `electron-linux-build` (lint, unit tests and a Linux package). macOS packaging
  and signing come later, approval only ([CI.md](CI.md)).

## React Native (`examples/react-native/`)

- **Bare React Native 0.77.3**, `@mozia/react-native` 0.2.0 (with `@mozia/js` 0.3.0 and
  `@react-native-community/netinfo`), and `react-native-keychain` **10.0.0**. 11.x requires
  React Native ≥0.82.
- **Data:**
  - the SDK's provider and hooks for auth and records;
  - live queries per open conversation, re-querying on `onReady`.
- **Configuration:** a generated `mozia.config.json` (public values only), bundled at build
  time. HTTPS and WSS to the development backend ("Physical-device testing"). No cleartext
  in release builds.
- **CI:** `rn-android-build` (tests and a debug APK). iOS is approval-only on macOS.
  Manual acceptance on the owner's phone.

## Acceptance (manual, owner-operated; recorded per run)

1. **Two accounts:** Alice (Electron, Mac) and Bob (React Native, phone). Each signs up or
   logs in.
2. **Conversation:** Alice creates "Hello" with Bob. Bob sees it after a refresh; with
   realtime, without one.
3. **Messages:** Bob sends; Alice receives in real time; and back the other way.
4. **History:** restart both apps. History reloads from Core, and the sessions restore from
   secure storage.
5. **Reconnection:** turn the phone's Wi-Fi off and on, or stop and start Reverb. The app
   reconnects, re-queries, and messages sent meanwhile appear.
6. **Isolation:** a third user (Carol) can't see the conversation or its messages, from the
   app or through the SDK.
7. **Logout:** Alice logs out. Her old token is refused, and she receives nothing afterwards.

**Automated checks** (CircleCI, no GUI): the chat contract as a Node suite against a real Core
with Reverb, like `backend/realtime/smoke.mjs`, run in `core-integration`.

## Physical-device testing (owner, manual)

The phone and the Mac must reach the same **development** Core. Never expose that Core, its
database or its dashboard to the internet.

**Recommended: Tailscale** (a private WireGuard network of the owner's own devices):
1. Install Tailscale on the Mac and the phone, in the same tailnet. Leave Funnel **off**, so
   nothing becomes public.
2. Keep Core and Reverb bound to `127.0.0.1` on the Mac, and publish them inside the tailnet
   only, over HTTPS with Tailscale's certificate:
   - `tailscale serve --https=443 http://127.0.0.1:<core port>`;
   - Reverb on a second HTTPS port proxied to its local port. Clients use `wss://` and
     `reverbSecure: true`.
3. **Expose only what apps need.** Prefer a small reverse proxy (Caddy) in front that allows
   only `/api/*`, `/broadcasting/auth` and the Reverb socket path, and returns 404 for the
   dashboard (`/login`, `/apps/*`, DevTools).
4. **Core `.env`:**
   - `APP_URL` set to the tailnet HTTPS name;
   - `REVERB_HOST`, `REVERB_PORT` and `REVERB_SCHEME=https` as the clients see them;
   - `MOZIA_CORS_ALLOWED_ORIGINS` limited to the app origins that need CORS. Electron's main
     process and native apps don't send browser CORS requests.
5. **Configure the apps** with that HTTPS URL. iOS App Transport Security and Android release
   builds then work without cleartext exceptions.

**Fallback on a trusted home LAN:**
- bind Core and Reverb behind Caddy on the Mac's LAN address, with a locally trusted
  certificate (mkcert; install its CA on the phone);
- restrict the macOS firewall to the LAN subnet.

**Never:** a public tunnel, `0.0.0.0` with no firewall, or the dashboard reachable from the
network.

Use a **dedicated** development Core for this, not the examples' disposable instance shared
with automated tests, and never production.
