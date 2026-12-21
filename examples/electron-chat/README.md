# Mozia Secure Chat: desktop (Electron)

> **Secure on Mozia Core >= 1.7.0 (no trusted relay).** Chat security is enforced by Core's
> generic parent-derived `access_policy` (ADR 0001): Core assigns each message's author and
> derives its read access from the conversation. The app talks to Core directly; there is no
> relay to trust. See [backend/chat/SECURE_CHAT_1.7.0.md](../../backend/chat/SECURE_CHAT_1.7.0.md).
>
> This is still an **example** on a local, disposable Core — don't put anything genuinely private
> in a demo. The security model is qualified by the 35-case suite
> ([backend/chat/security.mjs](../../backend/chat/README.md)), not a production readiness sign-off.

Electron 45 with the published [`@mozia/js`](https://www.npmjs.com/package/@mozia/js) **0.9.0** in
the **main process only**.

| Package | Version | Why |
|---|---|---|
| `electron` | ^45 | needs Node ≥22.12 (the ROADMAP decision) |
| `electron-builder` | ^26 | the Linux package in CI |
| `@mozia/js` | 0.9.0 | the SDK, in the main process |
| `react`, `react-dom` | 18.3.1 | the renderer; `React.createElement` without JSX, so Vite needs no plugin |
| `vite` | ^8.4 | bundles the renderer (the same range as the web example) |

## Run

```bash
cd backend && npm run -s provision:chat-app   # provisions the secure, relay-free chat app
cd examples/electron-chat
npm install
npm run config       # src/main/chat.config.json from backend/.generated/chat-public.env
npm run dev          # builds the renderer, then starts Electron
```

`npm run config` copies only public values: the server, the app id, the public client key, the
three collection ids (conversations, messages, directory) and, optionally, Reverb. It refuses a
non-public key. There is no relay URL and no server key. Plain `http://` is accepted only for this
machine; any other server must be `https://`. A build without configuration opens on a screen that
names the missing value.

## What it does

- **Accounts:** sign up, log in, restore the session at start, log out (the server revokes the
  session and its live subscriptions).
- **Conversations:**
  - the ones Core lets you read, newest first, live when realtime is configured;
  - start one with people from the **opt-in public directory** (each user publishes a public-read
    record naming themselves on sign-in; there is no server-side user list);
  - being removed closes the conversation with a notice — Core stops delivering it at once.
- **Messages:**
  - history newest first with **Older messages**;
  - a send carries only `{ conversation_id, body, client_msg_id }`; Core assigns the author and
    the read ACL. It shows at once and is reconciled by `client_msg_id`, whether the create
    response or the live event arrives first. A failed send stays with **Retry**;
  - each message shows its sender as the server-assigned author (**"verified by Mozia Core"**).
- **Membership (creator):** add or remove people with one PATCH to the conversation's read ACL.
  Removal is immediate — Core derives every message's read from the conversation's current
  membership, so a removed member loses the whole history at once (no per-message rewrite).
- **Realtime (Beta):** live updates for the list and the open conversation. After a reconnect the
  latest page is read again, because Core doesn't replay events.

## Security

| Rule | Where |
|---|---|
| Chat membership, authorship and revocation enforced by Core's `access_policy`, not the client | Core 1.7.0; template `backend/templates/chat-secure` |
| Every renderer sandboxed, `contextIsolation: true`, `nodeIntegration: false`, no webviews | `src/main/main.js` (`app.enableSandbox()`, `webPreferences`) |
| Navigation, redirects, new windows and permission requests refused | `src/main/main.js` |
| The renderer can't reach the network: CSP `default-src 'none'`, `connect-src 'none'`, no inline script or style | `src/renderer/index.html` |
| One narrow API, `window.chat`, never `ipcRenderer` itself | `src/preload/preload.cjs` |
| Every IPC call checks its sender (the app's own window and file) and its arguments, and answers plain data | `src/main/ipc.js` |
| The session token stays in the main process, encrypted with `safeStorage`. Without real OS encryption it isn't stored (none available, or on Linux the `basic_text` fallback). The user then signs in on each launch. | `src/main/session-store.js` |
| Mozia Core is called from the main process only | `src/main/chat-service.js` |

`npm run lint` (`scripts/check-security.mjs`) fails if any of these is weakened, if the renderer
imports Mozia, Electron or Node or calls the network, or if a server key prefix appears in the
source.

## Checks

```bash
npm run lint   # the Electron security posture above
npm test       # node:test: timeline, configuration, IPC checks, session store
```

No test opens a window or reaches Core.

**Qualified locally (2026-12-21):** `npm test` 14/14, `npm run lint` clean, `npm run build:renderer`
builds. The direct-to-Core contract (create, send, server-assigned author, isolation, injection
and forged-sender refusal, immediate revocation) was exercised end-to-end against a live Core
1.7.0 and passed. Packaging (`electron-builder`) and the desktop GUI are **not** run here — that is
manual, owner-operated acceptance (below).

## Acceptance (manual, owner-operated, against a real Core)

1. Alice and Bob sign in; Alice starts "Hello" with Bob; Bob sees it (live, or after Refresh).
2. Both send; each sees the other's messages live, with the server-assigned sender.
3. Restart the app: the session restores and history reloads.
4. Stop and start Reverb: the app reconnects, re-reads, and nothing is lost.
5. Carol can't see the conversation.
6. Alice removes Bob: his window closes the conversation, and he can't read or send.
7. Alice logs out: her old session is refused by Core.

## Known limitations

- **Member names:** the list shows user ids; names come from the directory and from each message's
  server-assigned author.
- **No unread counts, typing indicators or attachments** (docs/CHAT_PLAN.md, "Scope").
- The directory is a convenience for demos; a production app would scope or moderate it.
