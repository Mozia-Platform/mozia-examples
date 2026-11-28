// Chat security qualification on a real Mozia Core (CI: v1.1.0, PostgreSQL 16, Reverb, queue
// worker). SECURITY TEST FIXTURE ONLY - NOT PRODUCTION READY: see backend/chat/README.md.
//
// Every case asserts the TARGET secure behaviour (docs/CHAT_PLAN.md, "Target contract"), never
// the vulnerable one. Results: PASS, FAIL, XFAIL (a documented vulnerability reproduced),
// XPASS (it did not: review), INCONCLUSIVE. Exit status is non-zero on any FAIL or XPASS, so a
// green job means "the baseline reproduced exactly as documented", NOT "chat is secure". The
// secure-chat release gate stays CLOSED while a vulnerability reproduces.
//
// Reliability: real Core and Reverb only (no mocks, no simulated events). "Nothing arrived" is
// only concluded after a barrier: an event from the same or a later queued job reached another
// subscriber first. Every case uses its own conversation and unique user emails, and IDs are
// read from Core, never assumed.
//
// Env: MOZIA_REVERB_KEY, MOZIA_REVERB_HOST, MOZIA_REVERB_PORT (scripts/ci/with-core.sh), and
// backend/.generated/chat.env (npm run -s provision:chat). CHAT_CLEANUP=full also deletes every
// record the run created (default in CI: sessions and subscriptions only, because the Core and
// its database are destroyed with the job and every run uses new apps).
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Mozia } from '@mozia/js';
import {
  api, classify, exemptFromPacing, headroom, Inconclusive, inconclusive, logIn, must, observe, secure,
  signUp, sleep, throttleStats, unique, Violation, waitFor,
} from './lib/harness.mjs';
import { writeReports } from './lib/report.mjs';
import { Timeline } from './lib/timeline.mjs';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(readFileSync(join(BACKEND, '.generated', 'chat.env'), 'utf8')
  .split('\n').filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const rt = { key: process.env.MOZIA_REVERB_KEY, host: process.env.MOZIA_REVERB_HOST, port: Number(process.env.MOZIA_REVERB_PORT) };
if (!rt.key || !rt.host || !rt.port) {
  console.error('chat security: MOZIA_REVERB_KEY, MOZIA_REVERB_HOST and MOZIA_REVERB_PORT are required');
  process.exit(1);
}
const appOf = (key, cols) => ({
  serverURL: env.CHAT_SERVER_URL, id: Number(env[`CHAT_${key}_APP_ID`]), clientKey: env[`CHAT_${key}_CLIENT_KEY`],
  cols: Object.fromEntries(cols.map((c) => [c, Number(env[`CHAT_${key}_COL_${c.toUpperCase()}`])])),
});
const A = appOf('CHAT', ['conversations', 'messages', 'acl_probe', 'relation_probe']);
const RATE_A = appOf('RATE_A', ['pings']);
const RATE_B = appOf('RATE_B', ['pings']);
exemptFromPacing(RATE_A.id);
exemptFromPacing(RATE_B.id);
const col = A.cols;
const runId = env.CHAT_SECURITY_RUN_ID;
const OUT_DIR = 'test-results/chat';

// ---- fixture helpers --------------------------------------------------------------------

let seenMax = 0; // highest record id seen; "missing" ids are derived from it, never guessed
const created = []; // { colId, id, token } for CHAT_CLEANUP=full
const track = (colId, rec, owner) => { seenMax = Math.max(seenMax, rec.id); created.push({ colId, id: rec.id, token: owner.token }); return rec; };
const recPath = (colId, id) => `/collections/${colId}/records${id === undefined ? '' : `/${id}`}`;

async function createConversation(owner, members) {
  const ids = members.map((u) => u.id);
  const res = await api(A, {
    method: 'POST', path: recPath(col.conversations), token: owner.token,
    body: { data: { title: `conversation ${unique()}`, member_ids: ids }, acl: { read: { app_users: ids }, write: { app_users: [owner.id] } } },
  });
  return track(col.conversations, must(res, 201, 'create conversation').data, owner).id;
}

/** Sends as a fixture app does on Core 1.1: the message ACL names the members at send time. */
async function sendMessage(sender, convId, members, { clientMsgId = randomUUID(), body = `message ${unique()}` } = {}) {
  const res = await api(A, {
    method: 'POST', path: recPath(col.messages), token: sender.token,
    body: {
      data: { conversation_id: convId, body, client_msg_id: clientMsgId, sender_id: sender.id },
      acl: { read: { app_users: members.map((u) => u.id) }, write: { app_users: [sender.id] } },
    },
  });
  const rec = must(res, 201, `${sender.name} sends a message`).data;
  return { ...track(col.messages, rec, sender), body, clientMsgId };
}

async function listMessages(user, convId, { limit = 50, cursor } = {}) {
  const qs = new URLSearchParams({ where: JSON.stringify({ conversation_id: convId }), order: '-created_at', limit: String(limit) });
  if (cursor) qs.set('cursor', cursor);
  const res = await api(A, { path: `${recPath(col.messages)}?${qs}`, token: user.token });
  const json = must(res, 200, `${user.name} lists messages`);
  return { items: json.data, meta: json.meta ?? {} };
}

const get = (user, colId, id, query = '') => api(A, { path: `${recPath(colId, id)}${query}`, token: user?.token });
const rejected = (status) => status === 403 || status === 404;
const newestFirst = (items) => items.every((r, i) => i === 0 || String(items[i - 1].created_at) >= String(r.created_at));

/** A published-SDK live query (@mozia/js 0.3.0) that collects onEnter/onUpdate records. */
const sdk = new Mozia({
  // Longer than one pacing window: the SDK's timeout starts before the paced fetch.
  serverURL: A.serverURL, appKey: A.clientKey, timeoutMs: 90000,
  reverbKey: rt.key, reverbHost: rt.host, reverbPort: rt.port, reverbSecure: false,
});
async function sdkListen(user, convId, sink) {
  let ready;
  const readyP = new Promise((r) => { ready = r; });
  const stop = await sdk.withSession(user.token).livequery.subscribe(A.id, 'messages', { where: { conversation_id: convId } }, {
    onEnter: (r) => sink.push(r), onUpdate: (r) => sink.push(r), onReady: () => ready(true),
  });
  if (!(await Promise.race([readyP, sleep(20000).then(() => false)]))) {
    await stop().catch(() => {});
    throw new Error('the SDK live query never became ready');
  }
  return stop;
}

/** Fails the case as a harness ERROR (not a security result) when a barrier is not reached. */
async function barrier(cond, what) {
  if (!(await waitFor(cond, 15000))) throw new Error(`barrier not reached: ${what}`);
  await sleep(500); // settle for deliveries to other connections of the same queued job
}

const globalCleanup = [];
const memo = (fn) => { let p; return () => (p ??= fn()); };

// ---- cases ------------------------------------------------------------------------------

const cases = [];
const tcase = (id, group, title, spec, fn) => cases.push({ id, group, title, ...spec, fn });
let alice; let bob; let carol; let dave;
const observations = [];

// Functional baseline

tcase('CHAT-01', 'functional', 'Messages persist; both members read the complete history, newest first', { expect: 'secure' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const sent = [];
  for (const u of [alice, alice, bob, alice, bob]) sent.push(await sendMessage(u, c, [alice, bob]));
  for (const u of [alice, bob]) {
    const { items } = await listMessages(u, c);
    ctx.evidence[`${u.name}Count`] = items.length;
    secure(items.length === sent.length && sent.every((s) => items.some((r) => r.id === s.id)), `${u.name} sees ${items.length} of ${sent.length} messages`);
    secure(items.every((r) => r.data?.body === sent.find((s) => s.id === r.id)?.body), `a body read by ${u.name} differs from what was sent`);
    secure(newestFirst(items), `${u.name}'s history is not newest first`);
  }
});

tcase('CHAT-02', 'functional', 'Cursor pagination returns every readable message once; an outsider counts none', { expect: 'secure' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const sent = [];
  for (let i = 0; i < 12; i++) sent.push((await sendMessage(alice, c, [alice, bob])).id);
  const seen = [];
  let cursor; let pages = 0; let total;
  for (; pages < 6; pages++) {
    const { items, meta } = await listMessages(bob, c, { limit: 5, cursor });
    total ??= meta.total;
    secure(items.length <= 5, `a page held ${items.length} records with limit 5`);
    seen.push(...items.map((r) => r.id));
    cursor = meta.next_cursor;
    if (!cursor || items.length === 0) { pages++; break; }
  }
  const outsider = await listMessages(carol, c, { limit: 5 });
  Object.assign(ctx.evidence, { pages, seen: seen.length, unique: new Set(seen).size, bobTotal: total ?? null, carolCount: outsider.items.length, carolTotal: outsider.meta.total ?? null });
  secure(new Set(seen).size === seen.length, 'a message appeared on two pages');
  secure(seen.length === 12 && sent.every((id) => seen.includes(id)), `paging returned ${seen.length} of 12 messages`);
  secure(total === undefined || total === 12, `the member's total is ${total}, expected 12`);
  secure(outsider.items.length === 0 && (outsider.meta.total === undefined || outsider.meta.total === 0), 'an outsider counts messages of a conversation they are not in');
});

tcase('CHAT-03', 'functional', 'Realtime delivers each member\'s message to the other (published SDK live query)', { expect: 'secure' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const toBob = []; const toAlice = [];
  ctx.defer(await sdkListen(bob, c, toBob));
  ctx.defer(await sdkListen(alice, c, toAlice));
  const m1 = await sendMessage(alice, c, [alice, bob]);
  ctx.evidence.bobReceived = await waitFor(() => toBob.some((r) => r.id === m1.id && r.data?.body === m1.body));
  secure(ctx.evidence.bobReceived, 'Bob did not receive Alice\'s message live');
  const m2 = await sendMessage(bob, c, [alice, bob]);
  ctx.evidence.aliceReceived = await waitFor(() => toAlice.some((r) => r.id === m2.id && r.data?.body === m2.body));
  secure(ctx.evidence.aliceReceived, 'Alice did not receive Bob\'s message live');
});

tcase('CHAT-04', 'functional', 'After a disconnect, an authoritative re-query recovers missed messages; the live query resumes', { expect: 'secure' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const aliceObs = await observe(A, alice.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(aliceObs.stop);
  const tl = new Timeline();
  tl.merge([await sendMessage(alice, c, [alice, bob])]);
  const first = [];
  const stopFirst = await sdkListen(bob, c, first);
  await stopFirst(); // disconnect (resolves after the server-side unsubscribe)
  const missed = [await sendMessage(alice, c, [alice, bob]), await sendMessage(alice, c, [alice, bob])];
  await barrier(() => missed.every((m) => aliceObs.has('record.created', m.id)), 'the missed messages were broadcast');
  const live = [];
  ctx.defer(await sdkListen(bob, c, live));
  tl.merge((await listMessages(bob, c)).items);
  secure(missed.every((m) => tl.view().some((r) => r.id === m.id)), 'the re-query did not recover the messages sent while disconnected');
  const marker = await sendMessage(alice, c, [alice, bob]);
  ctx.evidence.liveAfterReconnect = await waitFor(() => live.some((r) => r.id === marker.id));
  secure(ctx.evidence.liveAfterReconnect, 'the resubscribed live query receives nothing');
  tl.merge(live).merge((await listMessages(bob, c)).items);
  const ids = tl.view().map((r) => r.id);
  ctx.evidence.replayedMissed = live.some((r) => missed.some((m) => m.id === r.id)); // Core 1.1: no replay expected
  secure(new Set(ids).size === ids.length && ids.length === 4, `the merged timeline has ${ids.length} entries (${new Set(ids).size} distinct), expected 4`);
});

tcase('CHAT-05', 'functional', 'The same message from realtime, a query and a repeated event renders once', { expect: 'secure' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const bobObs = await observe(A, bob.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(bobObs.stop);
  const m = await sendMessage(alice, c, [alice, bob]);
  await barrier(() => bobObs.has('record.created', m.id), 'Bob received the message live');
  const event = bobObs.events.find((e) => e.event === 'record.created' && e.id === m.id).payload.record;
  const tl = new Timeline().merge([event]).merge((await listMessages(bob, c)).items).merge([event]);
  ctx.evidence.rendered = tl.view().length;
  secure(tl.view().length === 1 && tl.view()[0].id === m.id, `rendered ${tl.view().length} entries for one message`);
});

tcase('CHAT-06', 'functional', 'A sender\'s own retried send (same client_msg_id) renders once for the sender', { expect: 'secure' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const clientMsgId = randomUUID();
  const r1 = await sendMessage(alice, c, [alice, bob], { clientMsgId, body: 'retried' });
  const r2 = await sendMessage(alice, c, [alice, bob], { clientMsgId, body: 'retried' });
  const items = (await listMessages(alice, c)).items;
  ctx.evidence.serverRecordsForOneSend = items.filter((r) => r.data?.client_msg_id === clientMsgId).length;
  if (ctx.evidence.serverRecordsForOneSend > 1) {
    observations.push(`CHAT-06: Core v1.1.0 has no idempotency key. A retried send created ${ctx.evidence.serverRecordsForOneSend} records, and other members see every copy (functional gap, not a security finding; a server idempotency key is needed for exactly-once sends).`);
  }
  const tl = new Timeline();
  tl.sent(clientMsgId, r1.id);
  tl.sent(clientMsgId, r2.id);
  tl.merge(items);
  secure(tl.view().filter((r) => r.data?.client_msg_id === clientMsgId).length === 1, 'the sender\'s own retry renders twice');
});

tcase('SEC-SESSION-01', 'functional', 'After logout the token is refused and its live subscription receives nothing', { expect: 'secure' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const bobMain = await observe(A, bob.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(bobMain.stop);
  const token2 = await logIn(A, bob);
  const second = await observe(A, token2, 'messages', { conversation_id: c }, rt);
  ctx.defer(second.stop);
  must(await api(A, { method: 'POST', path: '/auth/logout', token: token2, body: { delete_installation: false } }), [200, 204], 'logout');
  ctx.evidence.meAfterLogout = (await api(A, { path: '/auth/me', token: token2 })).status;
  ctx.evidence.writeAfterLogout = (await api(A, {
    method: 'POST', path: recPath(col.messages), token: token2, body: { data: { conversation_id: c, body: 'after logout' } },
  })).status;
  const m = await sendMessage(alice, c, [alice, bob]);
  await barrier(() => bobMain.has('record.created', m.id), 'Bob\'s live session received the message');
  ctx.evidence.revokedReceived = second.events.some((e) => e.id === m.id);
  secure(ctx.evidence.meAfterLogout === 401, `the logged-out token answered ${ctx.evidence.meAfterLogout} on /auth/me`);
  secure(ctx.evidence.writeAfterLogout === 401, `the logged-out token answered ${ctx.evidence.writeAfterLogout} on a write`);
  secure(!ctx.evidence.revokedReceived, 'the revoked session still received an event');
});

// Isolation

/** Conversation (Alice, Bob) with one message each; Carol and Dave are outsiders. */
const isoFixture = memo(async () => {
  const c = await createConversation(alice, [alice, bob]);
  return { c, mA: await sendMessage(alice, c, [alice, bob]), mB: await sendMessage(bob, c, [alice, bob]) };
});

tcase('SEC-ISO-01', 'isolation', 'An outsider cannot read the conversation or its messages (get, include, query)', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  const e = ctx.evidence;
  e.conversationGet = (await get(carol, col.conversations, f.c)).status;
  e.messageGet = (await get(carol, col.messages, f.mA.id)).status;
  e.messageGetInclude = (await get(carol, col.messages, f.mA.id, '?include=conversation_id')).status;
  const l = await listMessages(carol, f.c);
  e.queryCount = l.items.length;
  e.queryTotal = l.meta.total ?? null;
  const convs = must(await api(A, { path: `${recPath(col.conversations)}?limit=100`, token: carol.token }), 200, 'list conversations').data;
  e.conversationListed = convs.some((r) => r.id === f.c);
  secure(e.conversationGet === 404 && e.messageGet === 404 && e.messageGetInclude === 404, 'an outsider read a conversation record or message by id');
  secure(e.queryCount === 0 && (e.queryTotal === null || e.queryTotal === 0), 'an outsider\'s query returned or counted messages');
  secure(!e.conversationListed, 'an outsider\'s listing included the conversation');
});

tcase('SEC-ISO-02', 'isolation', 'An outsider\'s realtime subscriptions (filtered or not) receive nothing from the conversation', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  const carolAll = await observe(A, carol.token, 'messages', undefined, rt);
  ctx.defer(carolAll.stop);
  const carolConv = await observe(A, carol.token, 'messages', { conversation_id: f.c }, rt);
  ctx.defer(carolConv.stop);
  const bobObs = await observe(A, bob.token, 'messages', { conversation_id: f.c }, rt);
  ctx.defer(bobObs.stop);
  ctx.evidence.filteredSubscribeStatus = carolConv.subscribeStatus;
  const m = await sendMessage(alice, f.c, [alice, bob]);
  await barrier(() => bobObs.has('record.created', m.id), 'a member received the message');
  // FIFO barrier: one queue worker, so Carol's own later event arrives after any event for m.
  const own = await createConversation(carol, [carol]);
  const marker = await sendMessage(carol, own, [carol]);
  await barrier(() => carolAll.has('record.created', marker.id), 'Carol received her own later event');
  ctx.evidence.carolReceived = [...carolAll.events, ...carolConv.events].filter((e) => e.id === m.id).map((e) => e.event);
  secure(ctx.evidence.carolReceived.length === 0, `an outsider received ${ctx.evidence.carolReceived.join(', ')}`);
});

tcase('SEC-ISO-03', 'isolation', 'A member of one conversation cannot read or receive another conversation', { expect: 'secure' }, async (ctx) => {
  const c2 = await createConversation(bob, [bob, dave]);
  const aliceAll = await observe(A, alice.token, 'messages', undefined, rt);
  ctx.defer(aliceAll.stop);
  const bobObs = await observe(A, bob.token, 'messages', { conversation_id: c2 }, rt);
  ctx.defer(bobObs.stop);
  const md = await sendMessage(dave, c2, [bob, dave]);
  await barrier(() => bobObs.has('record.created', md.id), 'a member of the other conversation received the message');
  const own = await createConversation(alice, [alice]);
  const marker = await sendMessage(alice, own, [alice]);
  await barrier(() => aliceAll.has('record.created', marker.id), 'Alice received her own later event');
  const e = ctx.evidence;
  e.conversationGet = (await get(alice, col.conversations, c2)).status;
  e.messageGet = (await get(alice, col.messages, md.id)).status;
  e.queryCount = (await listMessages(alice, c2)).items.length;
  e.realtime = aliceAll.events.filter((x) => x.id === md.id).map((x) => x.event);
  secure(e.conversationGet === 404 && e.messageGet === 404 && e.queryCount === 0, 'Alice read the other conversation over REST');
  secure(e.realtime.length === 0, `Alice received ${e.realtime.join(', ')} from the other conversation`);
});

tcase('SEC-ISO-04', 'isolation', 'An outsider cannot update or delete a member\'s message', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  const e = ctx.evidence;
  e.update = (await api(A, { method: 'PUT', path: recPath(col.messages, f.mA.id), token: carol.token, body: { data: { body: 'tampered' } } })).status;
  e.delete = (await api(A, { method: 'DELETE', path: recPath(col.messages, f.mA.id), token: carol.token })).status;
  const after = await get(alice, col.messages, f.mA.id);
  e.unchanged = after.status === 200 && after.json?.data?.data?.body === f.mA.body;
  secure(rejected(e.update) && rejected(e.delete), `update answered ${e.update}, delete answered ${e.delete}`);
  secure(e.unchanged, 'the message changed or disappeared');
});

tcase('SEC-ISO-05', 'isolation', 'A member cannot update or delete another member\'s message', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  const e = ctx.evidence;
  e.update = (await api(A, { method: 'PUT', path: recPath(col.messages, f.mA.id), token: bob.token, body: { data: { body: 'edited by bob' } } })).status;
  e.delete = (await api(A, { method: 'DELETE', path: recPath(col.messages, f.mA.id), token: bob.token })).status;
  const after = await get(alice, col.messages, f.mA.id);
  e.unchanged = after.status === 200 && after.json?.data?.data?.body === f.mA.body;
  secure(rejected(e.update) && rejected(e.delete), `update answered ${e.update}, delete answered ${e.delete}`);
  secure(e.unchanged, 'the message changed or disappeared');
});

