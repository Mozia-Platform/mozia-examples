# Mozia Tasks: JavaScript (browser)

A small task list for the browser, built on the published
[`@mozia/js`](https://www.npmjs.com/package/@mozia/js) **0.3.0**:
- plain JavaScript modules and CSS, with [Vite](https://vite.dev) for the dev server and the build;
- no UI framework;
- every Mozia call goes through the SDK.

## Run it

1. **Prepare the shared backend** in [`../../backend`](../../backend/README.md): a local
   Mozia Core v1.1.2, then `npm run provision`. Provisioning writes this example's
   `.env.local`.
2. **Start the app:**
   ```bash
   npm ci
   npm run dev       # http://127.0.0.1:5173
   ```
3. **Sign in** with a demo user from `../../backend/.generated/demo-users.env`, or sign up a
   new one.

Requires Node.js 20.19+ or 22.12+.

## Configuration

`.env.local` (git-ignored) holds four **public** values. Provisioning writes it; to fill it in
by hand instead, copy [`.env.example`](.env.example) to `.env.local` and set each value:

```
MOZIA_PUBLIC_SERVER_URL=http://127.0.0.1:8080
MOZIA_PUBLIC_APP_ID=1
MOZIA_PUBLIC_CLIENT_KEY=mz_client_…
MOZIA_PUBLIC_TASKS_COLLECTION_ID=1
```

- **Only `MOZIA_PUBLIC_*` variables reach the browser bundle.**
- **The build refuses to start** without all four, and refuses any key that isn't a public
  client key: anything in a browser bundle can be read by anyone.

## How it uses the SDK

| Step | SDK call |
|---|---|
| Client | `new Mozia({ serverURL, appKey, timeoutMs })` |
| Sign up | `auth.signup(appId, { name, email, password, passwordConfirmation })` |
| Log in | `auth.login(appId, { email, password })` |
| Restore a session after a reload | `withSession(token).auth.me(appId)` |
| List tasks | `records.query(appId, tasksCollectionId, { limit: 50 })` (newest first), then `{ limit: 50, cursor: meta.next_cursor }` for **Load more** |
| Create | `records.create(appId, tasksCollectionId, { title, done: false })` |
| Rename or complete | `records.patch(appId, tasksCollectionId, id, { title })` / `{ done }` |
| Delete | `records.delete(appId, tasksCollectionId, id)` |
| Log out | `auth.logout(appId)`: the server revokes the session |

**Session token:**
- stored in `sessionStorage`, so it survives a reload but not closing the tab;
- never put in `localStorage` or a cookie;
- removed on logout, and when Core answers 401.

**Errors:** every error shows Core's code and status (`VALIDATION_ERROR (422)`,
`RATE_LIMIT (429)`, with the wait from `Retry-After`) or the SDK's (`NETWORK_ERROR`,
`TIMEOUT`). Deleting a task that is already gone (404) removes it from the list with a notice.

**Core shapes the app guards against** (`src/records.js`). `@mozia/js` 0.3.0 passes both
through unchanged; 0.4.0 handles them, and the guards are marked to be removed then:
- **Write receipts (Core 1.1.2):** a create or update may answer `readable: false` with no
  `data` when the caller can't read the record. The app keeps the values it sent.
- **List-shaped `data`:** `[]` when every field is hidden, or a list when the keys are exactly
  `0..n-1`. The app reads it as an index-keyed object, so a task never renders blank or throws.

Tasks records are owner-scoped and always have a title, so neither shape occurs in this journey.

**Isolation:** each user sees only their own tasks because Mozia Core makes records
owner-scoped. The app sets no ACL and does no filtering of its own.

## Acceptance tests

```bash
npm test
```

The Playwright tests build the app, serve the production build on `127.0.0.1:4173`, and run
against the **real** local Core.

| Test | What it proves |
|---|---|
| Demo user | sees only their own sample tasks |
| New user | sign up, create, complete, rename and delete; every change survives a reload, so it comes back from Core |
| ACL | another user's SDK session can't list, read or change the task (403/404) |
| Errors | a wrong password shows Core's error; an empty title is refused before anything is sent; a dropped connection shows `NETWORK_ERROR` |
| Realtime (Beta) | a task created, completed and deleted through another SDK session appears, updates and disappears without a reload (skipped without Reverb settings) |
| Paging | `?pageSize=2` shows two of Alice's three tasks; **Load more** follows Core's cursor to the third, then hides |
| Loading | the list is marked busy while Core answers |
| Logout | the token is removed locally, and Core then refuses it with 401 |

- **Mobile:** a phone-sized viewport runs the two core journeys again.
- **Core's rate limits:** the suite stays within them. Run it again after about a minute if
  you hit `RATE_LIMIT`.

## Realtime (Beta, optional)

When `.env.local` also has Core's public Reverb settings, the list updates live:

```
MOZIA_PUBLIC_REVERB_KEY=…          # Reverb's app KEY: public, like a Pusher key
MOZIA_PUBLIC_REVERB_HOST=127.0.0.1
MOZIA_PUBLIC_REVERB_PORT=8081
MOZIA_PUBLIC_REVERB_SECURE=false   # true for wss://
```

Provisioning writes them when `MOZIA_REVERB_KEY`, `MOZIA_REVERB_HOST` and `MOZIA_REVERB_PORT`
are set (CI sets them). Core needs Reverb and a queue worker running.

- **Subscription:** `livequery.subscribe(appId, 'tasks', {}, { onEnter, onUpdate, onLeave,
  onReady, onError })` after sign-in, with the user's session. Core delivers only the user's own
  tasks.
- **No duplicates:** the list is keyed by task id, so a task arriving both from the app's own
  write and from realtime appears once.
- **No replay:** after a reconnect (`onReady` again) the app reads the list from Core again.
- **A rename in progress** isn't interrupted: live changes update the list, and it's redrawn
  when the rename ends.
- **Status line:** "Live updates (Beta): on", or why it stopped. A revoked session (401) signs
  the user out.
- **Logout** ends the subscription before revoking the session.

The acceptance test "realtime (Beta) shows changes made elsewhere" is skipped when the Reverb
settings are absent.

## Not included

- **Files:** not part of the Tasks journey.
