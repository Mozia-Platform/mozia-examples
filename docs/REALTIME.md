# Realtime: Core v1.1.0 and published SDKs

**CI acceptance:** `backend/realtime/smoke.mjs` runs in the `core-integration` job (see [CI.md](CI.md)) against the pinned Core with PostgreSQL 16, Reverb and a database queue worker. Its cases and first run (Core v1.1.0) are in the "CI smoke" section at the end. It later passed 8/8 against Core 1.1.1 RC2 (`1b0e3b1`, the same runtime code as the v1.1.1 release); the run on the v1.1.1 pin itself skipped it because no realtime path changed.

> **Researched against Core v1.1.0 (`d0b4a8c`).** The examples now pin v1.1.2 (`e514efc`); this
> page was not re-researched for 1.1.2. Line references below are to v1.1.0. What 1.1.1 changes here:
> - **§1.7(1) fixed:** the realtime snapshot now carries `created_by`, so a creator is
>   recognised in realtime as over REST.
> - **§1.7(2) fixed (N3):** each write has its own event id; two updates in the same second are
>   two events, and the de-duplication window is 300 s.
> - **§1.7(5) changed (F5):** requests are counted per app user or key (120 per minute by
>   default) under an app-wide ceiling (6000 per minute), not 120 per app.
> - **Delivery re-checks the record as it is now** (N3): a subscriber who lost access since
>   the write receives `record.removed`, never the old content.
> - **§5.1 write isolation (F6):** an app user can no longer relate a message to a
>   conversation they cannot read; a member who can read it can still post (F3 remainder).
> - **Unchanged:** §1.7(3) and (4), at most once, no replay, `created_by` hidden from other
>   readers, no membership-derived ACL. See [CHAT_PLAN.md](CHAT_PLAN.md) "Security status".

Read-only research, 2026-11-28. Path prefixes are the same as in [TEMPLATES.md](TEMPLATES.md) (`CORE/` = Core `d0b4a8c`, `JS/`, `RN/`, `FL/`, `IOS/`, `AND/`).
**VERIFIED** = read in the source at the cited line. **INFERRED** = follows from the cited code but was not exercised. **PROPOSED** = recommendation only.

Realtime is **Beta and conditional**: best effort, at most once, no buffering and no replay (`CORE/docs/operations/FEATURE_AVAILABILITY.md:23,30-54`).

---

## 1. How Core realtime works, end to end (VERIFIED unless marked)

### 1.1 Preconditions
- **Transport:** a Pusher-protocol driver (`reverb`, `pusher` or `ably`) with credentials. With the `null` or `log` driver, a missing key/secret/app_id, or `MOZIA_REALTIME_ENABLED=false`, realtime is unavailable (`CORE/app/Support/Realtime/RealtimeAvailability.php:29-93`; `config/mozia.php:81-100`).
- **Worker:** jobs run on connection `queue.realtime_connection` (default `QUEUE_CONNECTION`, else `redis`) and queue `realtime` (`config/queue.php:18-31`; `BroadcastRealtimeEventJob.php:46-47`). Without a worker, writes succeed and nothing is delivered.
- **Subscription registry:** stored in the Laravel cache under `mozia:realtime:*` (`RealtimeSubscriptionManager.php:9-23`).

### 1.2 Endpoints (all `POST`, under `/api/apps/{app}`, middleware `mozia.app-auth, throttle:sdk, mozia.quota, mozia.scope, mozia.log-request`; `CORE/routes/platform.php:20-31`)