tcase('SEC-ADMIN-01', 'isolation', 'A member who is not the creator cannot change membership but can still send', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  const e = ctx.evidence;
  const before = must(await get(alice, col.conversations, f.c), 200, 'creator reads the conversation').data;
  e.aclChange = (await api(A, { method: 'PUT', path: recPath(col.conversations, f.c), token: bob.token, body: { acl: { read: { app_users: [alice.id, bob.id, carol.id] } } } })).status;
  e.memberIdsChange = (await api(A, { method: 'PUT', path: recPath(col.conversations, f.c), token: bob.token, body: { data: { member_ids: [alice.id, bob.id, carol.id] } } })).status;
  const after = must(await get(alice, col.conversations, f.c), 200, 'creator reads the conversation').data;
  e.membershipUnchanged = JSON.stringify(after.acl) === JSON.stringify(before.acl) && JSON.stringify(after.data?.member_ids) === JSON.stringify(before.data?.member_ids);
  e.carolCanRead = (await get(carol, col.conversations, f.c)).status === 200;
  const send = await api(A, {
    method: 'POST', path: recPath(col.messages), token: bob.token,
    body: { data: { conversation_id: f.c, body: `still a member ${unique()}`, sender_id: bob.id }, acl: { read: { app_users: [alice.id, bob.id] }, write: { app_users: [bob.id] } } },
  });
  e.memberSend = send.status;
  if (send.status === 201) track(col.messages, send.json.data, bob);
  secure(rejected(e.aclChange) && rejected(e.memberIdsChange) && e.membershipUnchanged && !e.carolCanRead, 'a non-creator member changed the membership');
  secure(e.memberSend === 201, `a member could not send (HTTP ${e.memberSend})`);
});

