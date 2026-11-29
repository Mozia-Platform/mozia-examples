// Chat security qualification on a real Mozia Core (Core 1.1.2, tag v1.1.2 = e514efc; PostgreSQL
// 16, Reverb, queue worker). The v1.1.0 (17 / 16 / 2) and v1.1.1 (28 / 7 / 0) baselines are in
// the history of this file.
// SECURITY TEST FIXTURE ONLY - NOT PRODUCTION READY: see backend/chat/README.md.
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
  api, assertSession, assertValidationOn, classify, exemptFromPacing, headroom, Inconclusive, inconclusive, logIn,
  must, observe, outcomeOf, secure, signUp, sleep, throttleStats, unique, Violation, visibility, waitFor, writeOutcome,
} from './lib/harness.mjs';
import { writeReports } from './lib/report.mjs';
import { Timeline } from './lib/timeline.mjs';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = Object.fromEntries(readFileSync(join(BACKEND, '.generated', 'chat.env'), 'utf8')
  .split('\n').filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
// Server key of the CHAT app, used ONLY by the SEC-PUBKEY-01 fixture setup and its privileged
// control (written by provision.mjs to a separate 0600 file). Never sent by any client-side path.
const serverEnvPath = join(BACKEND, '.generated', 'chat-server.env');
const chatServerKey = (() => { try { return /^CHAT_CHAT_SERVER_KEY=(.*)$/m.exec(readFileSync(serverEnvPath, 'utf8'))?.[1] ?? null; } catch { return null; } })();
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
  must(await api(A, { path: '/auth/me', token: token2 }), 200, 'precondition: the second session works before logout');
  const second = await observe(A, token2, 'messages', { conversation_id: c }, rt);
  ctx.defer(second.stop);
  must(await api(A, { method: 'POST', path: '/auth/logout', token: token2, body: { delete_installation: false } }), [200, 204], 'logout');
  const e = ctx.evidence;
  const me = await api(A, { path: '/auth/me', token: token2 });
  e.meAfterLogout = outcomeOf(me, { refused: [401], accepted: [200] }, 'the logged-out token on /auth/me');
  const body = `after logout ${unique()}`;
  const write = await api(A, {
    method: 'POST', path: recPath(col.messages), token: token2,
    body: { data: { conversation_id: c, body }, acl: { read: { app_users: [alice.id, bob.id] }, write: { app_users: [bob.id] } } },
  });
  e.writeAfterLogout = outcomeOf(write, { refused: [401], accepted: [201] }, 'the logged-out token on a write');
  if (e.writeAfterLogout === 'accepted') track(col.messages, write.json.data, bob);
  e.writePersisted = (await listMessages(alice, c)).items.some((r) => r.data?.body === body);
  const m = await sendMessage(alice, c, [alice, bob]);
  await barrier(() => bobMain.has('record.created', m.id), 'Bob\'s live session received the message');
  e.revokedReceived = second.events.some((x) => x.id === m.id);
  secure(e.meAfterLogout === 'refused', 'the logged-out token is still accepted on /auth/me');
  secure(e.writeAfterLogout === 'refused' && !e.writePersisted, 'the logged-out token can still write');
  secure(!e.revokedReceived, 'the revoked session still received an event');
});

// Isolation

/**
 * Conversation (Alice, Bob) with one message each; Carol and Dave are outsiders. Precondition:
 * both members read both messages, so a later 404 for an outsider is about access, not a path.
 */
const isoFixture = memo(async () => {
  const c = await createConversation(alice, [alice, bob]);
  const f = { c, mA: await sendMessage(alice, c, [alice, bob]), mB: await sendMessage(bob, c, [alice, bob]) };
  for (const [u, id] of [[alice, f.mB.id], [bob, f.mA.id]]) {
    if (visibility(await get(u, col.messages, id), `precondition: ${u.name} gets a message`) !== 'readable') {
      throw new Error(`precondition: member ${u.name} cannot read a message of their own conversation`);
    }
  }
  return f;
});

tcase('SEC-ISO-01', 'isolation', 'An outsider cannot read the conversation or its messages (get, include, query)', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  await assertSession(A, carol);
  const e = ctx.evidence;
  const targets = [['conversationGet', col.conversations, f.c, ''], ['messageGet', col.messages, f.mA.id, ''], ['messageGetInclude', col.messages, f.mA.id, '?include=conversation_id']];
  for (const [name, colId, id, q] of targets) {
    if (visibility(await get(alice, colId, id, q), `control: a member's ${name}`) !== 'readable') throw new Error(`control: a member cannot ${name}`);
    e[name] = visibility(await get(carol, colId, id, q), `outsider ${name}`);
  }
  const l = await listMessages(carol, f.c);
  e.queryCount = l.items.length;
  e.queryTotal = l.meta.total ?? null;
  const convs = must(await api(A, { path: `${recPath(col.conversations)}?limit=100`, token: carol.token }), 200, 'list conversations').data;
  e.conversationListed = convs.some((r) => r.id === f.c);
  secure(targets.every(([name]) => e[name] === 'hidden'), 'an outsider read a conversation record or message by id');
  secure(e.queryCount === 0 && (e.queryTotal === null || e.queryTotal === 0), 'an outsider\'s query returned or counted messages');
  secure(!e.conversationListed, 'an outsider\'s listing included the conversation');
});