| Endpoint | Body / headers | Behaviour |
|---|---|---|
| `/realtime/subscribe` | `{collection: <name>, where?, order?}`; `X-Connection-Id` | Without a transport: 503 `REALTIME_UNAVAILABLE`, before anything is created (`RealtimeController.php:48-61`). Collection unknown, or not readable by this principal: **404**, the same answer for both (`:65-90`). The connection may not mix principals (403, `:95-97`). More than 50 subscriptions per connection: 429 `RATE_LIMIT` (`:99-110`). Success: 201 `{subscription_id, channel: "private-realtime.<48-char token>", collection}` (`:128-149`; token `RealtimeSubscriptionManager.php:157-160`). |
| `/broadcasting/auth` | Pusher form `socket_id`, `channel_name`; `X-Connection-Id` | Looks up the subscription by channel token. Requires the same app, the same connection id (`hash_equals`), the same credential, and a credential that is still valid. Otherwise 403 `FORBIDDEN`, and an invalid credential's subscription is removed (`BroadcastAuthController.php:24-44`). Returns `{auth: key:hex(hmac_sha256(socket_id:channel))}` (`:60-72`). |
| `/realtime/heartbeat` | `X-Connection-Id` | Refreshes the 120 s TTL. Returns `{active:false}` when the connection's subscriptions are already gone (`RealtimeController.php:189-204`; `RealtimeSubscriptionManager.php:312-368`). |
| `/realtime/unsubscribe` | `{collection, subscription_id}` | 404 when the subscription is not this credential's (`RealtimeController.php:155-181`). |
| `/realtime/disconnect` | `X-Connection-Id` | Removes every subscription on the connection (`:211-223`). |

`routes/channels.php:1-25` is deliberately empty: there are no `Broadcast::channel()` callbacks.

### 1.3 Credentials accepted
`mozia.app-auth` checks, in order: `X-Mozia-Session-Token` (app-user session), then `X-Mozia-App-Key` / `X-Mozia-Api-Key`, then Sanctum (dashboard user) (`AuthenticateAppUser.php:46-78`). A session token **wins** over an app key sent in the same request. Realtime binds each subscription to one of three credential references: `app_session`, `app_key` or `dashboard_user` (`RealtimeCredentialReference.php:12-56`).

| Credential | Subscribe allowed when | Records delivered |
|---|---|---|
| App-user session | the collection has `app_user_permissions.read = true` (`RealtimeController.php:81-83`) | records the user may read under the record ACL (§1.5) |
| Public key (`javascript_key`, `client_key`, `dotnet_key`) | the collection has `public_key_permissions.read` and the key holds `realtime.subscribe` (`RealtimeController.php:87-90`; `RealtimePrincipalResolver.php:37-56`; `AppKeyCapabilityRegistry.php:54-58`) | only records with **no** read ACL, or `read.public: true` (`Record.php:79-87`) |
| Secret / master key | key valid, not revoked, has the capability | all records (master); records without a read ACL (others) |
| Dashboard user | member of the app with `records.read` (`RealtimePrincipalResolver.php:77-95`) | per dashboard ACL (`Record.php:287-299`) |

### 1.4 Write → event pipeline
1. `RecordCreated`, `RecordUpdated` and `RecordDeleted` are fired after each write (`RecordService.php:237,317,356-358`) and handled by `RealtimeEventBroadcaster` (`AppServiceProvider.php:170-172`).
2. Without a transport, nothing is queued. Otherwise `BroadcastRealtimeEventJob` is dispatched `DB::afterCommit` with a snapshot `{id, collection_id, data, acl, created_at, updated_at}` and, for updates, the previous snapshot (`RealtimeEventBroadcaster.php:33-83`). If the dispatch fails, the failure is logged and the write still succeeds.
3. The job (`BroadcastRealtimeEventJob.php:50-118`):
   - loads the collection's subscriptions, pruning any whose connection index expired (`RealtimeSubscriptionManager.php:130-150,425-454`);
   - drops the event when its id `app:collection:type:record_id:updated_at` was already seen within `event_dedup_ttl` (5 s) (`:59,277-291`; `config/mozia.php:98`);
   - **re-reads** the collection's `app_user_permissions` and `public_key_permissions` (`:65-70`);
   - **re-resolves every subscriber's credential from the database** (session active, key not revoked); an invalid one is removed from the registry (`:79-86`; `RealtimePrincipalResolver.php:22-95`);
   - per recipient: checks the collection gate, the hidden-field query guard, the query match and the record ACL, then sends the field-filtered data (`:161-214`).
