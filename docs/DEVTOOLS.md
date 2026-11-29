# Mozia Core v1.1.0 DevTools: what each page needs and what works

> **Researched against Core v1.1.0.** The examples now pin v1.1.2 (`e514efc`). This page was not
> re-researched for 1.1.2, which changes DevTools access (see Core's 1.1.2 release notes).
> Between v1.1.0 and v1.1.1, the `DevtoolsController`, the `EnsureDevtoolsEnabled` middleware
> and the DevTools pages under `resources/js/pages/apps/devtools` and `resources/js/devtools`
> are unchanged; the findings below were not re-checked otherwise.

This is a read-only code review of Core v1.1.0 (`d0b4a8c`). **It was not reproduced in a
browser.** Tracked in Mozia-Platform/mozia-core#27; the other defects are to be filed
separately.

DevTools needs **`MOZIA_DEVTOOLS_ENABLED=true`**; otherwise every page answers 404. It also
needs the `devtools.read` permission (app owners have it).

## Gotcha: the setting doesn't change on a running local server

`php artisan serve --no-reload` keeps the `.env` values it started with. Restart the server
after changing them.

## Page matrix

| Page | Data source | Needs | Health (code review) |
|---|---|---|---|
| Query Playground | the normal records API | database | **works.** Minor: errors are toasted twice, and "( total)" appears when there's no total. |
| Realtime Tester | `realtime/subscribe` (REST) | Reverb, a queue worker, `VITE_REVERB_*` at dashboard build time | **broken:** the page never opens a socket to the subscription channel, so no event can appear. The subscription silently expires after 120 s (no heartbeat). |
| Event Logs | SDK analytics rows (`POST …/analytics`) | SDK analytics calls | works, but **mislabeled**: it shows analytics events, not platform events |
| Time Travel | `record_versions` (REST) | a queue worker (versions are written by a queued listener) | **defective:** the diff is inverted (oldest/newest swapped); snapshots are taken when the job runs; the actor is always the creator; no restore. Without a worker: no versions. |
| Query Analyzer | `EXPLAIN` (REST) | PostgreSQL | **works,** but hides SQL errors as "not available for this driver", and reports a leaf node's cost |
| Event Inspector | Echo on `private-apps.{app}.collections.{id}` | (as written) a channel nothing broadcasts on | **broken in every setup:** Core broadcasts only on per-subscription `private-realtime.{token}` channels; the page uses the wrong auth endpoint; 3 of the 6 event names are never sent; and it shows **"Connected" unconditionally** |
| Subscription Visualizer | the browser only | none | **defective:** some inputs (`null` query, invalid `$regex`) throw while rendering; with no error boundary, the page goes blank. Its matching differs from the server's. |
| API Debugger | API request logs | SDK and API traffic | **works.** "Replay" returns the stored request and doesn't send it. Open question: logged response bodies aren't re-filtered by the viewer's ACL. |

## What a reliable Event Inspector needs (proposal for a Core patch)

**The transport Core really uses:**
- `POST /api/apps/{app}/realtime/subscribe`;
- channel `private-realtime.{token}`;
- auth through the app's broadcasting-auth endpoint;
- heartbeats.

**Connection states**, derived from real pusher-js and Echo events:
- `unconfigured`: the dashboard was built without Reverb settings;
- `unavailable`: Core answered 503 `REALTIME_UNAVAILABLE`;
- `connecting`, then `connected`: socket connected;
- `subscribed`: `subscription_succeeded`;
- `auth_failed`: `subscription_error`;
- `disconnected`.

**Tests:**
- UI tests with a fake Echo for every state;
- a CircleCI smoke against a real Core with Reverb and PostgreSQL 16, like
  `backend/realtime/smoke.mjs`, proving an authorized subscription receives
  created/updated/deleted events and another app's does not.

## For the examples

- **They don't depend on DevTools.**
- **To watch realtime traffic** while developing, use the example apps' own Beta live
  queries or `backend/realtime/smoke.mjs` (CI), not the Event Inspector or Realtime Tester,
  until Core fixes them.