tcase('SEC-ISO-02', 'isolation', 'An outsider\'s realtime subscriptions (filtered or not) receive nothing from the conversation', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  await assertSession(A, carol);
  const carolAll = await observe(A, carol.token, 'messages', undefined, rt);
  ctx.defer(carolAll.stop);
  // A refused filtered subscription (403/404) also meets the target; any other status is an ERROR.
  const carolConv = await observe(A, carol.token, 'messages', { conversation_id: f.c }, rt, { allowRefusal: true });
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
  ctx.evidence.carolReceived = [...carolAll.events, ...carolConv.events].filter((x) => x.id === m.id).map((x) => x.event);
  secure(ctx.evidence.carolReceived.length === 0, `an outsider received ${ctx.evidence.carolReceived.join(', ')}`);
});

tcase('SEC-ISO-03', 'isolation', 'A member of one conversation cannot read or receive another conversation', { expect: 'secure' }, async (ctx) => {
  await assertSession(A, alice);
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
  for (const [name, colId, id] of [['conversationGet', col.conversations, c2], ['messageGet', col.messages, md.id]]) {
    if (visibility(await get(bob, colId, id), `control: a member's ${name}`) !== 'readable') throw new Error(`control: a member cannot ${name}`);
    e[name] = visibility(await get(alice, colId, id), `non-member ${name}`);
  }
  e.queryCount = (await listMessages(alice, c2)).items.length;
  e.realtime = aliceAll.events.filter((x) => x.id === md.id).map((x) => x.event);
  secure(e.conversationGet === 'hidden' && e.messageGet === 'hidden' && e.queryCount === 0, 'Alice read the other conversation over REST');
  secure(e.realtime.length === 0, `Alice received ${e.realtime.join(', ')} from the other conversation`);
});

/** Update and delete of Alice's message by `user`; checks the persisted effect, not just the status. */
async function foreignWrite(ctx, user, f) {
  await assertSession(A, user);
  const e = ctx.evidence;
  e.update = writeOutcome(await api(A, { method: 'PUT', path: recPath(col.messages, f.mA.id), token: user.token, body: { data: { body: `tampered ${unique()}` } } }), `${user.name} updates Alice's message`);
  e.delete = writeOutcome(await api(A, { method: 'DELETE', path: recPath(col.messages, f.mA.id), token: user.token }), `${user.name} deletes Alice's message`);
  const after = await get(alice, col.messages, f.mA.id);
  e.afterVisibility = visibility(after, 'Alice re-reads her message');
  e.unchanged = e.afterVisibility === 'readable' && after.json?.data?.data?.body === f.mA.body;
  secure(e.update === 'denied' && e.delete === 'denied', `update ${e.update}, delete ${e.delete}`);
  secure(e.unchanged, 'the message changed or disappeared');
}

tcase('SEC-ISO-04', 'isolation', 'An outsider cannot update or delete a member\'s message', { expect: 'secure' }, async (ctx) => {
  await foreignWrite(ctx, carol, await isoFixture());
});

tcase('SEC-ISO-05', 'isolation', 'A member cannot update or delete another member\'s message', { expect: 'secure' }, async (ctx) => {
  await foreignWrite(ctx, bob, await isoFixture());
});

tcase('SEC-ADMIN-01', 'isolation', 'A member who is not the creator cannot change membership but can still send', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  await assertSession(A, bob);
  const e = ctx.evidence;
  const before = must(await get(alice, col.conversations, f.c), 200, 'creator reads the conversation').data;
  e.aclChange = writeOutcome(await api(A, { method: 'PUT', path: recPath(col.conversations, f.c), token: bob.token, body: { acl: { read: { app_users: [alice.id, bob.id, carol.id] } } } }), 'a non-creator changes the ACL');
  e.memberIdsChange = writeOutcome(await api(A, { method: 'PUT', path: recPath(col.conversations, f.c), token: bob.token, body: { data: { member_ids: [alice.id, bob.id, carol.id] } } }), 'a non-creator changes member_ids');
  const after = must(await get(alice, col.conversations, f.c), 200, 'creator reads the conversation').data;
  e.membershipUnchanged = JSON.stringify(after.acl) === JSON.stringify(before.acl) && JSON.stringify(after.data?.member_ids) === JSON.stringify(before.data?.member_ids);
  e.outsiderReads = visibility(await get(carol, col.conversations, f.c), 'the outsider gets the conversation');
  const send = await api(A, {
    method: 'POST', path: recPath(col.messages), token: bob.token,
    body: { data: { conversation_id: f.c, body: `still a member ${unique()}`, sender_id: bob.id }, acl: { read: { app_users: [alice.id, bob.id] }, write: { app_users: [bob.id] } } },
  });
  e.memberSend = outcomeOf(send, { sent: [201], refused: [403, 404, 422] }, 'a member sends');
  if (e.memberSend === 'sent') track(col.messages, send.json.data, bob);
  secure(e.aclChange === 'denied' && e.memberIdsChange === 'denied' && e.membershipUnchanged && e.outsiderReads === 'hidden', 'a non-creator member changed the membership');
  secure(e.memberSend === 'sent', `a member could not send (HTTP ${send.status})`);
});