4. Each recipient gets its own `ShouldBroadcastNow` event on `private-realtime.<token>` (`RealtimeRecordEvent.php:18-54`). A transport failure (cURL 6/7/28/35/52/56) drops the event for the remaining recipients with no retry (`:103-116,271-275`).

### 1.5 Event names and payload (VERIFIED)
Pusher event name = `type` (`RealtimeRecordEvent.php:40-43`). The payload is `{subscription_id, type, collection_id, record:{id, data, created_at, updated_at}, timestamp}` (`BroadcastRealtimeEventJob.php:199-214`; `RealtimeRecordEvent.php:48-54`).

| `type` | When | `record` |
|---|---|---|
| `record.created` | create; **or** an update that makes a record newly visible/matching for this subscriber | full filtered data |
| `record.updated` | update, visible before and after | full filtered data (whole record, not a diff) |
| `record.deleted` | delete of a visible record | full filtered data of the deleted record |
| `record.removed` | update that makes a record invisible or non-matching for this subscriber | `{id}` only (`:217-225`) |

There is no event id, no sequence number and no version. `timestamp` is the emission time (`:212`), not the write time. The payload never contains `acl` or `created_by`.

### 1.6 Revocation, confidentiality, isolation (VERIFIED)
- **Revoked session/key:** `AppSessionService::revoke` and `revokeAllForAppUser` call `removeByCredential` (`Modules/Apps/app/Services/AppSessionService.php:71-104`). Logout calls `revoke` (`AppAuthService.php:88-108`); a password reset revokes all sessions (`:153`). Key revocation does the same (`AppKeyService.php:154-163`). Independently, every delivery re-resolves the credential (§1.4), so an expired session stops receiving even without a revoke. The socket stays joined to the channel until the client notices (its next heartbeat gets 401), but nothing more is sent to it.
- **Confidentiality:** data is filtered per recipient with `getFilteredDataForPrincipal` (`Record.php:433-436`). A subscription whose `where` references a field hidden from the recipient receives nothing, so the filter cannot be used as an oracle (`BroadcastRealtimeEventJob.php:180-183`). Field hiding applies to app users and dashboard users. Keys see all fields (`Record.php:386-394`), as over REST. Reverb client events are disabled, so clients cannot inject forged events (`config/reverb.php:121-136`).
- **Cross-app:** the collection is looked up with `app_id` (`RealtimeController.php:65-68`); channel auth requires `subscription.appId === route app` (`BroadcastAuthController.php:35`); the credential is resolved against the subscription's app (`RealtimePrincipalResolver.php:39-43,60-66`); another app's session gets 401 at middleware (`AuthenticateAppUser.php:154-160`).
- **Cross-user:** channel tokens are 48 random characters. Auth requires the subscribing credential and connection id (`BroadcastAuthController.php:35-38`). A connection id cannot be reused by another principal (`RealtimeController.php:95-97`; `RealtimeSubscriptionManager.php:218-232`).

### 1.7 Core-side defects and risks (INFERRED from code; not exercised)
1. **Creator not recognised in realtime.** The snapshot omits `created_by` (`RealtimeEventBroadcaster.php:48-55`; `BroadcastRealtimeEventJob.php:296-309`), and `canPrincipalRead` grants the creator through `created_by` (`Record.php:89-92`). A creator whose record ACL does not list themselves in `read.app_users` reads the record over REST but gets **no** realtime events for it. Default ACLs list the creator, so the default case works.
2. **Fast successive updates may be swallowed.** `records.updated_at` is `timestamp(0)` (`database/migrations/2026_02_14_000007_partition_records_table.php:37-39`), so two updates to the same record within one second share an event id. The second one is dropped by the 5 s dedup (`BroadcastRealtimeEventJob.php:277-291`).
3. **Registry lost updates.** `subscribe()` reads, modifies and writes one cache array per collection with no lock (`RealtimeSubscriptionManager.php:33-41`). Concurrent subscribes to the same collection can drop a subscription. The client then receives nothing, and its heartbeat still reports `active` while the connection index exists.
4. **Fan-out cost.** Every event loops over every subscription on the collection, re-resolving credentials with database queries (`BroadcastRealtimeEventJob.php:79-117`). A warning fires above 10,000 subscriptions (`RealtimeSubscriptionManager.php:26,135-142`).
5. **Shared rate limit.** Subscribe, auth and heartbeat count against `throttle:sdk`, 120 req/min **per app** across all users (`AppServiceProvider.php:144-151`). With one heartbeat per minute per subscription, about 100 concurrent subscriptions consume the app's whole default budget.
6. Reverb's default `max_connections` is 1000 (`config/reverb.php:117`). Four of the five SDKs open one socket per subscription (§2).

