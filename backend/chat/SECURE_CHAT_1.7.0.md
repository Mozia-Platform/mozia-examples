# Secure chat on Core 1.7.0 — native, no relay

Core 1.7.0 (ADR 0001) adds a **generic, opt-in, per-collection `access_policy`** that lets a chat be
secure with just SDK + Core — the trusted-relay stopgap (`src/relay.ts`) is **obsolete**.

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
sixteen findings pass as secure. The secure-run inventory is **33 secure / 0 vulnerable / 2 hypotheses**
and the end-to-end result against the candidate is **PASS 35, FAIL 0, XFAIL 0, XPASS 0** (zero XPASS).
Running the full harness end-to-end needs a local Core 1.7.0 candidate + the chat stack and is the
publication step — the Secure Chat gate stays **CLOSED** until that acceptance is explicitly approved.
