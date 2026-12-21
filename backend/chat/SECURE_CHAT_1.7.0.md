# Secure chat on Core 1.7.0 — native, no relay

Core 1.7.0 (ADR 0001) adds a **generic, opt-in, per-collection `access_policy`** that lets a chat be
secure with just SDK + Core — the trusted-relay stopgap is **obsolete** (kept, deprecated, in
`backend/chat-relay`).

> **The fix is the configured policy, not the Core version alone.** The findings below are closed
> only when the `messages` collection is actually provisioned with the `access_policy` (template
> `backend/templates/chat-secure`, `npm run provision:chat-app`). On a 1.7.0 Core whose `messages`
> collection has no policy, a direct-write chat behaves like the v1.1.x baseline. Clients must also
> hold up their end: membership lives in the conversation's `acl.read.app_users`, and messages are
> created with **no** client read ACL and **no** client `sender_id`.

## What changes

1. **Provision** the `messages` collection with the policy in
   [`fixtures/chat-secure-1.7.0.fixture.json`](fixtures/chat-secure-1.7.0.fixture.json): a `parent`
   pointing at `conversation_id`, and an `author` naming `sender_id`.
2. **Client send** stops asserting identity and access. `sendMessage` posts only
   `{ data: { conversation_id, body } }` — **no `acl.read`** (Core rejects it, `422 ACL_INHERITED`)
   and **no `sender_id`** (Core fills it; a forged one is `422 FIELD_SERVER_ASSIGNED`).
3. **Membership** is the conversation record's `acl.read.app_users`. Removing a member is one PATCH to
   the conversation ACL — no message is rewritten.
4. **Read the author** from the server-assigned `author: { id, name }` on each message, never from the
   client-written `sender_id`.

## What Core now enforces (closing the Secure Chat findings)

| Finding | Before (relay/baseline) | On Core 1.7.0 |
|---|---|---|
| **F1** revocation of history | removed member kept reading & receiving | derived from the parent's CURRENT ACL → removed member loses GET, list, include and realtime at once; a re-added member sees the full history |
| **F2** sender impersonation | client `sender_id` was authoritative | Core assigns `sender_id` + exposes `author`; a forged value is refused |
| **F3** injection / client ACL | any reader chose the message ACL; non-members could inject | child read ACL is Core's (`{"parent": true}`); non-members are refused like a missing parent |

Against this template the security harness (`security.mjs`) asserts the **target secure behaviour**
for every finding: the seven template-closable cases SEC-REVOKE-02/03/04/05, SEC-SENDER-01/02 and the
SEC-INJECT reader/ACL case are enforced by the parent-derived policy (ADR §11.2), and the nine
F4/F5/F6/N1 findings are enforced by the shipping Core version, so on the Core >= 1.7.0 candidate all
sixteen findings pass as secure. The secure-run inventory is **33 secure / 0 vulnerable / 2 hypotheses**.

**Executed end-to-end** against published Core **v1.7.0** (`d50aa53`, PostgreSQL 16.13, Reverb, a
database queue worker): **PASS 35, FAIL 0, XFAIL 0, XPASS 0, INCONCLUSIVE 0**. The migrated example
apps' direct-to-Core contract (create, send, server-assigned author, isolation, injection /
forged-sender / client-ACL refusal, immediate revocation) was also exercised against the same live
Core and passed. The Secure Chat **release gate** (a separate product sign-off) remains an owner
decision; this file records that the model and the apps' use of it are qualified at runtime.