---

## 2. Per published SDK (VERIFIED)

| | js 0.3.0 | rn 0.2.0 | flutter 1.0.0 | ios 1.0.0 | android 1.0.0 |
|---|---|---|---|---|---|
| Subscribe API | `mozia.livequery.subscribe(appId, collectionName, {where, order}, {onEnter, onUpdate, onLeave, onError, onReady})` → `Promise<() => Promise<void>>` (`JS/index.js:416-544,562-570`; `JS/index.d.ts:322-363`) | `useLiveQueryState(appId, collection, {where, order, onEnter, onUpdate, onLeave, onError})` → `{records, error, status}`; `useLiveQuery` → `records` (`RN/src/useLiveQuery.ts:84-215`); plus the inherited JS method | `mozia.livequery.subscribe(appId, collection, where:, order:, onEnter:, onUpdate:, onLeave:, onConnected:, onSubscribed:, onDisconnected:, onError:)` → `MoziaLiveQuerySubscription{stream, unsubscribe()}` (`FL/live_query.dart:79-98,132-172`) | `mozia.livequerySubscribe(appId:collection:query:callbacks:)` with `LiveQueryCallbacks(onEnter,onUpdate,onLeave,onEvent,onError,onReady)` → stop closure (`IOS/Mozia.swift:37-45`; `IOS/LiveQuery.swift:56-93,164-207`) | `mozia.livequery.subscribe(appId, collection, where, order, listener: LiveQueryListener{onReady,onEvent,onError})` → `LiveQuerySubscription` (`AND/LiveQuery.kt:79-95,131-145`) |
| Transport | pusher-js ^8.4 (`js030/package/package.json:49-51`), one Pusher instance per subscription; `X-Connection-Id` = own UUID (`:419,545-551`) | the JS SDK | own WebSocket client, **one shared socket per (config, appId)** (`FL/live_query.dart:123-158,945-955`) | `URLSessionWebSocketTask`, one socket per subscription; `X-Connection-Id` = Pusher `socket_id` (`IOS/LiveQuery.swift:147-151,221-250`) | OkHttp, **one socket per subscription** (`AND/LiveQuery.kt:127-128`) |
| Events | created/updated → onEnter/onUpdate; deleted **and** removed → onLeave (no way to tell them apart) (`JS/index.js:458-469`) | same; also maintains a `records` list | stream carries `type`; deleted/removed → onLeave (`FL/live_query.dart:470-493`) | `onEvent` carries the type; deleted/removed → onLeave (`IOS/LiveQuery.swift:546-563`) | `onEvent(LiveQueryEvent{type: CREATED/UPDATED/DELETED/REMOVED})` (`AND/LiveQuery.kt:45-72`) |
| Heartbeat | every 60 s, per subscription (`JS/index.js:498-529`) | JS | 60 s per connection (`FL/realtime_timing.dart:7`; `live_query.dart:504-545`) | 60 s, plus a Pusher ping keepalive (`IOS/LiveQuery.swift:252-263,628-670`) | 60 s, plus ping/pong watchdog (`AND/MoziaConfig.kt:48-58`; `LiveQuery.kt:407-462`) |
| Auto-reconnect | yes (pusher-js). It re-authorises the **same** server subscription; `onReady` fires again (`JS/index.d.ts:297-302`) | yes (JS). Status returns to `subscribed` **only** after `REALTIME_TRANSPORT_UNAVAILABLE` (`RN/src/useLiveQuery.ts:23-24,108-121,158-162`) | yes, backoff 1→30 s, re-registers **new** server subscriptions (`FL/live_query.dart:748-777,633-746`) | yes, backoff 1,2,4…30 s, new socket and new registration (`IOS/LiveQuery.swift:262-263,572-600`) | yes, backoff 1 s doubling to 30 s, new socket and new registration (`AND/LiveQuery.kt:248-293`) |
| Server expiry (`active:false`) | `REALTIME_SUBSCRIPTION_EXPIRED`, **permanent**: the app must subscribe again (`JS/index.js:507-519`) | error state until remount or param change | auto-restores, reports `REALTIME_SUBSCRIPTION_EXPIRED` (`FL/live_query.dart:520-537`) | re-registers on the live socket (`IOS/LiveQuery.swift:636-643`) | reports `REALTIME_SUBSCRIPTION_EXPIRED`, then reconnects (`AND/LiveQuery.kt:437-446`) |
| Missed-event recovery | none (no replay); `onReady` marks the rejoin | none; hook clears `records` only on (re)subscribe (`:112`) | none; `onSubscribed` after restore (`:735-738`) | none; `onReady` after recovery | none; `onReady` after recovery |
| Duplicate handling | none | **none:** `onEnter` appends without an id check (`RN/src/useLiveQuery.ts:141-145`) | none | none | none |
| Logout / revoked session | no hook into `auth.logout`. The next heartbeat gets 401 → `onError(UNAUTHENTICATED)` + disconnect (`JS/index.js:520-527`) | JS behaviour → status `error` | 401/403 → closes every stream on that connection (`FL/live_query_errors.dart:13-15`; `FL/live_query.dart:817-842`) | 401/403/404/422 permanent → closed (`IOS/LiveQuery.swift:606-626`) | heartbeat 401/403 → `Fatal`, state CLOSED (`AND/LiveQuery.kt:416-420,447-449`) |
| Client error codes | `REALTIME_NOT_CONFIGURED`, `REALTIME_CLIENT_UNAVAILABLE`, `REALTIME_TRANSPORT_UNAVAILABLE`, `REALTIME_SUBSCRIPTION_EXPIRED`, `UNAUTHENTICATED`, `FORBIDDEN`, plus server `REALTIME_UNAVAILABLE`/404 (`JS/index.js:380-414,471-519`) | JS + 404 hint text (`:59-76`) | `REALTIME_NOT_CONFIGURED`, `REALTIME_TRANSPORT_UNAVAILABLE`, `REALTIME_TRANSPORT_ERROR`, `REALTIME_TIMEOUT`, `REALTIME_SUBSCRIPTION_EXPIRED`, server codes (`FL/live_query.dart:105-115`) | `REALTIME_NOT_CONFIGURED`, `REALTIME_TRANSPORT_UNAVAILABLE`, `REALTIME_UNAVAILABLE`, `REALTIME_PROTOCOL_ERROR`, `UNAUTHENTICATED`/`FORBIDDEN`/`NOT_FOUND` (`IOS/LiveQuery.swift:67-74,161-163`) | `REALTIME_NOT_CONFIGURED`, `REALTIME_UNAVAILABLE`, `FORBIDDEN`/`UNAUTHENTICATED`/`NOT_FOUND`, `REALTIME_TRANSPORT_UNAVAILABLE`, `REALTIME_SUBSCRIPTION_EXPIRED` (`AND/LiveQuery.kt:101-113`) |

