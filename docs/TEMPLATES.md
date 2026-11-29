# Template and capability matrix: Mozia Core v1.1.0 

Read-only research, 2026-11-28. Nothing was built, run or requested over HTTP.

> **Researched against Core v1.1.0.** The examples now pin Core **v1.1.2** (`e514efc`); this
> document was not re-researched for 1.1.2. All
> `CORE/` evidence and line numbers below are from v1.1.0 (`d0b4a8c`) and were not re-numbered.
> What 1.1.1 changes for this document (statements that became false are corrected inline and
> marked "1.1.1"):
> - **Owner-default ACL (F4): unchanged in effect.** An app-user create with no ACL is still
>   owner-only. New: an app-user ACL that names no reader gets the owner read grant, and an
>   app-user update to `acl: null` or an ACL without `read` answers `422`. So app users can no
>   longer create a record that public keys or non-master server keys can read.
> - **Rate limits (F5):** counted per app user or key, 120 per minute by default, under an
>   app-wide ceiling of 6000 per minute; failed authentication is counted per IP, 60 per
>   minute. The "120 req/min per app" row below described v1.1.0.
> - **Author identity: still hidden.** `created_by` and `acl` go to the creator, secret and
>   master keys and managing dashboard members only; since N1 never to public keys. Readers
>   cannot verify an author.
> - **Field ACL and public keys (N4):** a public key no longer sees fields hidden from anyone.
> - **Relation readability (F6):** an app user cannot point a relation at a record they cannot
>   read (refused like a missing record); relations to `app_users` keep the existence check.
> - **`on_delete`: still not enforced** in 1.1.1.
> - **Required fields (mozia-core#26):** fixed; `null`, `""` and whitespace are refused on create.
> - **Search:** pages are cut before the ACL filter, so short pages can reveal hidden matches,
>   and the route has no SDK rate limit (see Core `docs/operations/FEATURE_AVAILABILITY.md`,
>   "Known limitations in Core 1.1.1").
**VERIFIED** = read in the source at the cited line. **INFERRED** = follows from the cited code but was not exercised. **PROPOSED** = a recommendation, not existing behaviour.

## Sources and path prefixes

| Prefix | Source | Version |
|---|---|---|
| `CORE/` | Mozia-Platform/mozia-core | v1.1.0, commit `d0b4a8c` |
| `CLI/` | Mozia-Platform/mozia-cli | 0.2.0 (published) |
| `JS/` | npm `@mozia/js` dist | 0.3.0 |
| `RN/` | npm `@mozia/react-native` | 0.2.0 |
| `FL/` | pub.dev `mozia_flutter` (`lib/src/`) | 1.0.0 |
| `IOS/` | Mozia-Platform/mozia-ios `Sources/Mozia/` | tag 1.0.0 |
| `AND/` | Maven Central `mozia-android` sources jar | 1.0.0 |
| `DOCS/` | Mozia-Platform/mozia-docs `docs/` | launch branch |
| `WEB` | Mozia-Platform/mozia-website `examples` page | launch branch |


---

## 1. App templates (`blank | blog | chat | ecommerce | social`)

### 1.1 Where the templates are defined (VERIFIED)

The templates are **client-side lists of collection names**. Core has no template endpoint, no schema, no seed data and no permission defaults for them.

- **CLI:** `CLI/src/templates.ts:10-41` defines each template as `{id, name, description, collections: string[]}`. `CLI/src/commands/apps.ts:96-99` calls `POST /apps` with `name`, `description` and optionally `with_server_key`, and no template field. `:118-133` then calls `POST /apps/{id}/collections` once per name, with body `{ name }` **only**.
- **Core Dashboard:** `CORE/Modules/Apps/app/Http/Controllers/AppPageController.php:28-34` passes the same five lists to the Inertia wizard. `CORE/resources/js/pages/apps/create.tsx:152-158` then calls `collectionsApi.create(app.id, { name })` for each name.
- **Core API:** `CORE/Modules/Apps/app/Http/Requests/StoreAppRequest.php` accepts only `name`, `description` and `with_server_key`. There is no `template` key, so Core never receives the template id.
- **Seeds:** `CORE/database/seeders/DatabaseSeeder.php:19-33` creates one dashboard test user in local/testing environments and nothing else. A search for `order_items`, `rooms` and `follows` across `app/ Modules/ database/ config/ routes/` finds nothing beyond `AppPageController.php`.

### 1.2 What a template-created collection gets (VERIFIED)

`CollectionService::create` stores `schema`, `app_user_permissions` and `public_key_permissions` as given, or `null` when absent (`CORE/Modules/Collections/app/Services/CollectionService.php:54-61`). Because the template sends only `name`:

| Property | Value | Consequence | Evidence |
|---|---|---|---|
| `schema` | `null` | No fields, types, required flags, relations or indexes. Any JSON is accepted. | `CollectionService.php:59`; schema keys are optional in `StoreCollectionRequest.php:27-38` |
| `app_user_permissions` | `null` | **Default-deny.** Signed-in app users get 404 on list, read, create, update, delete and realtime subscribe. | `Collection.php:60-68` (`appUserCan` returns false for non-array); `RecordAuthorizationService.php:82-97`; `RealtimeController.php:81-83` |
| `public_key_permissions` | `null` | Public client keys cannot read. | `Collection.php:78-86`; `RecordAuthorizationService.php:136-151` |
| Indexes | none | Expression indexes exist only for fields with `"indexed": true` | `CORE/app/Support/Database/SchemaIndexManager.php:9-13,66-85` |
| Relations | none | Relations exist only as schema fields of type `relation` | `CORE/app/Support/Schema/CollectionSchemaValidator.php:47-80` |
| Seeded records | none | — | §1.1 |

### 1.3 Per template (VERIFIED: names only; everything else is empty)

| Template | Collections created | Schema / required / types | Permissions | Relations | Seed | Indexes |
|---|---|---|---|---|---|---|
| `blank` | none (`templates.ts:11-16`) | — | — | — | — | — |
| `blog` | `posts`, `comments` (`:17-22`) | none | null (server-only) | none | none | none |
| `chat` | `rooms`, `messages`, `members` (`:23-28`) | none | null (server-only) | none | none | none |
| `ecommerce` | `products`, `orders`, `order_items` (`:29-34`) | none | null (server-only) | none | none | none |
| `social` | `profiles`, `posts`, `comments`, `likes`, `follows` (`:35-40`) | none | null (server-only) | none | none | none |

Before any client can use a template app, the operator must (a) define a schema if validation is wanted, and (b) grant `app_user_permissions` per action, plus `public_key_permissions.read` for anonymous reads. `DOCS/examples/chat-app.md:3-15` and `DOCS/examples/blog.md:80` say this. `DOCS/sdks/cli-reference.md:78-90` describes templates as "common collection layouts" and does not say the collections are empty and closed.

**PROPOSED:** either rename the option to describe what it does ("collection names only"), or have the CLI send schema and permission presets. Core already accepts both on `POST /collections` (`StoreCollectionRequest.php:26-57`), so the second option needs no Core change.

---

## 2. Feature capability matrix (Core v1.1.0)

Status: **Available** (served by Core 1.x and covered by its tests per `CORE/docs/operations/FEATURE_AVAILABILITY.md:19-28`), **Beta**, **Disabled** (refused with an error code), **Not included**, **Not available** (no code path). "Reverb+queue" means the feature needs a Pusher-protocol transport plus a worker on the `realtime` queue (`FEATURE_AVAILABILITY.md:32-37`; `CORE/config/queue.php:18-31`).

SDK column legend: ✅ exposed · ⚠️ partial (note) · ❌ not exposed (raw HTTP needed) · ⛔ exposed but always rejects locally with `CLIENT_UNSUPPORTED`.

| Feature | Core v1.1.0 status (evidence) | Reverb+queue? | js 0.3.0 | rn 0.2.0 | flutter 1.0.0 | ios 1.0.0 | android 1.0.0 | Notes |
|---|---|---|---|---|---|---|---|---|
| App-user auth: email signup/login/logout/me | Available (`Modules/Apps/routes/api.php:16-56`) | no | ✅ `JS/index.d.ts:395-415` | ✅ inherits JS (`RN/src/Mozia.ts:1,97`) | ✅ `FL/auth.dart:13-52` | ✅ `IOS/Auth.swift:59-76` | ✅ `AND/Auth.kt:47-56` | Session token takes precedence over app key (`AuthenticateAppUser.php:46-54`). |
| Forgot/reset password, verify email, Google social login | Available (`api.php:25-45`; Google only: `AppAuthService.php:167-174`) | no | ❌ | ❌ | ❌ | ❌ | ❌ | No SDK method names "forgot" or "social" (grep). |
| Records CRUD | Available (`Modules/Records/routes/api.php:6-12`) | no | ✅ `JS/index.d.ts:506-540` | ✅ | ✅ `FL/records.dart:16-119` | ✅ `IOS/Records.swift:14-49` | ✅ `AND/Records.kt:6-59` | Needs per-collection `app_user_permissions` (§1.2). PUT and PATCH both **merge** `data` (`RecordService.php:287-288`). |
| Owner ACL (default) | Available: an app-user create with no ACL is owner-only read+write (`RecordService.php:181-192`) | no | ✅ | ✅ | ✅ | ✅ | ✅ | Only the creator may change an ACL (`RecordAuthorizationService.php:157-164`). |
| Shared ACL: list of app users | Available: `acl.read/write.app_users: [ids]` (`Record.php:73-128`; request rules `StoreRecordRequest.php:28-41`) | no | ✅ `acl` option | ✅ | ✅ | ✅ | ✅ | Members can be added later, but only by the record creator (ACL update). |
| Shared ACL: roles | **Not available for app users.** `acl.*.roles` is evaluated only for dashboard users (`Record.php:473-500`); `canPrincipalRead` for app users checks `created_by` and `app_users` only (`Record.php:89-97`). App roles belong to dashboard members (`App.php:217-230`). | no | — | — | — | — | — | App users have no roles. |
| Field ACL (hidden/readonly fields) | Available for app users and dashboard users. Secret and master keys see all fields (`Record.php:386-416`). **1.1.1 (N4):** a public key is denied every field any entry hides from anyone. | no | ✅ via `acl.field_access` | ✅ | ✅ | ✅ | ✅ | |
| Relations / `?include=` | Available: types `relation` mode `one/many`, target a collection or `app_users`; includes are ACL-filtered (`CollectionSchemaValidator.php:47-80,91-104`; `RecordRelationResolver.php:56-160,285-323`) | no | ❌ `records.query` builds only where/order/limit/skip/cursor/includeTotal (`JS/index.js:300-316`) | ❌ (JS) | ❌ (`FL/types.dart:255-269`) | ❌ (`IOS/Types.swift:92-107`) | ❌ (`AND/Records.kt:6-24`) | `on_delete` (restrict/nullify/cascade) is **validated but never enforced**: `RecordService::delete` (`:326-360`) does nothing with relations. |
| Queries, filters, pagination | Available: `$eq $ne $gt $gte $lt $lte $in $nin $regex $exists`, `$or/$and`, nested paths, cursor or skip, `limit` ≤ 1000 (`app/Support/Query/Operators.php:7-16`; `RecordQueryParser.php:13,42,88-132`) | no | ✅ | ✅ | ✅ | ✅ | ✅ | No array-contains operator. Results are ACL-scoped (`RecordService.php:77-123`). `created_at`/`updated_at` are filterable (`RecordQueryBuilder.php:14,417-423`). |
| Files with ACL | Available: upload ≤ 50 MB, ACL `read.public` / `read/write.app_users` set at upload; default uploader-only (`UploadFileRequest.php:41-52`; `File.php:48-67`) | no | ✅ `options.acl` (`JS/index.d.ts:440`) | ✅ (`RN/src/Mozia.ts:39-44`) | ✅ `acl:` (`FL/files.dart:47-80`) | ⚠️ **no ACL parameter** (`IOS/Files.swift:30`) | ⚠️ **no ACL parameter** (`AND/Files.kt:42-71`) | No file update route (`Modules/Files/routes/api.php:6-10`), so a file ACL cannot change after upload. The file **list** matches only `acl.read.users`, not `app_users` (`FileService.php:52-57`): a file shared via `app_users` is readable by id but missing from the recipient's list. |
| Realtime live queries | **Beta / conditional** (`FEATURE_AVAILABILITY.md:23,30-54`); 503 `REALTIME_UNAVAILABLE` without a transport (`RealtimeController.php:48-61`) | **yes** | ✅ | ✅ hooks | ✅ | ✅ | ✅ | See REALTIME_SDK_SUPPORT.md. At most once, no replay. |
| Presence / typing / client events | **Not available.** Reverb client events are off (`config/reverb.php:121-136`, `accept_client_events_from='none'`). Channel auth accepts only `private-realtime.<token>` (`RealtimeSubscriptionManager.php:164`) and returns no `channel_data`, so there are no presence channels (`BroadcastAuthController.php:70-72`). | — | ❌ | ❌ | ❌ | ❌ | ❌ | Can be emulated with records (see REALTIME_SDK_SUPPORT.md §5). |
| Push notifications | **Disabled:** `POST /push/send` → 501 `PUSH_UNAVAILABLE`; server key only (`routes/platform.php:33-37`; `FEATURE_AVAILABILITY.md:25,64-70`) | no | ⛔ `JS/index.d.ts:485-505` | ⛔ | ⛔ `FL/push.dart:9-22` | present, server-key route (`IOS/Push.swift:20-26`) | present (`AND/Push.kt:26-31`) | iOS/Android expose `send`/`register` that call server-key routes; Core refuses the send either way. |
| Cloud Code functions | **Disabled:** 503 `CLOUD_CODE_DISABLED` (`CloudFunctionController.php:52-95`; `FEATURE_AVAILABILITY.md:26,72-96`) | no | ⛔ `JS/index.d.ts:458-470` | ⛔ | ⛔ `FL/functions.dart:9-18` | ⛔ `IOS/Functions.swift:12-18` | ⛔ `AND/Functions.kt:20-25` | |
| Hooks / webhooks | **Disabled** (same as Cloud Code). An already-active hook blocks writes with 503 (`RecordService.php:194-197,363-375`). No outbound webhook feature exists. | no | — | — | — | — | — | No server-side business logic runs inside Core. |
| Roles | Available for **dashboard members only** (`api.php:72-76`, secret/admin keys with `roles.manage`; `AppKeyCapabilityRegistry.php:38-42`) | no | — | — | — | — | — | Not an app-user feature. |
| Payments | **Not included in the published release.** `plugins/payments/` is in the repo, but it is loaded only when `MOZIA_PAYMENTS_ENABLED=true` (`config/mozia.php:8-18`), and it needs `stripe/stripe-php`, which `composer.json`/`composer.lock` do not contain (grep: no match; no `vendor/stripe`). Without it: routes 404. Opted in without the SDK: 501 `PAYMENTS_UNAVAILABLE` (`PaymentsController.php:54-56`). Even when enabled, it only creates a PaymentIntent (`:39-78`); there is no webhook, no order linkage and no refunds. | no | — | — | — | — | — | E-commerce examples must not claim payments. `WEB:35` already says "Payment processing is not part of Core 1.1." |
| Counters / atomic increments | **Not available.** No `$inc`/increment operator; update is read-merge-write of the JSON (`RecordService.php:265-289`) | no | — | — | — | — | — | Concurrent increments lose updates (INFERRED). A non-owner cannot patch an owner-scoped record at all. |
| Transactions / inventory guarantees | **Not available to clients.** Each request is one record in one DB transaction (`RecordService.php:199,306,338`). No multi-record transaction, optimistic concurrency, `If-Match` or unique constraint (grep: none; `SchemaIndexManager.php:94` creates non-unique indexes only). | no | — | — | — | — | — | Stock decrements and order totals cannot be guaranteed. |
| Search | Available: `GET /api/apps/{app}/search?q=` = `data::text ILIKE %q%`, ACL-filtered, collection-gated (`plugins/search/SearchPlugin.php:37-40`; `SearchService.php:53-55,88-110,185-206`) | no | ❌ | ❌ | ❌ | ❌ | ❌ | Substring match only; no ranking or full-text search. |
| Rate limits | Available. v1.1.0: `throttle:sdk` = **120 req/min per app** (all users combined), keyed by app id (`AppServiceProvider.php:144-151`; `config/mozia.php:185-188`). **1.1.1 (F5):** 120 req/min per app user or key, app ceiling 6000/min, failed authentication 60/min per IP. Login, signup and reset have their own limiters (`api.php:16-45`). Realtime: ≤ 50 subscriptions per connection (`RealtimeController.php:99-110`). | — | `retryAfter` on 429 (`JS/index.d.ts:232-233`) | inherits | not checked | not checked | treats 429 as retryable in realtime (`AND/LiveQuery.kt:370-380`) | Heartbeats and subscribes count against the same per-app budget (`routes/platform.php:20`). A multi-user chat exhausts 120/min quickly (INFERRED). Operator-tunable via `MOZIA_RATE_LIMIT_SDK_REQUESTS`. |
| Author identity on shared records | `created_by` and `acl` are returned to the creator, secret and master keys and managing dashboard members, not to other app users, who get `is_owner: false` (`RecordResource.php:57-68,116-130`). **1.1.1 (N1):** never to public keys. | no | — | — | — | — | — | Any "author/user_id" field in `data` is client-asserted and can be spoofed (INFERRED). |

---

## 3. Per domain: what can be built honestly now vs what needs Core changes

Shared prerequisites for every domain: grant collection permissions; define a schema if validation is wanted; use app-user sessions for writes; treat realtime as optional (Beta, at most once).

### Tasks
- **Now:** personal task lists (default owner ACL), shared lists via `acl.read/write.app_users`, filters/sort/cursor, attachments (JS/RN/Flutter can set an ACL; iOS/Android uploads are uploader-only), live updates on Reverb deployments.
- **Limits:** sharing is per record and only the creator can change it. Assignees cannot see who created a task (`created_by` hidden). No reminders or push.
- **Core changes:** none for a basic app. Push and scheduled jobs would need push re-enabled and Cloud Code.

### Blog
- **Now:** posts and comments with drafts owner-only (default ACL) and published posts made public with `acl.read.public: true`. Requires the collection's `app_user_permissions.read`; anonymous reading needs `public_key_permissions.read`, and a public key sees only records with no read ACL (`RecordService.php:96-101`), so `read.public: true` does not reach it. **1.1.1:** app users can no longer create a record without a read grant, so posts that anonymous readers must see have to be written by a server key with no `read` grant. Live comments.
- **Limits:** a comment's author cannot be verified by readers (spoofable `data.author`). Comment counts need client queries (`includeTotal`). Moderation by the post author is impossible: they cannot delete others' comments unless each commenter puts them in `acl.write.app_users`. Search is substring only.
- **Core changes:** a server-stamped author field (or exposing `created_by`), and collection-level rules such as "post owner may delete comments on their post".

### Chat
- **Now:** see REALTIME_SDK_SUPPORT.md §5. Conversations and messages with `acl.read.app_users` = members work, and each member receives only the messages they may read.
- **Core changes:** membership-based ACL inheritance (history for new members, revocation for removed ones), verifiable sender, presence/typing, push, and delivery guarantees or replay. (A per-user rate limit exists since 1.1.1.)

### E-commerce
- **Now:** a product catalogue (server-written, public read), a customer-owned cart, a customer-owned order record, and order status updates written by a **secret key on the merchant's own server**, delivered live to the customer.
- **Not available:** **payments (not in the published Core release, §2)**, atomic stock decrements, multi-record order transactions, server-side price calculation (`DOCS/examples/ecommerce.md:85-90` copies the price from the client), and protection of the order status field. The customer creates the order, so they own it and can write `status` unless it is made readonly for app users through `acl.field_access.readonly_fields`, which the server must set. Cloud Code is disabled, so all of this needs an external backend holding a secret key.
- **Core changes:** server-side hooks or functions (re-enable Cloud Code), atomic ops or transactions, and a supported payments module with webhooks.

### Social
- **Now:** profiles, posts, follows and likes as records; feeds via `$in` queries; live new posts.
- **Not available:** like and follower counters (no atomic increment, and a non-owner cannot patch a post); uniqueness of a like or follow per user (no unique constraint); notifications (no push). "Likes on my posts" realtime only works if each like's ACL grants read to the post author.
- **Docs defect (VERIFIED):** `DOCS/examples/social-network.md:95-98` increments `likes_count` by a patch from the liker. With the default owner ACL that patch is refused (`Record.php:109-128`), and it is a lost-update race anyway. `:143-156` ("likes on my posts") receives nothing unless the like records grant the post author read access.
- **Core changes:** atomic counters or aggregate queries, unique constraints, server hooks, push.
