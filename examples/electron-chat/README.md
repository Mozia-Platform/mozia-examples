# Mozia Chat: desktop (Electron)

> **NOT YET SECURITY-QUALIFIED.** The Secure Chat gate is closed. Senders are verified by the
> chat relay, not by Mozia Core. Don't use it for anything private. The banner in the app says
> the same.

**Status: implemented, not yet qualified.** Nothing has been installed, built or run yet: not
in CircleCI, and not by hand.

Electron 45 with the published [`@mozia/js`](https://www.npmjs.com/package/@mozia/js) **0.3.0**
in the **main process only**, and the [chat relay](../../backend/chat-relay/README.md) for every
write.

| Package | Version | Why |
|---|---|---|
| `electron` | ^45 | needs Node ≥22.12 (the ROADMAP decision) |
| `electron-builder` | ^26 | the Linux package in CI |
| `@mozia/js` | 0.3.0 | the SDK, in the main process |
| `react`, `react-dom` | 18.3.1 | the renderer; `React.createElement` without JSX, so Vite needs no plugin |
| `vite` | ^8.4 | bundles the renderer (the same range as the web example) |

## Run

```bash
cd backend && npm run -s provision:chat-app && npm run relay   # in one terminal
cd examples/electron-chat
npm install          # no lockfile yet (see CI)
npm run config       # src/main/chat.config.json from backend/.generated/chat-public.env
npm run dev          # builds the renderer, then starts Electron
```

`npm run config` copies only public values: the server, the app id, the public client key, the
two collection ids, the relay URL and, optionally, Reverb. It refuses a non-public key. Plain
`http://` is accepted only for this machine; any other server or relay must be `https://`. A
build without configuration opens on a screen that names the missing value.

## What it does

- **Accounts:** sign up, log in, restore the session at start, log out (the server revokes the
  session and its live subscriptions).
- **Conversations:**
  - the ones Core lets you read, newest first, live when realtime is configured;
  - start one with people from the relay's directory;
  - leaving a conversation (being removed) closes it with a notice.
- **Messages:**
  - history newest first with **Older messages**;
  - a send shows at once and is reconciled by `client_msg_id`, whether the relay's answer or the
    live event arrives first. A failed send stays with **Retry**, which reuses the same
    `client_msg_id`, so the relay stores it once;
  - each message shows its sender as **"verified by the relay"**.
- **Membership (creator):** add or remove people. Removal stops their sending at once, then
  removes their access to every message. The app says when that has finished.
- **Realtime (Beta):** live updates for the list and the open conversation. After a reconnect
  the latest page is read again, because Core doesn't replay events.

## Security

| Rule | Where |
|---|---|
| Every renderer sandboxed, `contextIsolation: true`, `nodeIntegration: false`, no webviews | `src/main/main.js` (`app.enableSandbox()`, `webPreferences`) |
| Navigation, redirects, new windows and permission requests refused | `src/main/main.js` |
| The renderer can't reach the network: CSP `default-src 'none'`, `connect-src 'none'`, no inline script or style | `src/renderer/index.html` |
| One narrow API, `window.chat`, never `ipcRenderer` itself | `src/preload/preload.cjs` |
| Every IPC call checks its sender (the app's own window and file) and its arguments, and answers plain data | `src/main/ipc.js` |
| The session token stays in the main process, encrypted with `safeStorage`. Without real OS encryption it isn't stored: none available, or on Linux the `basic_text` fallback or an unknown backend. The user then signs in on each launch. | `src/main/session-store.js` |
| Mozia (reads, realtime) and the relay (writes) are called from the main process only | `src/main/chat-service.js` |

`npm run lint` (`scripts/check-security.mjs`) fails if any of these is weakened, if the
renderer imports Mozia, Electron or Node or calls the network, or if a server key prefix appears
in the source.

## Checks

```bash
npm run lint   # the security posture above
npm test       # node:test: timeline, configuration, IPC checks, relay client, session store
```

No test opens a window or reaches Core. **None of this has run yet.**

## CI

`electron-linux-build` (approval, about 30 credits) installs dependencies, runs the lint and the
tests, and builds an unsigned Linux `tar.gz` with no configuration. It stores the package and the
resolved `package-lock.json` ([docs/CI.md](../../docs/CI.md)). Commit that lockfile after the
first green build. macOS acceptance is by hand, by the owner.

## Acceptance (to do; manual, against a real Core and the relay)

1. Alice and Bob sign in; Alice starts "Hello" with Bob; Bob sees it (live, or after Refresh).
2. Both send; each sees the other's messages live, with the right sender.
3. Restart the app: the session restores and history reloads.
4. Stop and start Reverb: the app reconnects, re-reads, and nothing is lost.
5. Carol can't see the conversation.
6. Alice removes Bob: his window closes the conversation, and he can't read or send.
7. Alice logs out: her old session is refused by Core and the relay.

## Known limitations

- **Not built or run yet;** no lockfile yet.
- **Not yet security-qualified** (see the top).
- **Member names:** the member list shows user ids. Only the directory and messages carry names,
  because Core shows no names for other users.
- **No unread counts, typing indicators or attachments** (docs/CHAT_PLAN.md, "Scope").