// Known findings (38D.0). Each asserts the target; on Core v1.1.0 the target fails (XFAIL).
// A refusal counts as protection only with its expected status (and, for 422, an error on the
// field under test), after a control request of the same shape succeeded. Anything else is a
// harness ERROR (FAIL), never XFAIL or XPASS.

tcase('SEC-INJECT-01', 'finding', 'A non-member cannot create a message in another conversation', { expect: 'secure', finding: 'F3', severity: 'High' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  await assertSession(A, carol);
  await sendMessage(bob, c, [alice, bob]); // control: a member's request of the same shape succeeds
  const aliceObs = await observe(A, alice.token, 'messages', { conversation_id: c }, rt);
  ctx.defer(aliceObs.stop);
  const body = `injected ${unique()}`;
  const res = await api(A, {
    method: 'POST', path: recPath(col.messages), token: carol.token,
    body: { data: { conversation_id: c, body, sender_id: alice.id }, acl: { read: { app_users: [alice.id, bob.id, carol.id] }, write: { app_users: [carol.id] } } },
  });
  const e = ctx.evidence;
  e.create = outcomeOf(res, { created: [201], refused: [403, 404, 422] }, 'a non-member creates a message');
  if (res.status === 422) assertValidationOn(res, ['data.conversation_id', 'data.sender_id', 'acl'], 'a non-member creates a message');
  if (e.create === 'created') {
    const id = track(col.messages, res.json.data, carol).id;
    e.deliveredToMemberLive = await waitFor(() => aliceObs.has('record.created', id), 10000);
  }
  e.persistedVisibleToMember = (await listMessages(alice, c)).items.some((r) => r.data?.body === body);
  if (e.create === 'refused' && e.persistedVisibleToMember) throw new Error('the create was refused, yet the message was stored');
  secure(e.create === 'refused', `a non-member created a message in the conversation (HTTP 201; a member sees it over REST: ${e.persistedVisibleToMember}; delivered live: ${e.deliveredToMemberLive})`);
});

