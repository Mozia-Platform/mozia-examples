# Shared backend: Mozia Tasks on a local Mozia Core v1.1.2

Every example talks to the same local backend: one Mozia app with a `tasks` collection and three
demo app users. It runs on **your own** Mozia Core. There's no hosted service, and no
production server is ever involved.

## 1. Run Mozia Core v1.1.2

**Requirements:**
- Mozia Core **v1.1.2** (tag `v1.1.2`, commit `e514efc`), the release CI pins in
  `.circleci/continue.yml`;
- **PostgreSQL 16**, the engine Core supports;
- PHP 8.2+ and Composer, or Docker.

**Install** by following Core's
[Quick start](https://mozia.zossia.com/docs/guide/quick-start). Its Docker build is the
simplest path.

The examples need nothing beyond a stock installation:
- **queue:** `QUEUE_CONNECTION=sync` is enough;
- **realtime:** no broadcaster is needed for the Tasks journey. Realtime (Beta) needs Reverb
  and a queue worker; see Core's realtime guide.
- **CORS:** a browser example needs its origin allowed. The default `*` works; a narrower
  setting, for example
  `MOZIA_CORS_ALLOWED_ORIGINS=http://127.0.0.1:5173,http://127.0.0.1:4173`, must list the dev
  and preview origins.

**Create the one platform administrator**, once, from the server's shell. The password is
piped in and never passed as an argument:

```bash
printf '%s\n' "$ADMIN_PASSWORD" | php artisan mozia:bootstrap-admin \
  --name="Local Admin" --email="admin@example.test" --password-stdin
```

## 2. Provision the Tasks backend

```bash
cd backend
cp .env.example .env     # MOZIA_SERVER_URL and MOZIA_ADMIN_EMAIL
npm ci
npm run provision        # asks for the administrator password (or set MOZIA_ADMIN_PASSWORD)
```

`setup/provision.mjs` uses only official tools: `mozia-cli` 0.2.0, Core's documented
collections API, and `@mozia/js` 0.3.0.

| Step | How |
|---|---|
| Log in as the administrator | `mozia login --password-stdin` (the CLI config stays in `.generated/`, not your home directory) |
| Create the app, its public client key and one server key | `mozia apps create --with-server-key` |
| Create the `tasks` collection | `mozia collections create` |
| Apply the strict schema in [`fixtures/tasks.schema.json`](fixtures/tasks.schema.json) | `PUT /api/apps/{app}/collections/{collection}` with the server key (the CLI has no schema option) |
| Let signed-in app users manage tasks | `mozia collections permissions --app-user create,read,update,delete`. Public keys get nothing. |
| Sign up three demo users (alice, bob, carol) and create their sample tasks | `@mozia/js` (`auth.signup`, `records.create`) |
| Revoke the CLI token | `mozia logout` |

**Output** (all git-ignored):

| File | Contents | Who may use it |
|---|---|---|
| `.generated/public.env` | server URL, app id, **public** client key, tasks collection id | the example apps |
| `.generated/server.env` | the server key (mode 0600) | server-side tooling only, never an app |
| `.generated/demo-users.env` | demo emails and generated passwords (mode 0600) | you, to sign in |
| `../examples/javascript-web/.env.local` | a copy of `public.env` | the web example |

**The provisioner refuses any server that isn't local:** `127.0.0.1`, `localhost`,
`*.localhost` or `*.test`.

## The `tasks` collection

| Field | Type | |
|---|---|---|
| `title` | string | required |
| `done` | boolean | |
| `notes` | text | |

`strict: true`: unknown fields are rejected with `422`.

**Access:**
- **app users:** create, read, update and delete;
- **public keys:** nothing.

Core makes every record an app user creates **owner-scoped** ("only its creator may read or
write it"), so each user sees only their own tasks, and the apps don't set any ACL. Another
user reading or changing that record gets `404`.

Server keys other than the master key don't read or list app users' owner-scoped records
either: since Core 1.1.1 such a key reads only records with no `read` grant, and every record an
app user creates carries one. The creator reads them through their own session.

## Reset

Each provisioning run creates a **new** app, named `Mozia Tasks <UTC date and time>` (app names are
unique in Core), and rewrites the generated files, so the examples follow the newest app. If
a step fails after login, the CLI token is still revoked.

**To start completely fresh on a disposable local database**, recreate the database, run
`php artisan migrate`, then repeat the administrator step and provisioning. Never do this on
a server you care about.

## Known behaviour of Mozia Core 1.1.2 (relevant to the examples)

**New in 1.1.2:**
- **Write receipts:** a create or update whose caller may not read the written record answers
  `{id, app_id, collection_id, readable: false, created_at, updated_at}` with no `data`. Owner
  writes through a session, like the Tasks journey, still get the record.
- **Numeric keys:** a `data` map with sparse or 1-based numeric keys now comes back as an object.
  A record whose fields are all hidden from the caller, or whose keys are exactly `0..n-1`,
  still comes back as a JSON list.
- **Relations:**
  - deleting a record that a relation still references can answer `409
    RELATION_DELETE_RESTRICTED`;
  - an app user may name in a relation only themselves, the record's ACL grantees and app
    users already on records they can read. Any other app-user id answers like a missing user.

**Also (since 1.1.1):**

- **Wrong password:** login answers `422 VALIDATION_ERROR` ("The provided credentials are
  incorrect."), not 401.
- **Rate limits:** app-user sign-up is limited to 5 per minute per IP and app (10 per IP),
  and failed logins to 15 per minute per IP. Other app requests are counted per signed-in
  user or key (120 per minute by default), under an app-wide ceiling (6000 per minute);
  requests that fail authentication are counted per IP (60 per minute). Too many requests
  answer `429 RATE_LIMIT`.
- **Required fields:** since Core 1.1.1 a required field that is missing, `null`, empty or
  whitespace on create answers `422` (mozia-core#26). Core 1.1.0 stored `""` and `null` as
  `null`. The examples still validate the title themselves before sending it.
