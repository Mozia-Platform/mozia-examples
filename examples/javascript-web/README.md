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

`.env.local` (git-ignored) holds four **public** values:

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
| List tasks | `records.query(appId, tasksCollectionId, { limit: 100 })` (newest first) |
| Create | `records.create(appId, tasksCollectionId, { title, done: false })` |
| Rename or complete | `records.patch(appId, tasksCollectionId, id, { title })` / `{ done }` |
| Delete | `records.delete(appId, tasksCollectionId, id)` |
| Log out | `auth.logout(appId)`: the server revokes the session |

**Session token:**
- stored in `sessionStorage`, so it survives a reload but not closing the tab;
- never put in `localStorage` or a cookie;
- removed on logout, and when Core answers 401.

**Errors:** every error shows Core's code and status (`VALIDATION_ERROR (422)`,
`RATE_LIMIT (429)`) or the SDK's (`NETWORK_ERROR`).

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
| Loading | the list is marked busy while Core answers |
| Logout | the token is removed locally, and Core then refuses it with 401 |

- **Mobile:** a phone-sized viewport runs the two core journeys again.
- **Core's rate limits:** the suite stays within them. Run it again after about a minute if
  you hit `RATE_LIMIT`.

## Not included

- **Realtime (Beta):** the SDK has `livequery.subscribe`, but it needs Reverb and a queue
  worker on Core. A Beta realtime variant is planned separately.
- **Files:** not part of the Tasks journey.