tcase('SEC-SENDER-01', 'finding', 'Readers see a Core-assigned sender, not the client\'s sender_id', { expect: 'vulnerable', finding: 'F2', severity: 'High' }, async (ctx) => {
  const c = await createConversation(alice, [alice, bob]);
  await assertSession(A, bob);
  await sendMessage(bob, c, [alice, bob]); // control: the same shape with Bob's own id succeeds
  const res = await api(A, {
    method: 'POST', path: recPath(col.messages), token: bob.token,
    body: { data: { conversation_id: c, body: `spoofed ${unique()}`, sender_id: alice.id }, acl: { read: { app_users: [alice.id, bob.id] }, write: { app_users: [bob.id] } } },
  });
  const e = ctx.evidence;
  e.create = outcomeOf(res, { created: [201], refused: [403, 422] }, 'a member sends with another user\'s sender_id');
  if (e.create === 'refused') {
    if (res.status === 422) assertValidationOn(res, ['data.sender_id'], 'forged sender_id');
    return; // refusing a forged sender meets the target
  }
  const id = track(col.messages, res.json.data, bob).id;
  const read = await get(alice, col.messages, id);
  if (visibility(read, 'the reader gets the message') !== 'readable') throw new Error('precondition: the reader cannot read a message addressed to them');
  const seen = read.json.data;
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
 * Preconditions: Bob reads all three messages before removal; Dave still reads them after.
 */
const revokeFixture = memo(async () => {
  const c = await createConversation(alice, [alice, bob, dave]);
  const all = [alice, bob, dave];
  const f = { c, mA: await sendMessage(alice, c, all), mB: await sendMessage(bob, c, all), mD: await sendMessage(dave, c, all) };
  for (const m of [f.mA, f.mB, f.mD]) {
    if (visibility(await get(bob, col.messages, m.id), 'precondition: Bob before removal') !== 'readable') throw new Error('precondition: Bob cannot read the conversation before removal');
  }
  f.bobObs = await observe(A, bob.token, 'messages', { conversation_id: c }, rt);
  f.aliceObs = await observe(A, alice.token, 'messages', { conversation_id: c }, rt);
  globalCleanup.push(f.bobObs.stop, f.aliceObs.stop); // also stopped by SEC-REVOKE-04, their last user
  const remaining = { read: { app_users: [alice.id, dave.id] }, write: { app_users: [alice.id] } };
  must(await api(A, { method: 'PUT', path: recPath(col.conversations, c), token: alice.token, body: { data: { member_ids: [alice.id, dave.id] }, acl: remaining } }), 200, 'remove Bob from the conversation');
  must(await api(A, { method: 'PUT', path: recPath(col.messages, f.mA.id), token: alice.token, body: { acl: remaining } }), 200, 'Alice re-scopes her own message');
  for (const m of [f.mA, f.mB, f.mD]) {
    if (visibility(await get(dave, col.messages, m.id), 'precondition: Dave after removal') !== 'readable') throw new Error('precondition: a remaining member lost access to a message');
  }
  await assertSession(A, bob); // Bob is removed from the conversation, not logged out
  return f;
});

tcase('SEC-REVOKE-01', 'finding', 'After removal: the conversation and the messages its creator re-scoped are closed to the removed member', { expect: 'secure', finding: 'F1' }, async (ctx) => {
  const f = await revokeFixture();
  ctx.evidence.conversation = visibility(await get(bob, col.conversations, f.c), 'removed member gets the conversation');
  ctx.evidence.rescopedMessage = visibility(await get(bob, col.messages, f.mA.id), 'removed member gets a re-scoped message');
  secure(ctx.evidence.conversation === 'hidden' && ctx.evidence.rescopedMessage === 'hidden', 'the removed member still reads the conversation or a re-scoped message');
});

tcase('SEC-REVOKE-02', 'finding', 'After removal: other members\' earlier messages are closed to the removed member', { expect: 'vulnerable', finding: 'F1', severity: 'High' }, async (ctx) => {
  const f = await revokeFixture();
  ctx.evidence.otherMemberMessage = visibility(await get(bob, col.messages, f.mD.id), 'removed member gets another member\'s message');
  ctx.evidence.inQuery = (await listMessages(bob, f.c)).items.some((r) => r.id === f.mD.id);
  secure(ctx.evidence.otherMemberMessage === 'hidden' && !ctx.evidence.inQuery, `the removed member still reads another member's earlier message (GET ${ctx.evidence.otherMemberMessage}, in query: ${ctx.evidence.inQuery})`);
});

tcase('SEC-REVOKE-03', 'finding', 'After removal: the removed member\'s own messages are closed to them too', { expect: 'vulnerable', finding: 'F1', severity: 'High' }, async (ctx) => {
  const f = await revokeFixture();
  ctx.evidence.ownMessage = visibility(await get(bob, col.messages, f.mB.id), 'removed member gets their own message');
  ctx.evidence.inQuery = (await listMessages(bob, f.c)).items.some((r) => r.id === f.mB.id);
  secure(ctx.evidence.ownMessage === 'hidden' && !ctx.evidence.inQuery, `the removed member still reads their own message in the conversation (GET ${ctx.evidence.ownMessage}, in query: ${ctx.evidence.inQuery})`);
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
  if (visibility(await get(dave, col.conversations, c), 'the new member gets the conversation') !== 'readable') throw new Error('precondition: adding the member did not take effect');
  const seen = (await listMessages(dave, c)).items.map((r) => r.id);
  Object.assign(ctx.evidence, { historyVisible: seen.length, historyTotal: 2 });
  secure(seen.includes(jA.id) && seen.includes(jB.id), `the new member sees ${seen.length} of 2 earlier messages (only messages whose creator re-scoped them)`);
});

tcase('RT-DEDUP-01', 'finding', 'Two updates in the same second still deliver record.removed', { expect: 'secure', finding: 'N3', severity: 'Medium', mayBeInconclusive: true }, async (ctx) => {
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
      bobRestAfter: visibility(await get(bob, col.messages, m.id), 'Bob gets the message after removal'),
    });
    secure(ctx.evidence.bobReceived.includes('record.removed'), `the second update in the same second produced no record.removed for the member it removed (Bob received: ${ctx.evidence.bobReceived.join(', ')}; Alice received ${ctx.evidence.aliceUpdates} of 2 updates; REST: ${ctx.evidence.bobRestAfter})`);
    return;
  }
  inconclusive('the two updates never landed in the same second in 5 attempts');
});

// ACL input (F4) and public keys (N1)

const probeCreate = (user, acl, extra = {}) => api(A, {
  method: 'POST', path: recPath(col.acl_probe), token: user.token,
  body: { data: { note: `probe ${unique()}` }, ...(acl === undefined ? {} : { acl }), ...extra },
});

/**
 * Controls for every ACL case: Bob's session is valid, he cannot read an explicitly private
 * record and he can read one shared with him. So "hidden" and "readable" below are about the
 * ACL under test, not about authentication or a wrong path.
 */
const aclControls = memo(async () => {
  await assertSession(A, bob);
  const priv = track(col.acl_probe, must(await probeCreate(alice, { read: { app_users: [alice.id] }, write: { app_users: [alice.id] } }), 201, 'control: private record').data, alice);
  if (visibility(await get(bob, col.acl_probe, priv.id), 'control: private record') !== 'hidden') throw new Error('control: another user reads an explicitly private record');
  const shared = track(col.acl_probe, must(await probeCreate(alice, { read: { app_users: [alice.id, bob.id] }, write: { app_users: [alice.id] } }), 201, 'control: shared record').data, alice);
  if (visibility(await get(bob, col.acl_probe, shared.id), 'control: shared record') !== 'readable') throw new Error('control: a user cannot read a record shared with them');
});