SDK quirks (INFERRED):
- **JS:** heartbeat network failures reach `onError` as `NETWORK_ERROR` every minute (`JS/index.js:520-527`).
- **RN:** any non-`REALTIME_TRANSPORT_UNAVAILABLE` error, including a transient heartbeat `NETWORK_ERROR`, sets `recoverable=false`, and later `onReady` calls are then ignored. The hook stays in `error` until remount even though events keep arriving (`RN/src/useLiveQuery.ts:118-121,158-162`).
- **RN:** an `onUpdate` for a record not already in `records` is dropped (`:146-150`). The hook starts empty, and the app must seed it with `records.query` (`:78-83`).
- **Android:** treats 503 `REALTIME_UNAVAILABLE` as permanent (`AND/LiveQuery.kt:370-380`). iOS retries it (`IOS/LiveQuery.swift:72`).

---

## 3. Scenario table

S = Supported by SDK/Core · A = App responsibility · N = Not supported.

| Scenario | Core | js | rn | flutter | ios | android | Evidence |
|---|---|---|---|---|---|---|---|
| Subscribe | S (Beta; 503 without transport) | S | S | S | S | S | §1.2, §2 row 1 |
| Receive created/updated/deleted | S (+`removed`) | S (deleted=removed) | S | S | S | S | §1.5; §2 row 3 |
| Multiple authenticated users | S: per-recipient ACL and field filtering | S | S | S | S | S | `BroadcastRealtimeEventJob.php:79-101,161-214` |
| Unauthorized subscription denial | S: 404 for a closed or missing collection; 403 at channel auth | S (rejects / `onError`) | S (`error` state) | S | S | S | `RealtimeController.php:65-97`; `BroadcastAuthController.php:28-44` |
| Cross-app isolation | S | S | S | S | S | S | §1.6 |
| Cross-user isolation | S (record ACL per delivery; channel bound to credential) | S | S | S | S | S | §1.6; see §1.7(1) creator caveat |
| Reconnection | S (subscription survives while heartbeats continue, TTL 120 s) | S (same subscription); expiry = A | S for transport; other errors = A (remount) | S (re-register) | S | S | §2 rows 5-6 |
| Missed-event recovery via authoritative query | N (no replay, no sequence) | A | A | A | A | A | `FEATURE_AVAILABILITY.md:44-50`. Re-query on `onReady`/`onSubscribed` with `where: {updated_at: {$gt: lastSeen}}` (`RecordQueryBuilder.php:14,417-423`). **Deletes cannot be found by query** (soft-deleted rows are not exposed; `Record.php:10,19`), so use tombstones or a full reload. |
| Duplicate-event handling | partial: server dedup of an identical event id within 5 s | A | A (RN appends duplicates) | A | A | A | `BroadcastRealtimeEventJob.php:277-291`; `RN/src/useLiveQuery.ts:141-145`. Upsert by `record.id` and compare `updated_at`. |
| Logout / revoked session | S: subscriptions removed and per-delivery re-auth | A to unsubscribe on logout; detected at next heartbeat (≤ 60 s) | same as JS | S (closes streams on 401/403) | S | S | §1.6; §2 row 8 |
| Payload confidentiality | S: filtered data, no `acl`/`created_by`, hidden-field query guard | S | S | S | S | S | §1.6 |

