// Realtime (Beta) smoke test on a real Core with Reverb and a queue worker, through the
// published @mozia/js live queries. Run by CI (scripts/ci/run-suites.sh) after provisioning.
// Every event comes from Core; nothing is simulated. Realtime in Core 1.1 is best effort and
// at most once with no replay, so the missed-event case checks the documented recovery path
// (an authoritative query), not delivery.
//
// Env: MOZIA_REVERB_KEY, MOZIA_REVERB_HOST, MOZIA_REVERB_PORT (set by scripts/ci/with-core.sh).
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mozia, MoziaError } from '@mozia/js';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = (name) => Object.fromEntries(readFileSync(join(BACKEND, '.generated', name), 'utf8')
  .split('\n').filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const pub = env('public.env');
const demo = env('demo-users.env');
const appId = Number(pub.MOZIA_PUBLIC_APP_ID);
const tasksId = Number(pub.MOZIA_PUBLIC_TASKS_COLLECTION_ID);

const config = {
  serverURL: pub.MOZIA_PUBLIC_SERVER_URL,
  appKey: pub.MOZIA_PUBLIC_CLIENT_KEY,
  timeoutMs: 15000,
  reverbKey: process.env.MOZIA_REVERB_KEY,
  reverbHost: process.env.MOZIA_REVERB_HOST,
  reverbPort: Number(process.env.MOZIA_REVERB_PORT),
  reverbSecure: false,
};
const anonymous = new Mozia(config);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const unique = () => Math.random().toString(16).slice(2, 10);

async function login(who) {
  const s = await anonymous.auth.login(appId, { email: demo[`DEMO_${who}_EMAIL`], password: demo[`DEMO_${who}_PASSWORD`] });
  return anonymous.withSession(s.data.session_token);
}

/** Subscribes and records every event per record id; resolves once the channel is ready. */
async function listen(client) {
  const events = [];
  let ready;
  const readyPromise = new Promise((r) => { ready = r; });
  const errors = [];
  const stop = await client.livequery.subscribe(appId, 'tasks', {}, {
    onEnter: (r) => events.push(['created', r.id, r.data?.title]),
    onUpdate: (r) => events.push(['updated', r.id, r.data?.title]),
    onLeave: (r) => events.push(['deleted', r.id]),
    onError: (e) => errors.push(e),
    onReady: () => ready(),
  });
  await Promise.race([readyPromise, sleep(20000).then(() => { throw new Error('channel never became ready'); })]);
  return { events, errors, stop };
}

async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return true; await sleep(200); }
  return false;
}