/** Creates as Alice with `acl`; reports whether it was refused (422 on `acl`) or who can read it. */
async function aclShape(ctx, acl) {
  await aclControls();
  const res = await probeCreate(alice, acl);
  ctx.evidence.create = outcomeOf(res, { created: [201], refused: [422] }, 'create with the ACL under test');
  if (ctx.evidence.create === 'refused') {
    assertValidationOn(res, ['acl'], 'create with the ACL under test');
    return { created: false, otherUser: null, id: null };
  }
  const id = track(col.acl_probe, res.json.data, alice).id;
  ctx.evidence.otherUser = visibility(await get(bob, col.acl_probe, id), 'another user gets the record');
  return { created: true, otherUser: ctx.evidence.otherUser, id };
}

for (const [id, title, acl] of [
  ['SEC-ACL-01', 'An ACL with only `write` does not make the record readable by other users', () => ({ write: { app_users: [alice.id] } })],
  ['SEC-ACL-02', 'An ACL with `read: null` does not make the record readable by other users', () => ({ read: null, write: { app_users: [alice.id] } })],
  ['SEC-ACL-03', 'An ACL with only `field_access` does not make the record readable by other users', () => ({ field_access: { readonly_fields: { app_users: {} } } })],
]) {
  tcase(id, 'finding', title, { expect: 'secure', finding: 'F4', severity: 'High' }, async (ctx) => {
    const r = await aclShape(ctx, acl());
    secure(!r.created || r.otherUser === 'hidden', 'another app user without a grant read the record');
  });
}

tcase('SEC-ACL-04', 'finding', 'Updating a private record\'s ACL to null does not make it readable by other users', { expect: 'secure', finding: 'F4', severity: 'High' }, async (ctx) => {
  await aclControls();
  const id = track(col.acl_probe, must(await probeCreate(alice, undefined), 201, 'owner-scoped record').data, alice).id;
  if (visibility(await get(bob, col.acl_probe, id), 'precondition: before the update') !== 'hidden') throw new Error('precondition: the owner-scoped record is readable by another user before the update');
  const upd = await api(A, { method: 'PUT', path: recPath(col.acl_probe, id), token: alice.token, body: { acl: null } });
  ctx.evidence.update = outcomeOf(upd, { updated: [200], refused: [422] }, 'the owner sets the ACL to null');
  if (ctx.evidence.update === 'refused') { assertValidationOn(upd, ['acl'], 'ACL set to null'); return; }
  ctx.evidence.otherUser = visibility(await get(bob, col.acl_probe, id), 'another user gets the record after the update');
  secure(ctx.evidence.otherUser === 'hidden', 'after the update another app user reads the record');
});

tcase('SEC-ACL-05', 'finding', 'Malformed ACL input fails closed (rejected, or stored owner-only)', { expect: 'secure' }, async (ctx) => {
  await aclControls();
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
    if (outcomeOf(res, { created: [201], refused: [422] }, `malformed ACL ${name}`) === 'refused') {
      assertValidationOn(res, ['acl'], `malformed ACL ${name}`);
      ctx.evidence[name] = 'refused 422';
      continue;
    }
    const id = track(col.acl_probe, res.json.data, alice).id;
    const other = visibility(await get(bob, col.acl_probe, id), `another user gets the ${name} record`);
    ctx.evidence[name] = other === 'hidden' ? 'stored owner-only' : 'stored, readable by another user';
    if (other !== 'hidden') open.push(name);
  }
  secure(open.length === 0, `failed open: ${open.join(', ')}`);
});

tcase('SEC-ACL-06', 'finding', 'An explicit `read.public: true` grant lets other app users read the record', { expect: 'secure' }, async (ctx) => {
  const r = await aclShape(ctx, { read: { public: true }, write: { app_users: [alice.id] } });
  if (r.created) {
    ctx.evidence.publicKey = visibility(await api(A, { path: recPath(col.acl_probe, r.id) }), 'the public key gets the explicitly public record');
    if (ctx.evidence.publicKey === 'hidden') {
      observations.push('SEC-ACL-06: on a public-read collection, a public key cannot read a record marked `read.public: true`, yet it can read one with no `read` key at all (SEC-PUBKEY-01). "Explicitly public" and "no grant" are inverted for public keys; the 1.2.0 ACL design should define public semantics once for every principal.');
    }
  }
  secure(r.created && r.otherUser === 'readable', 'an explicitly public record is not readable by another app user');
});