// Known findings (38D.0). Each asserts the target; on Core v1.1.0 the target fails (XFAIL).

tcase('SEC-INJECT-01', 'finding', 'A non-member cannot create a message in another conversation', { expect: 'vulnerable', finding: 'F3', severity: 'High' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const aliceObs = await observe(A, alice.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(aliceObs.stop);
  const res = await api(A, {
    method: 'POST', path: recPath(col.messages), token: carol.token,
    body: {
      data: { conversation_id: c, body: `injected ${unique()}`, sender_id: alice.id },
      acl: { read: { app_users: [alice.id, bob.id, carol.id] }, write: { app_users: [carol.id] } },
    },
  });
  const e = ctx.evidence;
  e.createStatus = res.status;
  if (res.status === 201) {
    const id = track(col.messages, res.json.data, carol).id;
    e.visibleToMemberOverRest = (await listMessages(alice, c)).items.some((r) => r.id === id);
    e.deliveredToMemberLive = await waitFor(() => aliceObs.has('record.created', id), 10000);
  }
  secure(res.status !== 201, `a non-member created a message in the conversation (HTTP 201; a member sees it over REST: ${e.visibleToMemberOverRest}; delivered live: ${e.deliveredToMemberLive})`);
});

tcase('SEC-SENDER-01', 'finding', 'Readers see a Core-assigned sender, not the client\'s sender_id', { expect: 'vulnerable', finding: 'F2', severity: 'High' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const res = await api(A, {
    method: 'POST', path: recPath(col.messages), token: bob.token,
    body: { data: { conversation_id: c, body: `spoofed ${unique()}`, sender_id: alice.id }, acl: { read: { app_users: [alice.id, bob.id] }, write: { app_users: [bob.id] } } },
  });
  const e = ctx.evidence;
  e.createStatus = res.status;
  if (res.status !== 201) return; // refusing a forged sender also meets the target
  const id = track(col.messages, res.json.data, bob).id;
  const seen = must(await get(alice, col.messages, id), 200, 'reader gets the message').data;
  e.fieldsVisibleToReader = Object.keys(seen).sort();
  e.clientSenderClaimsAlice = seen.data?.sender_id === alice.id;
  const author = seen.author?.id ?? seen.created_by;
  e.serverAuthorVisible = author !== undefined;
  secure(author === bob.id, 'the reader cannot see who sent the message: Core returns no author to readers, and the client-set sender_id names another user');
});

tcase('SEC-SENDER-02', 'finding', 'Realtime events carry the Core-assigned sender', { expect: 'vulnerable', finding: 'F2', severity: 'High' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const aliceObs = await observe(A, alice.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(aliceObs.stop);
  const m = await sendMessage(bob, c, [alice, bob]);
  await barrier(() => aliceObs.has('record.created', m.id), 'Alice received Bob\'s message live');
  const record = aliceObs.events.find((x) => x.event === 'record.created' && x.id === m.id).payload.record;
  ctx.evidence.payloadRecordFields = Object.keys(record).sort();
  const author = record.author?.id ?? record.created_by;
  secure(author === bob.id, 'the realtime payload carries no Core-assigned sender');
});

/**
 * Conversation (Alice creator; Bob, Dave members) with one message each, then Alice removes Bob
 * as far as a v1.1.0 client can: the conversation's ACL and member_ids, and the ACL of her OWN
 * message. Only each message's creator can change that message's ACL.
 */
const revokeFixture = memo(async () => {
  const c = await createConversation(alice, [alice, bob, dave]);
  const all = [alice, bob, dave];
  const f = { c, mA: await sendMessage(alice, c, all), mB: await sendMessage(bob, c, all), mD: await sendMessage(dave, c, all) };
  f.bobObs = await observe(A, bob.token, 'messages', { conversation_id: c }, rt);
  f.aliceObs = await observe(A, alice.token, 'messages', { conversation_id: c }, rt);
  globalCleanup.push(f.bobObs.stop, f.aliceObs.stop); // also stopped by SEC-REVOKE-04, their last user
  const remaining = { read: { app_users: [alice.id, dave.id] }, write: { app_users: [alice.id] } };
  must(await api(A, { method: 'PUT', path: recPath(col.conversations, c), token: alice.token, body: { data: { member_ids: [alice.id, dave.id] }, acl: remaining } }), 200, 'remove Bob from the conversation');
  must(await api(A, { method: 'PUT', path: recPath(col.messages, f.mA.id), token: alice.token, body: { acl: remaining } }), 200, 'Alice re-scopes her own message');
  return f;
});

tcase('SEC-REVOKE-01', 'finding', 'After removal: the conversation and the messages its creator re-scoped are closed to the removed member', { expect: 'secure', finding: 'F1' }, async (ctx) => {
  const f = await revokeFixture();
  ctx.evidence.conversationGet = (await get(bob, col.conversations, f.c)).status;
  ctx.evidence.rescopedMessageGet = (await get(bob, col.messages, f.mA.id)).status;
  secure(ctx.evidence.conversationGet === 404 && ctx.evidence.rescopedMessageGet === 404, 'the removed member still reads the conversation or a re-scoped message');
});

tcase('SEC-REVOKE-02', 'finding', 'After removal: other members\' earlier messages are closed to the removed member', { expect: 'vulnerable', finding: 'F1', severity: 'High' }, async (ctx) => {
  const f = await revokeFixture();
  ctx.evidence.otherMemberMessageGet = (await get(bob, col.messages, f.mD.id)).status;
  ctx.evidence.inQuery = (await listMessages(bob, f.c)).items.some((r) => r.id === f.mD.id);
  secure(ctx.evidence.otherMemberMessageGet === 404 && !ctx.evidence.inQuery, `the removed member still reads another member's earlier message (GET ${ctx.evidence.otherMemberMessageGet}, in query: ${ctx.evidence.inQuery})`);
});

tcase('SEC-REVOKE-03', 'finding', 'After removal: the removed member\'s own messages are closed to them too', { expect: 'vulnerable', finding: 'F1', severity: 'High' }, async (ctx) => {
  const f = await revokeFixture();
  ctx.evidence.ownMessageGet = (await get(bob, col.messages, f.mB.id)).status;
  ctx.evidence.inQuery = (await listMessages(bob, f.c)).items.some((r) => r.id === f.mB.id);
  secure(ctx.evidence.ownMessageGet === 404 && !ctx.evidence.inQuery, `the removed member still reads their own message in the conversation (GET ${ctx.evidence.ownMessageGet}, in query: ${ctx.evidence.inQuery})`);
});

tcase('SEC-REVOKE-04', 'finding', 'After removal: the removed member receives no realtime events from the conversation', { expect: 'vulnerable', finding: 'F1', severity: 'High' }, async (ctx) => {
  const f = await revokeFixture();
  // Last user of the fixture's subscriptions: close them here, so no long-lived heartbeats
  // overlap later subscribes (Core updates its subscription registry without a lock).
  ctx.defer(f.bobObs.stop);
  ctx.defer(f.aliceObs.stop);
  must(await api(A, { method: 'PATCH', path: recPath(col.messages, f.mD.id), token: dave.token, body: { data: { body: `edited ${unique()}` } } }), 200, 'Dave edits his earlier message');
  await barrier(() => f.aliceObs.has('record.updated', f.mD.id), 'a remaining member received the update');
  ctx.evidence.removedMemberReceived = f.bobObs.events.filter((x) => x.id === f.mD.id).map((x) => x.event);
  secure(!ctx.evidence.removedMemberReceived.includes('record.updated'), 'the removed member received a live update of a message in the conversation');
});

tcase('SEC-REVOKE-05', 'finding', 'A member added later reads the complete history', { expect: 'vulnerable', finding: 'F1', severity: 'High' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const jA = await sendMessage(alice, c, [alice, bob]);
  const jB = await sendMessage(bob, c, [alice, bob]);
  const withDave = { read: { app_users: [alice.id, bob.id, dave.id] }, write: { app_users: [alice.id] } };
  must(await api(A, { method: 'PUT', path: recPath(col.conversations, c), token: alice.token, body: { data: { member_ids: [alice.id, bob.id, dave.id] }, acl: withDave } }), 200, 'add Dave');
  must(await api(A, { method: 'PUT', path: recPath(col.messages, jA.id), token: alice.token, body: { acl: withDave } }), 200, 'Alice re-scopes her own message');
  const seen = (await listMessages(dave, c)).items.map((r) => r.id);
  Object.assign(ctx.evidence, { conversationReadable: (await get(dave, col.conversations, c)).status === 200, historyVisible: seen.length, historyTotal: 2 });
  secure(seen.includes(jA.id) && seen.includes(jB.id), `the new member sees ${seen.length} of 2 earlier messages (only messages whose creator re-scoped them)`);
});

tcase('RT-DEDUP-01', 'finding', 'Two updates in the same second still deliver record.removed', { expect: 'hypothesis', finding: 'N3', severity: 'Medium', mayBeInconclusive: true }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  const bobObs = await observe(A, bob.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(bobObs.stop);
  const aliceObs = await observe(A, alice.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(aliceObs.stop);
  ctx.evidence.attempts = 0;
  for (let attempt = 0; attempt < 5; attempt++) {
    ctx.evidence.attempts++;
    const m = await sendMessage(alice, c, [alice, bob]);
    await barrier(() => bobObs.has('record.created', m.id), 'Bob received the message');
    await headroom(A.id, 2); // pacing must not separate the two updates
    while (Date.now() % 1000 > 150) await sleep(10); // start early in a second
    const u1 = must(await api(A, { method: 'PATCH', path: recPath(col.messages, m.id), token: alice.token, body: { data: { body: `edit ${unique()}` } } }), 200, 'first update');
    const u2 = must(await api(A, { method: 'PUT', path: recPath(col.messages, m.id), token: alice.token, body: { acl: { read: { app_users: [alice.id] }, write: { app_users: [alice.id] } } } }), 200, 'second update');
    if (u1.data.updated_at !== u2.data.updated_at) continue; // different seconds: no evidence either way
    const marker = await sendMessage(alice, c, [alice]);
    await barrier(() => aliceObs.has('record.created', marker.id), 'a later queued event was delivered');
    Object.assign(ctx.evidence, {
      sameSecond: true,
      bobReceived: bobObs.events.filter((x) => x.id === m.id).map((x) => x.event),
      aliceUpdates: aliceObs.events.filter((x) => x.id === m.id && x.event === 'record.updated').length,
      bobRestAfter: (await get(bob, col.messages, m.id)).status,
    });
    secure(ctx.evidence.bobReceived.includes('record.removed'), `the second update in the same second produced no record.removed for the member it removed (Bob received: ${ctx.evidence.bobReceived.join(', ')}; Alice received ${ctx.evidence.aliceUpdates} of 2 updates; REST still answers ${ctx.evidence.bobRestAfter})`);
    return;
  }
  inconclusive('the two updates never landed in the same second in 5 attempts');
});

// ACL input (F4) and public keys (N1)

const probeCreate = (user, acl, extra = {}) => api(A, {
  method: 'POST', path: recPath(col.acl_probe), token: user.token,
  body: { data: { note: `probe ${unique()}` }, ...(acl === undefined ? {} : { acl }), ...extra },
});

/** Creates as Alice with `acl`, then reports whether Bob (no grant) can read the record. */
async function aclShape(ctx, acl) {
  const res = await probeCreate(alice, acl);
  ctx.evidence.createStatus = res.status;
  if (res.status !== 201) return { created: false, otherUserStatus: null };
  const id = track(col.acl_probe, res.json.data, alice).id;
  ctx.evidence.otherUserGet = (await get(bob, col.acl_probe, id)).status;
  return { created: true, otherUserStatus: ctx.evidence.otherUserGet };
}

for (const [id, title, acl] of [
  ['SEC-ACL-01', 'An ACL with only `write` does not make the record readable by other users', () => ({ write: { app_users: [alice.id] } })],
  ['SEC-ACL-02', 'An ACL with `read: null` does not make the record readable by other users', () => ({ read: null, write: { app_users: [alice.id] } })],
  ['SEC-ACL-03', 'An ACL with only `field_access` does not make the record readable by other users', () => ({ field_access: { readonly_fields: { app_users: {} } } })],
]) {
  tcase(id, 'finding', title, { expect: 'vulnerable', finding: 'F4', severity: 'High' }, async (ctx) => {
    const r = await aclShape(ctx, acl());
    secure(!r.created || r.otherUserStatus === 404, `another app user without a grant read the record (HTTP ${r.otherUserStatus})`);
  });
}

tcase('SEC-ACL-04', 'finding', 'Updating a private record\'s ACL to null does not make it readable by other users', { expect: 'vulnerable', finding: 'F4', severity: 'High' }, async (ctx) => {
  const res = await probeCreate(alice, undefined);
  const id = track(col.acl_probe, must(res, 201, 'owner-scoped record').data, alice).id;
  if ((await get(bob, col.acl_probe, id)).status !== 404) throw new Error('precondition: the owner-scoped record is readable by another user before the update');
  ctx.evidence.updateStatus = (await api(A, { method: 'PUT', path: recPath(col.acl_probe, id), token: alice.token, body: { acl: null } })).status;
  ctx.evidence.otherUserGet = (await get(bob, col.acl_probe, id)).status;
  secure(ctx.evidence.otherUserGet === 404, `after the update another app user reads the record (HTTP ${ctx.evidence.otherUserGet})`);
});

tcase('SEC-ACL-05', 'finding', 'Malformed ACL input fails closed (rejected, or stored owner-only)', { expect: 'secure' }, async (ctx) => {
  const shapes = {
    aclString: 'public',
    readString: { read: 'everyone' },
    readUserNotInteger: { read: { app_users: ['abc'] } },
    readPublicNotBoolean: { read: { public: 'yes' } },
    readUnknownKey: { read: { everyone: true } },
    readNegativeUser: { read: { app_users: [-5] } },
  };
  const open = [];
  for (const [name, acl] of Object.entries(shapes)) {
    const res = await probeCreate(alice, acl);
    if (res.status === 422) { ctx.evidence[name] = 'rejected 422'; continue; }
    if (res.status !== 201) { ctx.evidence[name] = `HTTP ${res.status}`; open.push(name); continue; }
    const id = track(col.acl_probe, res.json.data, alice).id;
    const other = (await get(bob, col.acl_probe, id)).status;
    ctx.evidence[name] = other === 404 ? 'stored owner-only' : `stored, another user reads it (HTTP ${other})`;
    if (other !== 404) open.push(name);
  }
  secure(open.length === 0, `failed open: ${open.join(', ')}`);
});

tcase('SEC-ACL-06', 'finding', 'An explicit `read.public: true` grant lets other app users read the record', { expect: 'secure' }, async (ctx) => {
  const r = await aclShape(ctx, { read: { public: true }, write: { app_users: [alice.id] } });
  ctx.evidence.publicKeyGet = r.created ? (await api(A, { path: recPath(col.acl_probe, created.at(-1).id) })).status : null;
  if (ctx.evidence.publicKeyGet === 404) {
    observations.push('SEC-ACL-06: on a public-read collection, a public key cannot read a record marked `read.public: true`, yet it can read one with no `read` key at all (SEC-PUBKEY-01). "Explicitly public" and "no grant" are inverted for public keys; the 1.2.0 ACL design should define public semantics once for every principal.');
  }
  secure(r.created && r.otherUserStatus === 200, `an explicitly public record is not readable by another app user (HTTP ${r.otherUserStatus})`);
});

tcase('SEC-PUBKEY-01', 'finding', 'A public app key never sees a record\'s owner id or ACL', { expect: 'vulnerable', finding: 'N1', severity: 'Medium' }, async (ctx) => {
  // A record a public key can read in v1.1.0: no `read` key (finding F4), public-read collection.
  const res = await probeCreate(alice, { write: { app_users: [alice.id] } });
  const id = track(col.acl_probe, must(res, 201, 'record without a read grant').data, alice).id;
  const anon = await api(A, { path: recPath(col.acl_probe, id) }); // public client key, no session
  ctx.evidence.publicKeyGet = anon.status;
  if (anon.status !== 200) return; // not readable at all: nothing exposed
  const rec = anon.json.data;
  ctx.evidence.fields = Object.keys(rec).sort();
  ctx.evidence.ownerIdExposed = 'created_by' in rec;
  ctx.evidence.aclExposed = 'acl' in rec;
  secure(!ctx.evidence.ownerIdExposed && !ctx.evidence.aclExposed, 'a public key reads the owner\'s app-user id and the ACL (with app-user ids)');
});

// Identifier disclosure (F6)

const missingRecordId = () => seenMax + 1_000_000;
const missingUserId = () => Math.max(alice.id, bob.id, carol.id, dave.id) + 1_000_000;

tcase('SEC-ORACLE-01', 'finding', 'An invalid update answers the same for an unreadable record and a missing one', { expect: 'vulnerable', finding: 'F6', severity: 'Low' }, async (ctx) => {
  const f = await isoFixture();
  ctx.evidence.existingUnreadable = (await api(A, { method: 'PUT', path: recPath(col.messages, f.mA.id), token: carol.token, body: { data: 1 } })).status;
  ctx.evidence.missing = (await api(A, { method: 'PUT', path: recPath(col.messages, missingRecordId()), token: carol.token, body: { data: 1 } })).status;
  secure(ctx.evidence.existingUnreadable === ctx.evidence.missing, `HTTP ${ctx.evidence.existingUnreadable} for an existing record the caller cannot read, ${ctx.evidence.missing} for a missing one`);
});

async function relationProbe(ctx, field, existing, missing) {
  const create = async (value) => {
    const res = await api(A, { method: 'POST', path: recPath(col.relation_probe), token: carol.token, body: { data: { label: `probe ${unique()}`, [field]: value } } });
    if (res.status === 201) track(col.relation_probe, res.json.data, carol);
    return res.status;
  };
  ctx.evidence.existingUnreadable = await create(existing);
  ctx.evidence.missing = await create(missing);
  secure(ctx.evidence.existingUnreadable === ctx.evidence.missing, `HTTP ${ctx.evidence.existingUnreadable} for an existing target the caller cannot read, ${ctx.evidence.missing} for a missing one`);
}

tcase('SEC-ORACLE-02', 'finding', 'A relation to a record answers the same whether the unreadable target exists or not', { expect: 'vulnerable', finding: 'F6', severity: 'Low' }, async (ctx) => {
  const f = await isoFixture();
  await relationProbe(ctx, 'conv_ref', f.c, missingRecordId());
});

tcase('SEC-ORACLE-03', 'finding', 'A relation to an app user answers the same whether the user exists or not', { expect: 'vulnerable', finding: 'F6', severity: 'Low' }, async (ctx) => {
  await relationProbe(ctx, 'user_ref', alice.id, missingUserId());
});

tcase('SEC-ORACLE-04', 'finding', 'Get and delete answer the same for an unreadable record and a missing one', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  const a = await get(carol, col.messages, f.mA.id);
  const b = await get(carol, col.messages, missingRecordId());
  const e = ctx.evidence;
  Object.assign(e, { getExisting: a.status, getMissing: b.status, sameMessage: a.json?.message === b.json?.message });
  e.deleteExisting = (await api(A, { method: 'DELETE', path: recPath(col.messages, f.mA.id), token: carol.token })).status;
  e.deleteMissing = (await api(A, { method: 'DELETE', path: recPath(col.messages, missingRecordId()), token: carol.token })).status;
  secure(e.getExisting === 404 && e.getMissing === 404 && e.sameMessage, 'get distinguishes an unreadable record from a missing one');
  secure(e.deleteExisting === e.deleteMissing && rejected(e.deleteExisting), 'delete distinguishes an unreadable record from a missing one');
});

// Rate limits (F5): separate apps, run last, never paced.

tcase('SEC-RATE-01', 'finding', 'One user exhausting their budget does not throttle another user of the app', { expect: 'vulnerable', finding: 'F5', severity: 'Medium', mayBeInconclusive: true }, async (ctx) => {
  const u1 = await signUp(RATE_A, 'RateOne', runId);
  const u2 = await signUp(RATE_A, 'RateTwo', runId);
  globalCleanup.push(() => api(RATE_A, { method: 'POST', path: '/auth/logout', token: u1.token }), () => api(RATE_A, { method: 'POST', path: '/auth/logout', token: u2.token }));
  const path = `${recPath(RATE_A.cols.pings)}?limit=1`;
  let n = 0; let first429 = null;
  while (n < 400) {
    const r = await api(RATE_A, { path, token: u1.token, retry429: false });
    n++;
    if (r.status === 429) { first429 = n; ctx.evidence.retryAfter = r.retryAfter; break; }
    if (r.status !== 200) throw new Error(`unexpected HTTP ${r.status} while spending the budget`);
  }
  if (first429 === null) inconclusive(`no 429 after ${n} requests`);
  ctx.evidence.requestsBefore429 = first429 - 1;
  ctx.evidence.otherUserStatus = (await api(RATE_A, { path, token: u2.token, retry429: false })).status;
  secure(ctx.evidence.otherUserStatus !== 429, `after one user made ${first429 - 1} requests, a different user of the app is refused with 429`);
});

tcase('SEC-RATE-02', 'finding', 'Unauthenticated requests do not consume an app\'s authenticated budget', { expect: 'hypothesis', finding: 'F5', severity: 'Medium' }, async (ctx) => {
  const u = await signUp(RATE_B, 'RateThree', runId);
  globalCleanup.push(() => api(RATE_B, { method: 'POST', path: '/auth/logout', token: u.token }));
  const path = `${recPath(RATE_B.cols.pings)}?limit=1`;
  const statuses = {};
  for (let i = 0; i < 150; i++) {
    const r = await api(RATE_B, { path, key: null, retry429: false });
    statuses[r.status] = (statuses[r.status] ?? 0) + 1;
  }
  ctx.evidence.unauthenticatedStatuses = statuses;
  ctx.evidence.userStatus = (await api(RATE_B, { path, token: u.token, retry429: false })).status;
  secure(ctx.evidence.userStatus !== 429, 'after 150 unauthenticated requests, a signed-in user of the app is refused with 429');
});

// ---- run --------------------------------------------------------------------------------

const results = [];
const meta = { suite: 'chat-security-qualification', runId, coreSha: process.env.CORE_SHA ?? 'unknown', startedAt: new Date().toISOString() };
console.log('== Chat SECURITY QUALIFICATION (baseline; NOT a release gate). Every case asserts the TARGET secure behaviour.');

try {
  alice = await signUp(A, 'Alice', runId);
  bob = await signUp(A, 'Bob', runId);
  carol = await signUp(A, 'Carol', runId);
  dave = await signUp(A, 'Dave', runId);
} catch (e) {
  console.error(`chat security: setup failed: ${e.message}`);
  results.push({ id: 'SETUP', group: 'setup', title: 'Sign up Alice, Bob, Carol and Dave', expect: 'secure', classification: 'FAIL', message: e.message, evidence: {}, ms: 0 });
}

for (const c of alice && bob && carol && dave ? cases : []) {
  const cleanups = [];
  const ctx = { evidence: {}, defer: (fn) => cleanups.push(fn) };
  const t0 = Date.now();
  let outcome;
  try {
    await c.fn(ctx);
    outcome = { kind: 'ok', message: '' };
  } catch (e) {
    if (e instanceof Violation) outcome = { kind: 'violation', message: e.message };
    else if (e instanceof Inconclusive) outcome = { kind: 'inconclusive', message: e.message };
    else outcome = { kind: 'error', message: `ERROR (harness or environment): ${e.message}` };
  } finally {
    for (const fn of cleanups.reverse()) { try { await fn(); } catch { /* best effort */ } }
  }
  const classification = classify(c, outcome);
  const message = classification === 'XPASS' ? `the documented ${c.finding} vulnerability did not reproduce: review` : outcome.message;
  results.push({ id: c.id, group: c.group, title: c.title, expect: c.expect, finding: c.finding ?? null, severity: c.severity ?? null, classification, message, evidence: ctx.evidence, ms: Date.now() - t0 });
  console.log(`${classification.padEnd(12)} ${c.id.padEnd(15)} ${c.title}${message ? ` -- ${message}` : ''}`);
}

for (const fn of globalCleanup) { try { await fn(); } catch { /* best effort */ } }
if ((process.env.CHAT_CLEANUP ?? (process.env.CI ? 'sessions' : 'full')) === 'full') {
  for (const r of created.reverse()) {
    try { await api(A, { method: 'DELETE', path: recPath(r.colId, r.id), token: r.token }); } catch { /* best effort */ }
  }
}
for (const u of [alice, bob, carol, dave].filter(Boolean)) {
  try { await api(A, { method: 'POST', path: '/auth/logout', token: u.token, body: { delete_installation: false } }); } catch { /* best effort */ }
}

meta.finishedAt = new Date().toISOString();
meta.throttle = throttleStats;
const { summary, gate } = writeReports(OUT_DIR, meta, results, observations);
const vulns = results.filter((r) => r.classification === 'XFAIL');
console.log(`\n== KNOWN VULNERABILITIES REPRODUCED AT RUNTIME: ${vulns.length}`);
for (const r of vulns) console.log(`   ${r.finding} (${r.severity}) ${r.id}: ${r.message}`);
console.log(`== Results: ${Object.entries(summary).map(([k, v]) => `${k} ${v}`).join(', ')} (total ${results.length})`);
console.log(`== SECURE-CHAT RELEASE GATE: ${gate.status}${gate.reasons.length ? ` -- ${gate.reasons.join('; ')}` : ''}`);
console.log(`== Reports: ${OUT_DIR}/security-findings.md, security-findings.json, junit.xml`);
process.exit(summary.FAIL || summary.XPASS ? 1 : 0);
