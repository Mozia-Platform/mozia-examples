# Mozia Chat: Electron and React Native plan

**First cross-device example:** Electron on a Mac and React Native on a physical phone, both
signed in to the **same** Mozia Core, exchanging messages in real time.

## Security status (read first)

> **RESOLVED on Mozia Core >= 1.7.0 (ADR 0001).** The chat apps are implemented and talk to Core
> directly; Core's generic parent-derived `access_policy` closes the findings below. See
> [backend/chat/SECURE_CHAT_1.7.0.md](../backend/chat/SECURE_CHAT_1.7.0.md). The 35-case suite
> ([backend/chat/security.mjs](../backend/chat/README.md)) asserts the secure behaviour and passes
> **35/0/0/0** against published Core v1.7.0. The trusted relay is **deprecated**.
>
> **Important: the fix is the configured policy, not the Core version alone.** Upgrading Core to
> 1.7.0 does nothing for a chat unless the `messages` collection is actually provisioned with the
> `access_policy` (template [`backend/templates/chat-secure`](../backend/templates/chat-secure/template.json),
> `npm run provision:chat-app`). A `messages` collection left without the policy behaves like the
> v1.1.x baseline below. Membership must live in the conversation record's `acl.read.app_users`, and
> messages must be created with no client ACL and no client `sender_id`.
>
> The remainder of this section is the **pre-1.7.0 (v1.1.x) baseline** the suite still measures when
> no policy is set — retained as the record of the findings and the review that led to ADR 0001. It
> is history, not current behaviour on a correctly configured 1.7.0 Core.

**Baseline (Mozia Core v1.1.0, v1.1.1 or v1.1.2, no access_policy):** a chat with clients writing
messages directly cannot be built securely — this is what the suite measures and what the relay
worked around. (A design where a developer-run backend was the only writer is the deprecated relay.)

**Status on v1.1.2** (the release CI pins, `e514efc`; qualified as RC3 by Examples CircleCI
workflow `41103b86-ba0f-4fba-80ec-c2be40ea47bd` against the inventory 29 expected secure, 6 known vulnerable):
- **Fixed in 1.1.2:** the app-user id oracle (SEC-ORACLE-03, identity privacy A.4).
- **Still open, unchanged XFAIL:** F2 sender identity (SEC-SENDER-01/02) and F1 revocation
  (SEC-REVOKE-02..05).