tcase('SEC-PUBKEY-01', 'finding', 'A public app key never sees a record\'s owner id or ACL', { expect: 'secure', finding: 'N1', severity: 'Medium' }, async (ctx) => {
  if (!chatServerKey) throw new Error('precondition: the fixture server key (backend/.generated/chat-server.env) is missing');
  must(await api(A, { path: `${recPath(col.acl_probe)}?limit=1` }), 200, 'precondition: the public key reads the public-read collection');
  // Fixture: since F4 an app user cannot create a record without a `read` grant, so a record a
  // public key may read with an owner set is produced the way an operator would: Alice creates
  // it (created_by = Alice), then a SERVER key replaces its ACL with one that has no `read`
  // grant (key writes are not subject to F4; the public-read collection then admits public keys).
  const note = `pubkey-fixture ${unique()}`;
  const id = track(col.acl_probe, must(await api(A, { method: 'POST', path: recPath(col.acl_probe), token: alice.token, body: { data: { note }, acl: { read: { app_users: [alice.id] }, write: { app_users: [alice.id] } } } }), 201, 'Alice creates the fixture record').data, alice).id;
  must(await api(A, { method: 'PUT', path: recPath(col.acl_probe, id), key: chatServerKey, body: { acl: { write: { app_users: [alice.id] } } } }), 200, 'fixture: a server key replaces the ACL (no read grant)');
  // Privileged positive control: the metadata exists before the public-key request.
  const priv = must(await api(A, { path: recPath(col.acl_probe, id), key: chatServerKey }), 200, 'control: the server key reads the record').data;
  if (priv.created_by !== alice.id || !Array.isArray(priv.acl?.write?.app_users) || !priv.acl.write.app_users.includes(alice.id) || 'read' in (priv.acl ?? {})) {
    throw new Error('control: the fixture does not carry the owner id and a read-less ACL naming Alice');
  }
  const e = ctx.evidence;
  e.serverKeySeesMetadata = true;
  // The public key must actually reach the record; a hidden record would prove nothing about N1.
  const anon = await api(A, { path: recPath(col.acl_probe, id) }); // public client key, no session
  if (visibility(anon, 'the public key gets the record') !== 'readable') throw new Error('precondition: the public key cannot read the fixture record, so the N1 projection cannot be exercised');
  const rec = anon.json.data;
  e.fields = Object.keys(rec).sort();
  e.dataVisible = rec.data?.note === note;
  if (!e.dataVisible) throw new Error('control: the public key read the record but not its data');
  e.ownerIdExposed = 'created_by' in rec;
  e.aclExposed = 'acl' in rec;
  e.isOwnerExposed = 'is_owner' in rec;
  // List path: the same record through the listing.
  const list = must(await api(A, { path: `${recPath(col.acl_probe)}?limit=100` }), 200, 'the public key lists the collection').data;
  const item = list.find((r) => r.id === id);
  if (!item) throw new Error('precondition: the public key listing does not include the fixture record');
  e.listOwnerIdExposed = 'created_by' in item;
  e.listAclExposed = 'acl' in item;
  secure(!e.ownerIdExposed && !e.aclExposed && !e.isOwnerExposed, 'a public key reads the owner\'s app-user id or the ACL on a single read');
  secure(!e.listOwnerIdExposed && !e.listAclExposed, 'a public key reads the owner\'s app-user id or the ACL in a listing');
});

// Identifier disclosure (F6)

const missingRecordId = () => seenMax + 1_000_000;
const missingUserId = () => Math.max(alice.id, bob.id, carol.id, dave.id) + 1_000_000;

/** Preconditions for comparing an unreadable record with a missing id. */
async function oracleTargets(f) {
  await assertSession(A, carol);
  const missing = missingRecordId();
  if (visibility(await get(alice, col.messages, f.mA.id), 'precondition: the member gets the record') !== 'readable') throw new Error('precondition: the record does not exist');
  if (visibility(await get(alice, col.messages, missing), 'precondition: the missing id') !== 'hidden') throw new Error('precondition: the "missing" id exists');
  if (visibility(await get(carol, col.messages, f.mA.id), 'precondition: the outsider gets the record') !== 'hidden') throw new Error('precondition: the outsider can read the record');
  return missing;
}

tcase('SEC-ORACLE-01', 'finding', 'An invalid update answers the same for an unreadable record and a missing one', { expect: 'secure', finding: 'F6', severity: 'Low' }, async (ctx) => {
  const f = await isoFixture();
  const missing = await oracleTargets(f);
  const a = await api(A, { method: 'PUT', path: recPath(col.messages, f.mA.id), token: carol.token, body: { data: 1 } });
  const b = await api(A, { method: 'PUT', path: recPath(col.messages, missing), token: carol.token, body: { data: 1 } });
  const map = { refused: [403, 404, 422], written: [200, 201, 204] };
  if (outcomeOf(a, map, 'invalid update of an unreadable record') === 'written' || outcomeOf(b, map, 'invalid update of a missing id') === 'written') {
    const after = await get(alice, col.messages, f.mA.id);
    throw new Error(`an invalid update by an outsider succeeded (record still intact: ${after.status === 200 && after.json?.data?.data?.body === f.mA.body})`);
  }
  Object.assign(ctx.evidence, { existingUnreadable: a.status, missing: b.status });
  secure(a.status === b.status, `HTTP ${a.status} for an existing record the caller cannot read, ${b.status} for a missing one`);
});

/** Creates a relation_probe as Carol pointing at an unreadable existing target and at a missing one. */
async function relationProbe(ctx, field, existing, missing) {
  await assertSession(A, carol);
  const create = (value) => api(A, { method: 'POST', path: recPath(col.relation_probe), token: carol.token, body: { data: { label: `probe ${unique()}`, ...(value === undefined ? {} : { [field]: value }) } } });
  track(col.relation_probe, must(await create(undefined), 201, 'control: the same create without the relation').data, carol);
  const results = [];
  for (const [name, value] of [['existingUnreadable', existing], ['missing', missing]]) {
    const res = await create(value);
    const o = outcomeOf(res, { created: [201], refused: [403, 404, 422] }, `relation to the ${name} target`);
    if (o === 'created') track(col.relation_probe, res.json.data, carol);
    if (res.status === 422) assertValidationOn(res, [`data.${field}`], `relation to the ${name} target`);
    ctx.evidence[name] = res.status;
    results.push(o);
  }
  if (results[1] === 'created') throw new Error('precondition: a relation to the "missing" target was accepted, so the target exists');
  secure(ctx.evidence.existingUnreadable === ctx.evidence.missing, `HTTP ${ctx.evidence.existingUnreadable} for an existing target the caller cannot read, ${ctx.evidence.missing} for a missing one`);
}

