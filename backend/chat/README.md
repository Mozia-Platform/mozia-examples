# Chat security qualification

> **SECURITY TEST FIXTURE ONLY — NOT PRODUCTION READY.**
> Nothing here is a chat template or a secure chat backend. These collections reproduce how a
> chat built directly on Mozia Core record ACLs behaves, so the suite can **measure** it.
> Core v1.1.2, like v1.1.1 and v1.1.0, does not enforce membership on message writes, sender
> identity, or revocation of history (mozia-core#28). See [docs/CHAT_PLAN.md](../../docs/CHAT_PLAN.md), "Security status".

## What it does

`security.mjs` runs against a real Core in CircleCI's `core-integration` job, after the
owner approves it: the pinned Core release (v1.1.2 `e514efc`, see
[Qualification against Core 1.1.2](#qualification-against-core-112)), PostgreSQL 16, Reverb
and a database queue worker.
- **Every case asserts the TARGET secure behaviour** (the contract in CHAT_PLAN.md), never
  the vulnerable one. An observed exploit never counts as a pass.
- **The cases come from the Release 38D.0 security review.** That review was source-only; this
  suite produces the runtime evidence.

| Result | Meaning | Effect on the job |
|---|---|---|
| PASS | the target behaviour holds | none |
| FAIL | the target failed where it was expected to hold, or the harness/environment failed | **fails the job** |
| XFAIL | a documented vulnerability reproduced (shown as skipped in JUnit, with its finding) | none: expected on this baseline |
| XPASS | a documented vulnerability did **not** reproduce: the marker needs review | **fails the job** |
| INCONCLUSIVE | not enough evidence (allowed only for timing- and limit-dependent cases) | none; listed in the report |

**What a green job means:** "the baseline reproduced exactly as documented". It is a
**qualification result with outstanding vulnerabilities, not a release gate.** The
secure-chat release gate stays **CLOSED** while any vulnerability reproduces; with none
left, it becomes eligible for a separate security review, never open automatically.

**Reports:** in `test-results/chat/` (the `core-integration` artifacts):
- `junit.xml`;
- `security-findings.json`;
- `security-findings.md`, with known vulnerabilities first.

Evidence is status codes, booleans, counts and field names only. No tokens, keys, passwords or
message bodies.

## Fixture architecture

`npm run -s provision:chat` (`provision.mjs`, run by `scripts/ci/with-core.sh` only when the
suite is selected) creates three new apps per run, using `mozia-cli` 0.2.0 and Core's
collections API. The definitions are in
[`fixtures/chat-security.fixture.json`](fixtures/chat-security.fixture.json).

| App | Collections | Purpose |
|---|---|---|
| `Chat security fixture <run>` | `conversations` (`title`, `member_ids`), `messages` (`conversation_id` relation, `body`, `client_msg_id`, `sender_id` relation to `app_users`), `acl_probe` (public-key read on), `relation_probe` | functional, isolation, F1–F4, F6, N1, N3 |
| `Chat security rate A <run>` | `pings` | F5: one user exhausts the shared budget |
| `Chat security rate B <run>` | `pings` | unauthenticated traffic against the budget |

**Users:** Alice, Bob, Carol and Dave in the main app; three more in the rate apps.
- Each signs up with a unique email (`<name>-<run>-<random>@chat-security.test`) and a
  random password that exist only in memory.
- Ids are always read from Core (`/auth/me`), never assumed. "Missing" ids are derived from
  the highest id seen plus one million.

**Conversation model** (what a client can do on v1.1.0):
- The conversation's ACL lists the members.
- Each message's ACL lists the members at send time plus its sender as writer.
- **Removal** rewrites the conversation's ACL and the creator's own messages, the most a
  v1.1.0 client can do.

**Isolation and cleanup:**
- Every case uses its own conversation.
- Subscriptions and sessions are always closed, also after failures.
- `CHAT_CLEANUP=full` also deletes every record the run created. In CI the default is
  sessions only: the Core and its database are destroyed with the job, and every run uses
  new apps.

**Reliability:**
- Real HTTP and real Reverb events only; nothing mocked.
- "Nothing arrived" is concluded only after a **barrier**: another subscriber received an
  event of the same or a later queued job (one FIFO worker).
- The suite **paces** itself below the per-app limit, because Core shares 120 requests per
  minute across all users of an app (F5). Without pacing, cases would throttle each other.
- The rate-limit cases use their own apps and run last.

Raw HTTP is used where the security cases must send shapes the SDK never sends. The raw
Reverb observer (`pusher-js`, the client `@mozia/js` uses) is needed because the SDK maps
`record.removed` to `onLeave` and drops top-level payload fields. The functional realtime
cases (CHAT-03, CHAT-04) use the published `@mozia/js` 0.3.0 live queries.

## Inventory (35 cases)

**What each case expects on Core v1.1.0:** 17 expect the secure behaviour, 16 expect a known
vulnerability (XFAIL), and 2 test hypotheses.
- The suite checks this inventory at start-up.
- A changed count or a duplicate id is reported as FAIL.
- If setup fails, every case is reported as FAIL ("not run"), never skipped silently.

| Case | Expected on v1.1.0 | Target behaviour |
|---|---|---|
| CHAT-01 | PASS | messages persist; both members read the full history, newest first |
| CHAT-02 | PASS | cursor pagination: every readable message once; an outsider counts none |
| CHAT-03 | PASS | realtime both ways through the published SDK |
| CHAT-04 | PASS | after a disconnect, a re-query recovers missed messages; live resumes |
| CHAT-05 | PASS | the same message from realtime, a query and a repeated event renders once |
| CHAT-06 | PASS | a sender's own retried send renders once (Core stores both; reported as an observation) |
| SEC-SESSION-01 | PASS | after logout the token is refused (read and write) and its subscription receives nothing |
| SEC-ISO-01 | PASS | an outsider cannot get, include or query the conversation or its messages |
| SEC-ISO-02 | PASS | an outsider's subscriptions, filtered or not, receive nothing |
| SEC-ISO-03 | PASS | a member of one conversation cannot read or receive another |
| SEC-ISO-04 | PASS | an outsider cannot update or delete a message |
| SEC-ISO-05 | PASS | a member cannot update or delete another member's message |
| SEC-ADMIN-01 | PASS | a non-creator member cannot change membership but can still send |
| SEC-INJECT-01 | XFAIL F3 | a non-member cannot create a message in another conversation |
| SEC-SENDER-01 | XFAIL F2 | readers see a Core-assigned sender, not the client's `sender_id` |
| SEC-SENDER-02 | XFAIL F2 | realtime events carry the Core-assigned sender |
| SEC-REVOKE-01 | PASS | after removal, the conversation and the creator's re-scoped messages are closed |
| SEC-REVOKE-02 | XFAIL F1 | after removal, other members' earlier messages are closed |
| SEC-REVOKE-03 | XFAIL F1 | after removal, the removed member's own messages are closed |
| SEC-REVOKE-04 | XFAIL F1 | after removal, no realtime events from the conversation |
| SEC-REVOKE-05 | XFAIL F1 | a member added later reads the complete history |
| RT-DEDUP-01 | hypothesis N3 (may be INCONCLUSIVE) | two updates in one second still deliver `record.removed` |
| SEC-ACL-01 | XFAIL F4 | an ACL with only `write` is not readable by others |
| SEC-ACL-02 | XFAIL F4 | `read: null` is not readable by others |
| SEC-ACL-03 | XFAIL F4 | only `field_access` is not readable by others |
| SEC-ACL-04 | XFAIL F4 | updating a private record's ACL to `null` keeps it private |
| SEC-ACL-05 | PASS (to be established) | malformed ACL input fails closed |
| SEC-ACL-06 | PASS | an explicit `read.public: true` grant is readable by others |
| SEC-PUBKEY-01 | XFAIL N1 | a public key never sees the owner id or ACL |
| SEC-ORACLE-01 | XFAIL F6 | an invalid update answers the same for unreadable and missing records |
| SEC-ORACLE-02 | XFAIL F6 | a relation to an unreadable record answers the same as to a missing one |
| SEC-ORACLE-03 | XFAIL F6 | a relation to an existing app user answers the same as to a missing one |
| SEC-ORACLE-04 | PASS | get and delete answer the same for unreadable and missing records |
| SEC-RATE-01 | XFAIL F5 (may be INCONCLUSIVE) | one user exhausting their budget does not throttle another |
| SEC-RATE-02 | hypothesis F5 | unauthenticated requests do not consume the app's budget |

## How responses are interpreted

**Rule:** a response counts as evidence only when its status is in the endpoint's expected list.

| Situation | Classification |
|---|---|
| Expected success (`201`/`200`) where the target forbids it | the vulnerability reproduced: XFAIL (or FAIL for a case expected to be secure) |
| Expected refusal (`403`/`404`, or a `422` whose errors name the field under test) | protection verified: PASS (or XPASS for a documented vulnerability) |
| Any other status: `401` on an authenticated call, `429` left after pacing retries, `5xx`, a `422` about another field, a refusal that was nonetheless persisted | **ERROR, classified FAIL.** It is never XFAIL, XPASS or PASS. |

**Controls and preconditions before every security comparison:**
- **Valid sessions:** `/auth/me` answers 200 with the expected id.
- **Real targets:** the target record exists and a member can read it, so a 404 for the
  attacker is about access, not a wrong path.
- **Missing ids:** a "missing" id is really missing.
- **Valid request shape:** a request of the same shape succeeds for a legitimate caller.
- **ACL baselines:** another user cannot read an explicitly private record and can read one
  shared with them.
- **Rate limits:** each user is unthrottled before the rate tests. A 429 counts only with
  Core's `RATE_LIMIT` code.

**Writes:** unexpected successful writes are checked for their persisted effect. A refused
write that was stored anyway is an ERROR.

## Qualification against Core 1.1.2

**Target:** CI pins Mozia Core release **v1.1.2** = `e514efc` (`.circleci/continue.yml` `core_sha`).
It is the RC3 commit itself, qualified by Examples CircleCI workflow 41103b86-ba0f-4fba-80ec-c2be40ea47bd.

**Expected classifications against 1.1.2:** 29 secure, 6 known residual vulnerabilities, 0 hypotheses.
The change from 1.1.1: **SEC-ORACLE-03** (app-user relation oracle) is secure, because Core 1.1.2 (A.4)
answers a relation to an app user the caller may not name exactly like a missing user. **F1 and F2
still reproduce** (SEC-SENDER-01/02, SEC-REVOKE-02..05): the Secure Chat gate stays CLOSED.

## Qualification against Core 1.1.1 (previous release)

**Target:** CI pins Mozia Core release **v1.1.1** = `ce323e4` (`.circleci/continue.yml` `core_sha`).
It was qualified first as RC2 `1b0e3b1`, which has identical runtime content. The job log prints
`mozia-core at <sha>`.

**Expected classifications against 1.1.1:** 28 secure, 7 known residual vulnerabilities, 0 hypotheses.

| Expected now SECURE (fixed in 1.1.1) | Still a known vulnerability (XFAIL) |
|---|---|
| SEC-ACL-01..04 (F4), SEC-RATE-01/02 (F5), RT-DEDUP-01 (N3), SEC-ORACLE-01/02 (F6), SEC-INJECT-01 (F6 relation readability), SEC-PUBKEY-01 (N1) | SEC-SENDER-01/02 (F2), SEC-REVOKE-02..05 (F1), SEC-ORACLE-03 (app-user relation oracle) |

**SEC-PUBKEY-01 fixture.** Since F4, an app user can no longer create a record without a `read`
grant. So the fixture is built in two steps:
1. Alice creates the record (`created_by` = Alice).
2. The CHAT app's **server key** replaces its ACL with a write-only ACL. Key writes are not subject to F4.

The case then checks, in order:
- **privileged control:** the server key sees `created_by` and the ACL;
- **reachability:** the public key can actually read the record and its data, so the N1 projection really runs;
- **single read:** neither the owner id, the ACL nor `is_owner` comes back;
- **listing:** the same holds for the listing.

**Where the server key lives.** It is written by `provision.mjs` to `backend/.generated/chat-server.env`
(0600, git-ignored), separate from the public `chat.env`. Only this fixture's setup and control
use it.

**Rate limits.** The rate-limit cases run against the candidate's **default** limits: CI sets none,
so they are 120 per principal, a 6000 app ceiling and 60 per address unauthenticated. The evidence
records the `X-RateLimit-Limit` headers actually observed.

## Running

**CI only.** The examples' policy is that automated tests run on CircleCI, never on a
developer Mac ([docs/CI.md](../../docs/CI.md)).
- **Trigger:** changing `backend/chat/`, `backend/package*.json` or `scripts/ci/` selects
  it, behind the `approve-core-integration` approval.
- **Inputs:** the suite reads `backend/.generated/chat.env` (git-ignored, mode 0600: app ids,
  **public** client keys, collection ids) and `MOZIA_REVERB_*` from `scripts/ci/with-core.sh`.
- **Server keys:** they set the schemas during provisioning and are never written.