---

## 4. Ordering and consistency notes (INFERRED)
- Events are emitted after commit, one job per write. With more than one realtime worker, events can arrive out of order. Payloads have no version, so apply an event only when its `record.updated_at` is not older than the copy you hold. Second precision makes that comparison coarse (§1.7(2)).
- Subscribe first, then run the initial query, then merge by id. This closes the gap between the two calls, but the merge must tolerate duplicates.

---

## 5. Chat feasibility on Core v1.1.0

### 5.1 Modelling with record ACLs (VERIFIED primitives)
- **Conversation record:** `acl.read.app_users = [member ids]`, `acl.write.app_users = [creator]` (or all members). ACL lists of app users are supported (`Record.php:73-128,140-161`; `StoreRecordRequest.php:28-41`).
- **Add a member later:** yes, but **only the conversation's creator** can update the ACL (`RecordAuthorizationService.php:157-164`; `RecordController.php:271-274`). Members cannot add others or remove themselves. The new member receives `record.created` for the conversation, because an update that makes a record newly visible is sent as created (`BroadcastRealtimeEventJob.php:143-145`). A removed member gets `record.removed` (`:139-141`).
- **Messages:** each message must carry its own `acl.read.app_users` = members **at send time**. ACLs are per record with no inheritance, and only the sender (creator) can change a message's ACL. So:
  - a member added later **cannot read earlier messages** unless every sender rewrites their messages' ACLs;
  - a removed member **keeps read access** to earlier messages.
  - → **Core change needed** for membership-based access (an ACL that points at a conversation or membership record).