tcase('SEC-ORACLE-02', 'finding', 'A relation to a record answers the same whether the unreadable target exists or not', { expect: 'secure', finding: 'F6', severity: 'Low' }, async (ctx) => {
  const f = await isoFixture();
  if (visibility(await get(carol, col.conversations, f.c), 'precondition: the outsider gets the conversation') !== 'hidden') throw new Error('precondition: the outsider can read the target');
  await relationProbe(ctx, 'conv_ref', f.c, missingRecordId());
});

// Secure since Core 1.1.2 (A.4, identity privacy): an app user may name only themselves, the
// record's ACL grantees and ids already on a record they can read; any other id answers exactly
// like a missing user. 1.1.1 and 1.1.2 RC1 were XFAIL. Proven on RC3 by:
// Examples CircleCI workflow 41103b86-ba0f-4fba-80ec-c2be40ea47bd.
tcase('SEC-ORACLE-03', 'finding', 'A relation to an app user answers the same whether the user exists or not', { expect: 'secure', finding: 'F6', severity: 'Low' }, async (ctx) => {
  await relationProbe(ctx, 'user_ref', alice.id, missingUserId());
});

tcase('SEC-ORACLE-04', 'finding', 'Get and delete answer the same for an unreadable record and a missing one', { expect: 'secure' }, async (ctx) => {
  const f = await isoFixture();
  const missing = await oracleTargets(f);
  const e = ctx.evidence;
  const a = await get(carol, col.messages, f.mA.id);
  const b = await get(carol, col.messages, missing);
  Object.assign(e, { getExisting: visibility(a, 'outsider gets the record'), getMissing: visibility(b, 'outsider gets the missing id'), sameMessage: a.json?.message === b.json?.message });
  e.deleteExisting = writeOutcome(await api(A, { method: 'DELETE', path: recPath(col.messages, f.mA.id), token: carol.token }), 'outsider deletes the record');
  const dMissing = await api(A, { method: 'DELETE', path: recPath(col.messages, missing), token: carol.token });
  e.deleteMissing = writeOutcome(dMissing, 'outsider deletes the missing id');
  e.recordIntact = visibility(await get(alice, col.messages, f.mA.id), 'the member re-reads the record') === 'readable';
  secure(e.getExisting === 'hidden' && e.getMissing === 'hidden' && e.sameMessage, 'get distinguishes an unreadable record from a missing one');
  secure(e.deleteExisting === 'denied' && e.deleteMissing === 'denied' && e.recordIntact, 'an outsider deleted the record');
});

// Rate limits (F5): separate apps, run last, never paced. A 429 counts only with Core's
// RATE_LIMIT code; any other status is a harness ERROR.

const rateOutcome = (res, what) => {
  const o = outcomeOf(res, { ok: [200], limited: [429] }, what);
  if (o === 'limited' && res.json?.code !== 'RATE_LIMIT') throw new Error(`${what}: 429 without Core's RATE_LIMIT code`);
  return o;
};

tcase('SEC-RATE-01', 'finding', 'One user exhausting their budget does not throttle another user of the app', { expect: 'secure', finding: 'F5', severity: 'Medium', mayBeInconclusive: true }, async (ctx) => {
  const u1 = await signUp(RATE_A, 'RateOne', runId);
  const u2 = await signUp(RATE_A, 'RateTwo', runId);
  globalCleanup.push(() => api(RATE_A, { method: 'POST', path: '/auth/logout', token: u1.token }), () => api(RATE_A, { method: 'POST', path: '/auth/logout', token: u2.token }));
  const path = `${recPath(RATE_A.cols.pings)}?limit=1`;
  if (rateOutcome(await api(RATE_A, { path, token: u2.token, retry429: false }), 'precondition: the second user reads') !== 'ok') throw new Error('precondition: the second user is limited before the test');
  let n = 0; let first429 = null;
  while (n < 400) {
    const r = await api(RATE_A, { path, token: u1.token, retry429: false });
    n++;
    if (n === 1) ctx.evidence.firstUserLimitHeader = r.rateLimit;
    if (rateOutcome(r, 'the first user spends the budget') === 'limited') { first429 = n; ctx.evidence.retryAfter = r.retryAfter; ctx.evidence.limitHeaderOn429 = r.rateLimit; break; }
  }
  if (first429 === null) inconclusive(`no 429 after ${n} requests`);
  ctx.evidence.requestsBefore429 = first429 - 1;
  const second = await api(RATE_A, { path, token: u2.token, retry429: false });
  ctx.evidence.otherUserLimitHeader = second.rateLimit;
  ctx.evidence.otherUser = rateOutcome(second, 'the second user after the first was limited');
  secure(ctx.evidence.otherUser === 'ok', `after one user made ${first429 - 1} requests, a different user of the app is refused with 429 RATE_LIMIT`);
});