**Status on v1.1.1** (`ce323e4`; Examples pipeline #14, 28 PASS and 7 XFAIL of 35 cases):
- **Fixed in 1.1.1:** F4, F5, N1, N3, F6 for record ids, and F3 for conversations the sender
  cannot read (SEC-INJECT-01 passes).
- **Still open, unchanged XFAIL:** F2 sender identity (SEC-SENDER-01/02), F1 revocation
  (SEC-REVOKE-02..05) and the app-user id oracle (SEC-ORACLE-03). A member who can read a
  conversation can still post to it (F3 remainder; not covered by a case yet).
- The remaining XFAIL cases (six on v1.1.2) stay as they are. A redesigned example must make them pass by
  resisting the same direct-API attacks, never by removing or relaxing them.

The sections below describe v1.1.0, where the suite was designed.

**What v1.1.0 enforces:**
- **Read isolation:** a record is readable only through its own ACL, over REST, queries,
  includes and realtime. Outsiders don't see a conversation or its messages.
- **Writes:** only a message's ACL write holders can edit or delete it.
- **Membership admin:** only a conversation's creator can change its ACL, i.e. its membership.
- **Logout** revokes the token and its live subscriptions.

**What v1.1.0 does NOT enforce** (tracked in mozia-core#28; severities from Release 38D.0):

| Finding | Severity | What happens on v1.1.0 |
|---|---|---|
| F3 message injection | High | any app user who may create messages can post into any conversation and grant its members read access; members receive it live |
| F2 sender identity | High | readers never see a Core-assigned sender; `sender_id` is client data and can name anyone |
| F1 revocation | High | a removed member keeps reading every earlier message the conversation's creator cannot re-scope (others' messages and their own), and receives live updates of them; a member added later sees only messages whose creators re-scoped them |
| F4 ACL without `read` | High | an app-user ACL with only `write`, with `read: null` or only `field_access`, or updated to `null`, is readable by every app user |
| F5 shared rate limit | Medium | 120 requests per minute per app, shared by all users |
| F6 identifier disclosure | Low | an invalid update (422 vs 404) and relation errors reveal whether record and app-user ids exist |
| N1 public-key metadata | Medium | a public key reading a record without a `read` grant also sees its owner id and ACL |
| N3 realtime suppression | Medium, hypothesis | two updates in one second may suppress the second event, including `record.removed` |

**Runtime evidence:** these come from source review (Release 38D.0) until the CircleCI suite
`backend/chat/security.mjs` runs. That suite is a **security test fixture, not a chat
template**; see [backend/chat/README.md](../backend/chat/README.md). It asserts the target
contract below and reports each finding as XFAIL (a known vulnerability reproduced), XPASS
(no longer reproduces; review), PASS, FAIL or INCONCLUSIVE. Its latest result, once approved
and run, is the `core-integration` artifact `chat/security-findings.md`.

## Target security contract (approved product policies; NOT v1.1.0 behaviour)

1. Current authorized members may read the complete conversation history.
2. Removed members immediately lose server-side access to historical and future messages,
   including messages they authored.
3. Existing messages remain stored after membership removal.
4. The authenticated sender identity comes from Core, not from client-controlled fields.
5. Sending messages and administering membership are separate permissions.
6. Membership administration is creator-only at first, extensible to administrative roles.
7. Inherited child permissions must not bypass the parent's policy through permissive ACLs
   or creator ownership.
8. Public access requires an explicit public-read grant.
9. Invalid ACL input fails closed.
10. REST, query, includes and realtime enforce equivalent access rules.

These need Core changes (proposed for a Core 1.2.0, not implemented; see "Target
architecture"). The Electron and React Native apps below wait for them, or ship only as a
clearly labelled private prototype on v1.1.0 if the owner decides so.

## Scope

| Feature | Status | How |
|---|---|---|
| Sign up, log in, log out | in scope | `auth.signup` / `login` / `logout`; sessions revoked on logout |
| Conversations | in scope | collection `conversations`; members recorded on the conversation |
| Membership enforcement | **target, needs Core 1.2.0** | v1.1.0 enforces reads only (record ACLs); writes, revocation and the sender are not enforced (above) |
| Send and persist messages | in scope | collection `messages` (`conversation_id`, `body`), created by the sender |
| Message history | in scope | `records.query` filtered by `conversation_id`, newest first, cursor pagination |
| Realtime incoming messages | in scope, **Beta** | live query on `messages` per conversation; Reverb and a queue worker required |
| Reconnection | in scope | the SDK reconnects; the app **re-queries history** after each `onReady` (no replay in Core 1.1) |
| Duplicate-safe rendering | in scope | timeline keyed by record id; a client folds only its own retries (`backend/chat/lib/timeline.mjs`). Core has no idempotency key. |
| Secure token storage | in scope | Electron `safeStorage` (main process); React Native `react-native-keychain` 10.0.0 |
| Typing indicators, online presence | **not in scope** | Reverb client events are off and there are no presence channels. Typing as records works only at toy scale (rate limit). Needs a Core change. |
| Read receipts, delivery acknowledgements | **not in scope yet** | read receipts and unread counts are feasible app-side as "last read" records. **Delivery guarantees need Core changes** (best effort, at-most-once realtime). |
| Attachments | later | files API with ACLs, from JS, React Native and Flutter only: the iOS and Android SDKs upload without an ACL, so only the uploader can read the file |
| Offline sync | **not in scope** | no offline queue in the SDKs; the app re-queries on reconnect |

## Data model on v1.1.0 (what the security fixture measures; not a template)

- **`conversations`:** `title` (string, required), `member_ids` (array; display only).
  - **ACL at create:** `read` for the members, `write` for the creator.
- **`messages`:** `conversation_id` (relation to `conversations`), `body` (text, required),
  `client_msg_id` (string), `sender_id` (relation to `app_users`, client-set).
  - **ACL at create:** `read` for the members at send time, `write` for the sender.
- **Removal as far as a v1.1.0 client can go:** the creator rewrites the conversation's ACL
  and the ACLs of **their own** messages. Nobody can re-scope other members' messages.

## Target architecture (PROPOSED for Core 1.2.0; not implemented, needs an ADR)

The direction from Release 38D.0: generic, opt-in collection policies, no chat-specific code.
- **Parent-derived access:** a child (message) is readable and creatable only when the
  parent (conversation) allows it.
- **Server-assigned author:** an author visible to readers, including realtime.

A single `inherit_from` setting is **not** enough by itself. The design must also separate:
- membership read, message create and membership administration;
- authorization on child create **and** relation changes;
- evaluation against **current** membership at query and realtime dispatch time;
- whether child creator and ACL grants are ignored under inheritance (policy 7);
- parent deletion, cross-app references and cycles;
- indexes;
- compatibility for existing records;
- explicit public semantics.

These concerns are tracked for the Core ADR in the Release 38D.1a report.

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

**Automated checks** (CircleCI, no GUI): `backend/chat/security.mjs`, the security
qualification suite against a real Core with PostgreSQL 16, Reverb and a queue worker, run in
`core-integration` after approval. It qualifies the backend contract; it does not test the apps.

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

## Trusted relay (decided 2026-11-29; NOT YET SECURITY-QUALIFIED)

The chat apps are built on a **trusted relay** in this repository
([backend/chat-relay](../backend/chat-relay/README.md), template
[backend/templates/chat](../backend/templates/chat/README.md)). The relay is the only writer of
conversations and messages; clients read through the official SDKs.
- **No dependency on Core changes:** no chat code in Core, and no use of the proposed
  `inherit_from` / `expose_author`.
- **What the relay closes:**
  - client-written messages and injection (F3);
  - forged senders (F2): the sender is relay-asserted from Core's `auth.me`;
  - revocation and late joiners (F1), after a bounded ACL rewrite.
- **What it doesn't reintroduce:** the app-user id oracle.
- **What it adds:**
  - a powerful relay credential;
  - one rate-limit principal for all chat writes;
  - non-atomic revocation.

A new relay security suite (`backend/chat-relay/security.mjs`) qualifies it. The suite above
(`backend/chat/security.mjs`) and its XFAIL expectations are unchanged. **The secure-chat release
gate stays CLOSED**, and the apps say "Not yet security-qualified".