- **Subscribe and receive only own conversations:** **read side only.** Subscribe to `messages` (optionally `where: {conversation_id: {$in: [...]}}`). Each delivery is checked against the message ACL for that recipient, so a member never receives messages outside their ACL (`BroadcastRealtimeEventJob.php:161-196`). The collection needs `app_user_permissions.read` (and `.create` to send).
- **Write isolation (baseline v1.1.x): NOT enforced — RESOLVED on Core >= 1.7.0 with `access_policy`.** On the v1.1.x baseline, any app user with `create` on `messages` could post into any conversation and grant its members read access: a relation was checked for existence only, not for the caller's access to the target (`RecordSchemaValidator.php:182-217`), and ACL user ids were only type-checked, so members received the injected message live (finding F3, mozia-core#28). On Core >= 1.7.0, a `messages` collection provisioned with the parent-derived `access_policy` (ADR 0001) refuses a non-member's create like a missing parent and rejects a client-chosen read ACL — see [CHAT_PLAN.md](CHAT_PLAN.md) and [backend/chat/SECURE_CHAT_1.7.0.md](../backend/chat/SECURE_CHAT_1.7.0.md). Runtime test: `SEC-INJECT-01` in `backend/chat/security.mjs` (asserts the secure behaviour; PASS on v1.7.0).
- **Discovering member ids:** there is no app-user directory for app users (only `/auth/me`; app-user routes are server-side: `Modules/Apps/routes/api.php:64-100`). Use a `profiles` collection where each user publishes their own id and display name (self-asserted), or a relation field to `app_users` with `?include=`, which returns `{id, name}` only (`RecordRelationResolver.php:285-323`). No SDK exposes `include` (matrix §2).
- **Sender authenticity:** **not verifiable by recipients.** `created_by` is hidden from non-creators (`RecordResource.php:57-68,116-130`), so `data.sender_id` is client-asserted and can be spoofed. → **Core change** (server-stamped author field, or expose `created_by` to readers).
- **Scale limits:** 120 req/min per app (sends, reads, heartbeats, subscribes) and one socket per subscription on 4 of 5 SDKs (§1.7(5,6)).

### 5.2 Feature-by-feature

| Feature | Verdict | How / why |
|---|---|---|
| Text messages, live | Delivery works; **not secure** on v1.1.0 | §5.1; Beta, at most once. Re-query on reconnect. Membership is not enforced on writes, the sender is not verifiable, and removal does not revoke history: [CHAT_PLAN.md](CHAT_PLAN.md) "Security status". |
| Typing indicators | Feasible only at very small scale; Core change for a real one | No client events or presence channels (`config/reverb.php:121-136`; `RealtimeSubscriptionManager.php:164`). Emulate with one `typing` record per (user, conversation) that the user patches. Each keystroke burst costs an HTTP write and a queued broadcast against the 120/min app budget, and fast updates within 1 s may be deduplicated away (§1.7(2)). |
| Presence (online/offline) | Core change | No presence channels. A `last_seen` record updated periodically gives "recently active" only, and it costs more requests. |
| Read receipts / unread counts | Feasible | One `receipt` record per (user, conversation) with `last_read_message_id`, readable by members. Unread count = `records.query` on messages with `id $gt last_read` and `includeTotal`; the total is ACL-scoped (`RecordService.php:128-155`). |
| Delivery acks | Feasible as app-level records; no transport guarantee | Realtime is at most once. Clients could write ack records, but that doubles the writes. True delivery semantics need a Core change. |
| Attachments | Feasible with caveats | Upload with `acl.read.app_users = members` (JS/RN/Flutter only; **iOS and Android uploads have no ACL parameter**, so their files are uploader-only: `IOS/Files.swift:30`, `AND/Files.kt:42-71`). The ACL cannot be updated later (no update route), so new members cannot read old attachments. Shared files are missing from the recipient's file list (`FileService.php:52-57`); fetch them by id from the message. Max 50 MB. |
| Offline sync | Feasible app-side for creates and updates; deletes need tombstones | No SDK offline cache or sync API. Pull with `where: {updated_at: {$gt: cursor}}` + cursor pagination. Hard deletes are invisible (soft-deleted rows are not exposed), so use `deleted: true` fields instead of DELETE. |
| Push for new messages | Not available | Push is disabled (501), Cloud Code is disabled (matrix §2). |