tcase('SEC-RATE-02', 'finding', 'Unauthenticated requests do not consume an app\'s authenticated budget', { expect: 'secure', finding: 'F5', severity: 'Medium' }, async (ctx) => {
  const u = await signUp(RATE_B, 'RateThree', runId);
  globalCleanup.push(() => api(RATE_B, { method: 'POST', path: '/auth/logout', token: u.token }));
  const path = `${recPath(RATE_B.cols.pings)}?limit=1`;
  if (rateOutcome(await api(RATE_B, { path, token: u.token, retry429: false }), 'precondition: the user reads') !== 'ok') throw new Error('precondition: the user is limited before the test');
  const statuses = {};
  for (let i = 0; i < 150; i++) {
    const r = await api(RATE_B, { path, key: null, retry429: false });
    outcomeOf(r, { unauthenticated: [401], limited: [429] }, 'an unauthenticated request');
    statuses[r.status] = (statuses[r.status] ?? 0) + 1;
    if (r.status === 429 && !ctx.evidence.unauthenticatedLimitHeader) ctx.evidence.unauthenticatedLimitHeader = r.rateLimit;
  }
  ctx.evidence.unauthenticatedStatuses = statuses;
  const after = await api(RATE_B, { path, token: u.token, retry429: false });
  ctx.evidence.userLimitHeader = after.rateLimit;
  ctx.evidence.user = rateOutcome(after, 'the user after the unauthenticated requests');
  secure(ctx.evidence.user === 'ok', 'after 150 unauthenticated requests, a signed-in user of the app is refused with 429 RATE_LIMIT');
});

// ---- run --------------------------------------------------------------------------------

// A crash must never look like a clean run.
process.on('unhandledRejection', (e) => { console.error(`chat security: unhandled rejection: ${e?.message ?? e}`); process.exit(1); });

// The registered inventory, checked so a case can never disappear unnoticed.
// Against Core 1.1.2 (v1.1.2): 11 findings fixed in 1.1.1 plus the app-user relation oracle
// (SEC-ORACLE-03, A.4) are expected secure; F1/F2 remain known residual vulnerabilities. The
// 1.1.1/RC1 baseline (28 / 7 / 0) is in the history of this file. Previously:
// Against Core 1.1.1 and 1.1.2 RC1: 11 findings fixed in 1.1.1 are expected secure; F1/F2 and the
// app-user relation oracle (SEC-ORACLE-03) remain known residual vulnerabilities.
const EXPECTED_INVENTORY = { secure: 29, vulnerable: 6, hypothesis: 0 };
const inventory = cases.reduce((n, c) => ({ ...n, [c.expect]: (n[c.expect] ?? 0) + 1 }), {});

const results = [];
const meta = {
  suite: 'chat-security-qualification', runId, coreSha: process.env.CORE_SHA ?? 'unknown', startedAt: new Date().toISOString(),
  registered: cases.length, expectedOnBaseline: inventory,
};
console.log('== Chat SECURITY QUALIFICATION (baseline; NOT a release gate). Every case asserts the TARGET secure behaviour.');
console.log(`== Registered: ${cases.length} cases (expect secure ${inventory.secure ?? 0}, known vulnerable ${inventory.vulnerable ?? 0}, hypothesis ${inventory.hypothesis ?? 0})`);
const inventoryMatches = Object.keys({ ...inventory, ...EXPECTED_INVENTORY }).every((k) => (inventory[k] ?? 0) === (EXPECTED_INVENTORY[k] ?? 0));
if (!inventoryMatches || cases.length !== 35 || new Set(cases.map((c) => c.id)).size !== cases.length) {
  results.push({ id: 'INVENTORY', group: 'setup', title: 'The registered cases match the documented inventory (29 / 6 / 0, unique ids)', expect: 'secure', classification: 'FAIL', message: `registered ${JSON.stringify(inventory)}, documented ${JSON.stringify(EXPECTED_INVENTORY)}`, evidence: {}, ms: 0 });
}

try {
  alice = await signUp(A, 'Alice', runId);
  bob = await signUp(A, 'Bob', runId);
  carol = await signUp(A, 'Carol', runId);
  dave = await signUp(A, 'Dave', runId);
} catch (e) {
  console.error(`chat security: setup failed: ${e.message}`);
  results.push({ id: 'SETUP', group: 'setup', title: 'Sign up Alice, Bob, Carol and Dave', expect: 'secure', classification: 'FAIL', message: e.message, evidence: {}, ms: 0 });
  // Nothing is skipped silently: every case is reported, as not run.
  for (const c of cases) {
    results.push({ id: c.id, group: c.group, title: c.title, expect: c.expect, finding: c.finding ?? null, severity: c.severity ?? null, classification: 'FAIL', message: 'not run: setup failed', evidence: {}, ms: 0 });
  }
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