const results = [];
async function check(name, fn) {
  try { await fn(); results.push({ name }); console.log(`ok   ${name}`); }
  catch (e) { results.push({ name, error: e.message }); console.log(`FAIL ${name}: ${e.message}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const alice = await login('ALICE');
const bob = await login('BOB');
let aliceSub; let bobSub;

await check('two authenticated users subscribe to tasks', async () => {
  aliceSub = await listen(alice);
  bobSub = await listen(bob);
});

let recordId;
await check('the owner receives record.created, record.updated and record.deleted', async () => {
  const title = `rt ${unique()}`;
  recordId = (await alice.records.create(appId, tasksId, { title, done: false })).data.id;
  expect(await waitFor(() => aliceSub.events.some((e) => e[0] === 'created' && e[1] === recordId)), 'no created event');
  await alice.records.patch(appId, tasksId, recordId, { done: true });
  expect(await waitFor(() => aliceSub.events.some((e) => e[0] === 'updated' && e[1] === recordId)), 'no updated event');
  await alice.records.delete(appId, tasksId, recordId);
  expect(await waitFor(() => aliceSub.events.some((e) => e[0] === 'deleted' && e[1] === recordId)), 'no deleted event');
});

// Control case for the line above: the same flow with an ACL that names the owner. If this
// passes while the owner-scoped case fails, the realtime snapshot lacks the creator (see
// docs/REALTIME.md §1.7).
await check('the owner receives record.created for a record whose ACL names them', async () => {
  const me = (await alice.auth.me(appId)).data.user.id;
  const title = `rt-acl ${unique()}`;
  const id = (await alice.records.create(appId, tasksId, { title, done: false },
    { acl: { read: { app_users: [me] }, write: { app_users: [me] } } })).data.id;
  const got = await waitFor(() => aliceSub.events.some((e) => e[0] === 'created' && e[1] === id));
  await alice.records.delete(appId, tasksId, id);
  expect(got, 'no created event for an explicitly ACL-listed owner');
});

await check('each event arrives once (no duplicates)', async () => {
  // Barrier instead of a sleep: one FIFO worker processes the events in order, so any duplicate
  // of the earlier events would be delivered before this marker.
  const markerId = (await alice.records.create(appId, tasksId, { title: `dup-marker ${unique()}`, done: false })).data.id;
  expect(await waitFor(() => aliceSub.events.some((e) => e[0] === 'created' && e[1] === markerId)), 'no marker event');
  await alice.records.delete(appId, tasksId, markerId);
  for (const kind of ['created', 'updated', 'deleted']) {
    const n = aliceSub.events.filter((e) => e[0] === kind && e[1] === recordId).length;
    expect(n === 1, `${kind} arrived ${n} times`);
  }
});

await check("another user receives nothing about the owner's private task", async () => {
  expect(!bobSub.events.some((e) => e[1] === recordId), `bob received ${JSON.stringify(bobSub.events)}`);
});

await check('a public key without a session cannot subscribe', async () => {
  const e = await anonymous.livequery.subscribe(appId, 'tasks', {}, {}).then(() => null, (err) => err);
  expect(e instanceof MoziaError && [401, 403, 404].includes(e.status), `answered ${e?.status ?? 'success'}`);
});

// Core resolves an event's recipients when the queue worker PROCESSES it (not when the record
// is written), so an event still queued when a client resubscribes is delivered to the new
// subscription. That is late delivery, not replay. To test "no replay" deterministically, an
// observer session that stays subscribed proves the event was broadcast BEFORE the primary
// resubscribes, and a marker event created after the primary is ready proves the new
// subscription is live; with one FIFO worker, any replay of the earlier event would arrive
// before the marker.
await check('events missed while unsubscribed are not replayed and are recovered by an authoritative query', async () => {
  const observer = await login('ALICE'); // a second session of the same user: allowed to see the record
  const watch = await listen(observer);
  await aliceSub.stop(); // resolves after the server-side unsubscribe

  const missedId = (await alice.records.create(appId, tasksId, { title: `missed ${unique()}`, done: false })).data.id;
  expect(await waitFor(() => watch.events.some((e) => e[0] === 'created' && e[1] === missedId)),
    'barrier: the observer never received the event, so it was not broadcast');

  const again = await listen(alice); // resubscribe only after the event was broadcast
  const markerId = (await alice.records.create(appId, tasksId, { title: `marker ${unique()}`, done: false })).data.id;
  expect(await waitFor(() => again.events.some((e) => e[0] === 'created' && e[1] === markerId)),
    'the resubscribed session does not receive new events');
  expect(!again.events.some((e) => e[1] === missedId),
    'Core replayed an event that was broadcast before this subscription existed');

  const now = (await alice.records.query(appId, tasksId, { limit: 100 })).data;
  expect(now.some((r) => r.id === missedId), 'the authoritative query misses the record');

  await alice.records.delete(appId, tasksId, missedId);
  await alice.records.delete(appId, tasksId, markerId);
  await watch.stop();
  await observer.auth.logout(appId);
  aliceSub = again;
});

await check('after logout the revoked session receives no more events', async () => {
  const second = await login('ALICE'); // a second session of the same user keeps writing and listening
  const watch = await listen(second);
  await alice.auth.logout(appId); // revokes the session that owns aliceSub
  const id = (await second.records.create(appId, tasksId, { title: `after-logout ${unique()}`, done: false })).data.id;
  // Barrier: the live session received the event, so it was broadcast; the revoked one must not have.
  expect(await waitFor(() => watch.events.some((e) => e[0] === 'created' && e[1] === id)),
    'barrier: the live session never received the event');
  expect(!aliceSub.events.some((e) => e[1] === id), 'the revoked session still received an event');
  await second.records.delete(appId, tasksId, id);
  await watch.stop();
  await second.auth.logout(appId);
});

await bobSub.stop().catch(() => {});
await aliceSub.stop().catch(() => {});
await bob.auth.logout(appId).catch(() => {});

const failures = results.filter((r) => r.error);
mkdirSync('test-results/realtime', { recursive: true });
const esc = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
writeFileSync('test-results/realtime/junit.xml', `<testsuite name="realtime-smoke" tests="${results.length}" failures="${failures.length}">\n${
  results.map((r) => `  <testcase name="${esc(r.name)}">${r.error ? `<failure message="${esc(r.error)}"/>` : ''}</testcase>`).join('\n')}\n</testsuite>\n`);
console.log(`realtime smoke: ${results.length - failures.length}/${results.length} passed`);
process.exit(failures.length ? 1 : 0);