### 5.3 Minimum Core changes for a credible chat example (PROPOSED)
1. A server-stamped, reader-visible author (`created_by` or `author_app_user_id`).
2. Membership-derived ACL (records inherit read access from a parent or membership record), or server-side hooks to fan out ACL changes.
3. Fix §1.7(1) (include `created_by` in the realtime snapshot), §1.7(2) (sub-second or version-based event id) and §1.7(3) (atomic registry updates).
4. A per-user or per-session rate limit instead of only per-app; one socket carrying many subscriptions in the JS, iOS and Android SDKs.
5. Presence and typing: allow `presence-` channels authorised against conversation membership, or whispers on authorised private channels.

---

## CI smoke (`backend/realtime/smoke.mjs`)

**First real run:** CircleCI pipeline #1, job 6, 2026-11-28. Real Core v1.1.0, PostgreSQL 16,
Reverb and a database queue worker; **7/8 passed**.

| Case | Expectation | First run | Note |
|---|---|---|---|
| Two users subscribe to `tasks` | both channels become ready | **pass** | |
| The owner receives created, updated and deleted for an owner-scoped record (no ACL) | events arrive | **pass** | **Refutes** the suspected creator defect in §1.7(1) for this case |
| The owner receives created for a record whose ACL names them | event arrives | **pass** | control case |
| Each event arrives once | no duplicates | **pass** | now uses a marker-event barrier instead of a sleep |
| Another user receives nothing | per-recipient ACL | **pass** | |
| A public key without a session can't subscribe | 401, 403 or 404 | **pass** | |
| Events missed while unsubscribed | not replayed; an authoritative query finds the record | **fail** in run 1, **test bug**, rewritten | see below |
| After logout, the revoked session receives nothing | per-delivery re-authorization | **pass** | now uses a live-session barrier instead of a sleep |

**Why run 1 failed (confirmed from the code; not a Core defect):**
- **Recipients are resolved when the worker runs, not at write time.** `RealtimeEventBroadcaster` queues `BroadcastRealtimeEventJob` after the commit, with a snapshot taken at write time. On the database queue, the worker polls every second. `BroadcastRealtimeEventJob::handle()` then reads the collection's subscriptions **as they exist when it runs**.
- **What the test did:** it unsubscribed, created a record and resubscribed within about a second. The job ran after the new subscription existed, so Core correctly delivered the in-flight event to it.
- **That's late delivery, not replay:** nothing is stored or resent, and the SDK had already removed the old subscription on the server.
- **What clients should expect:** a subscription can receive events for writes made just before it existed, while those events are still queued. Upsert by `record.id`.

**The rewritten test is deterministic:**
1. An observer session (a second session of the same user) stays subscribed.
2. The primary unsubscribes; a record is created.
3. **Barrier:** the observer must receive the event, which proves the worker broadcast it.
4. Only then does the primary resubscribe.
5. A **marker** record is created; the primary must receive it, which proves the new subscription is live. With one FIFO worker, a replay of the earlier event would have arrived before the marker.
6. **Assert:** the earlier event was never delivered to the new subscription, and an authoritative query returns the record.

No sleep serves as proof; only bounded timeouts remain.
