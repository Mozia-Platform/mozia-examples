# Template: Mozia Chat with a trusted relay

> **DEPRECATED — superseded by [`templates/chat-secure`](../chat-secure/template.json) on Core
> 1.7.0.** This template provisions the obsolete trusted-relay backend. The example chat apps now
> use the secure, relay-free template and Core's `access_policy` (ADR 0001). Kept as the
> historical record of the relay architecture.
>
> _Original note:_ **NOT YET SECURITY-QUALIFIED.** The Secure Chat gate was closed
> ([docs/CHAT_PLAN.md](../../../docs/CHAT_PLAN.md)). This template is what the chat apps and
> the relay ran on. It is **not** the security fixture in `backend/chat/`, which keeps
> measuring Core itself.

`template.json` defines one dedicated app with five collections and the relay's key.

| Collection | App users | Written by | Holds |
|---|---|---|---|
| `conversations` | **read** only, under each record's ACL | the relay | `title`, `member_ids` (display, exactly as requested), `creator_id` |
| `messages` | **read** only, under each record's ACL | the relay | `conversation_id`, `body`, `sender_id` and `sender_name` (stamped by the relay from the caller's verified session), `client_msg_id` |
| `relay_users` | none | the relay | users who opened the chat app; `discoverable` puts them in the relay's directory |
| `relay_conversations` | none | the relay | the authoritative member ids of each conversation; `rewrite_pending` while ACLs are being rewritten |
| `relay_messages` | none | the relay | the message ids of each conversation (for revocation) and `client_msg_id` (for duplicate-safe sends) |

The public key has no permission on any collection.

**Why app users can't write:** messages written by clients can name any sender and be posted
into any conversation (findings F2 and F3, measured by `backend/chat/security.mjs`). With the
relay as the only writer, the sender comes from Core's own `auth.me` for the caller's session,
and membership is checked before anything is written.

**The relay key** (`relay_key`) is a `rest_api_key` limited by scopes to `records.read`,
`records.create` and `records.update`, in an app that holds nothing but chat:
- it can't manage collections, keys, files, push or the app;
- it can't delete records;
- it can't reach another app.

A non-master key can't read records whose `read` ACL names app users, so the relay keeps
what it needs in the `relay_*` collections. Those records carry no ACL and are closed to app
users by the collection gate.

## Provision

```bash
cd backend
npm ci
npm run -s provision:chat-app   # prompts for (or reads MOZIA_ADMIN_PASSWORD) the administrator password
npm run relay                   # starts backend/chat-relay on 127.0.0.1:8790
```

It writes these files to `backend/.generated/`, all git-ignored:
- `chat-public.env`: public values for the apps;
- `relay.env`: the relay's configuration including its key, mode 0600, read only by the relay;
- `chat-demo-users.env`: demo users alice, bob and carol, mode 0600.

**Not done yet:** the app's broad server key (`mz_rest_`, created with the app and used only to
set the schemas) is not revoked by the script. Revoke it in the dashboard after provisioning a
long-lived development Core.
