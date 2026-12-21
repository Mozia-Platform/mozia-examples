# Mozia Chat relay

> **DEPRECATED — superseded by Core 1.7.0's `access_policy` (ADR 0001).** This trusted relay was
> a stopgap for Core versions that had no server-assigned authorship or parent-derived ACLs. On
> Core >= 1.7.0 the chat apps talk to Core directly and Core enforces chat security itself; see
> [`backend/chat-app`](../chat-app/provision.mjs), the secure template
> [`backend/templates/chat-secure`](../templates/chat-secure/template.json), and the qualified
> model in [`backend/chat/SECURE_CHAT_1.7.0.md`](../chat/SECURE_CHAT_1.7.0.md). The relay and its
> suites are kept here as the historical record of that architecture (and the review that led to
> ADR 0001); they are **no longer used by the example apps**. Don't build on the relay for new work.
>
> _Original status when the relay was the chat backend:_
> **NOT YET SECURITY-QUALIFIED. The Secure Chat gate was CLOSED.** The relay and the apps built
> on it were a design under qualification. Don't use them for anything private.

The relay is the **only writer** of chat conversations and messages. Clients still read through
the official SDKs, under Core's record ACLs, over REST and realtime. They send, create
conversations and change membership through the relay.

```
chat app ── reads (official SDK, app-user session) ──────────────► Mozia Core
    └────── writes (HTTPS, Authorization: Bearer <session>) ──► relay ──► Mozia Core
                                                                (official @mozia/js, relay key)
```

No chat-specific code is in Core: the relay uses ordinary records, ACLs and a scoped key.

## Run

```bash
cd backend
npm ci
npm run -s provision:chat-app   # the chat app, its collections and the relay key (templates/chat)
npm run relay                   # http://127.0.0.1:8790
npm run test:relay              # unit tests (no Core needed)
```

## What it enforces

The caller is whoever Core says the session belongs to: `auth.me` is called with the app's
public key on **every** request. A logged-out or revoked session stops working at once.

| Route | Rule |
|---|---|
| `GET /v1/health` | no session needed |
| `POST /v1/me {discoverable?}` | registers the caller with the chat app; `discoverable` (default true) lists them in the directory |
| `GET /v1/directory` | opted-in users: id and name only, without the caller |
| `POST /v1/conversations {title, member_ids}` | the caller becomes creator and member. `member_ids` is stored and answered **exactly as requested**, but only users who registered get read access, so the answer reveals nothing about other accounts and a future account is never pre-authorised. |
| `POST /v1/conversations/:id/messages {body, client_msg_id?}` | the caller must be a **current member**. The sender (`sender_id`, `sender_name`) is the verified caller, whatever the body says. A retry with the same `client_msg_id` returns the first message. Per-user limit (`CHAT_RELAY_MESSAGES_PER_MINUTE`, default 30). |
| `POST /v1/conversations/:id/members {add?, remove?}` | **creator only**. The relay's own state changes first, so a removed member can't send from that moment. Then the conversation's ACL and every message's ACL are rewritten, newest first. `rewrite: "complete"` (200), or `"pending"` (202) while it runs. An interrupted rewrite resumes when the relay starts. |

**Answers:**
- A conversation the caller isn't in and one that doesn't exist get the **same** 404.
- Errors use Core's envelope: `{success: false, code, message, errors?}`, with `Retry-After` on
  429 and 503.

**Transport:** no CORS headers (no browser client); bodies are JSON, 16 KiB at most.
`Cache-Control: no-store`.

## The relay key

`backend/.generated/relay.env` (mode 0600, git-ignored) holds a `rest_api_key` scoped to
`records.read`, `records.create` and `records.update`, in an app that contains only chat:
- no collection, key, file, push or app management;
- no deletes;
- no other app.

It's never logged and never given to an app. The relay logs a method, a route, a status, a
user id and a duration per request: no tokens, keys or message bodies.

A non-master key can't read records whose `read` ACL names users. So the relay keeps what it
needs (members, a message index, registered users) in the server-only `relay_*` collections
(`templates/chat`). Core 1.1.2 may answer the relay's writes to `conversations` and `messages`
with a receipt without `data`; the relay only uses the id.

## Limits (stated, not hidden)

- **The relay's word, not Core's:** readers trust the relay for the sender. Core still exposes
  no author.
- **A powerful credential outside Core:** a leaked relay key can forge any message and rewrite
  any chat ACL.
- **Revocation isn't atomic:** until a message's ACL is rewritten, a removed member can still
  read it, and content already delivered stays on their devices.
- **One request budget:** every chat write is one Core principal (the relay key). Raise
  `MOZIA_RATE_LIMIT_SDK_REQUESTS` on Core for real use (configuration, not code), and keep the
  per-user limit.
- **One relay instance per app:** membership and duplicate-send caches live in the process.
- **Security depends on provisioning:** if `messages` ever let app users create records,
  forged senders and injection come back. The security suite checks it.

## Suites

| Suite | What it checks |
|---|---|
| `test/*.test.mjs` (`npm run test:relay`) | the relay's rules and HTTP layer, against an in-memory stand-in for Core |
| `contract.mjs` | the journey with a real Core: register, create, send, history with verified senders, duplicate-safe retry, live delivery, logout |
| `security.mjs` | **a new suite.** The attack classes of `backend/chat/security.mjs` against this template, through the relay **and** straight at Core: client-written messages, forged senders, injection, the id oracle, replay, revocation over REST and realtime, late joiners, membership admin, sessions |

`contract.mjs` and `security.mjs` run in CircleCI's `core-integration` (after approval) when
`backend/chat-relay/` or `backend/templates/chat/` change. They write
`test-results/chat-relay-{unit,contract,security}/`.

**`backend/chat/security.mjs` and its XFAIL expectations are unchanged** and keep qualifying
Core itself. A green relay run doesn't open the gate: that takes the gate's own suite and a
separate security review.
