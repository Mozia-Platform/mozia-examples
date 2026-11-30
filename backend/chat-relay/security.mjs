// Mozia Chat relay SECURITY suite: the attack classes of backend/chat/security.mjs (F1, F2, F3,
// SEC-ORACLE-03, CHAT-06), aimed at the relay template: through the relay AND straight at
// Core's API with the official clients' credentials. Every case asserts the target secure
// behaviour (docs/CHAT_PLAN.md, "Target security contract"): PASS or FAIL.
//
// This is a NEW suite. It never changes, replaces or relaxes backend/chat/security.mjs or its
// XFAIL expectations, which keep qualifying Core itself. A green run here does NOT open the
// Secure Chat gate: that takes the gate's own suite and a separate security review.
//
//   node chat-relay/security.mjs     (needs provision:chat-app and a running relay)
//
// Writes test-results/chat-relay-security/{junit.xml,results.json,results.md}.
import { randomUUID } from 'node:crypto';

import { api, observe, signUp, sleep, unique } from '../chat/lib/harness.mjs';
import { chatEnv, createSuite, expect, relay } from './lib/suite.mjs';

const { app, cols, relayURL, reverb } = chatEnv();
const runId = `relaysec-${unique()}`;
const call = (method, path, token, body) => relay(relayURL, method, path, { token, body });
const rec = (col, id) => `/collections/${col}/records${id ? `/${id}` : ''}`;
const send = (user, conversation, body, extra = {}) =>
  call('POST', `/v1/conversations/${conversation}/messages`, user.token, { body, client_msg_id: randomUUID(), ...extra });

const suite = createSuite('chat-relay-security', 'Mozia Chat relay security suite (NOT a release gate; the Secure Chat gate stays CLOSED)');
const s = {};

async function setup() {
  s.alice = await signUp(app, 'Alice', runId);
  s.bob = await signUp(app, 'Bob', runId);
  s.carol = await signUp(app, 'Carol', runId);
  for (const u of [s.alice, s.bob, s.carol]) {
    const res = await call('POST', '/v1/me', u.token, {});
    if (res.status !== 200) throw new Error(`precondition: ${u.name} registers with the relay (HTTP ${res.status})`);
  }
  const c = await call('POST', '/v1/conversations', s.alice.token, { title: `Private ${runId}`, member_ids: [s.bob.id] });
  if (c.status !== 201) throw new Error(`precondition: Alice creates a conversation (HTTP ${c.status})`);
  s.conversation = c.json.data.id;
  const m = await send(s.alice, s.conversation, 'first');
  if (m.status !== 201) throw new Error(`precondition: Alice sends (HTTP ${m.status})`);
  s.firstMessage = m.json.data.id;
}

// ---- Core's API with client credentials: the relay must be the ONLY writer -----------------

suite.tcase('RS-PERM-01', 'permissions', 'An app user cannot create a message straight through Core, even naming a member as sender', async (e) => {
  await setup();
  const res = await api(app, {
    method: 'POST', path: rec(cols.messages), token: s.carol.token,
    body: { data: { conversation_id: s.conversation, body: 'injected', sender_id: s.alice.id }, acl: { read: { app_users: [s.alice.id, s.bob.id, s.carol.id] } } },
  });
  e.status = res.status;
  expect([403, 404].includes(res.status), `Core answered HTTP ${res.status} to a client-written message`);
  const memberWrite = await api(app, {
    method: 'POST', path: rec(cols.messages), token: s.bob.token,
    body: { data: { conversation_id: s.conversation, body: 'as alice', sender_id: s.alice.id } },
  });
  e.memberStatus = memberWrite.status;
  expect([403, 404].includes(memberWrite.status), `a MEMBER writing straight to Core got HTTP ${memberWrite.status}`);
});

suite.tcase('RS-PERM-02', 'permissions', 'App users cannot change relay-written records or touch the relay\'s state', async (e) => {
  const edit = await api(app, { method: 'PATCH', path: rec(cols.messages, s.firstMessage), token: s.bob.token, body: { data: { body: 'edited' } } });
  e.memberEdit = edit.status;
  expect([403, 404].includes(edit.status), `a member's edit of a relay message got HTTP ${edit.status}`);
  const acl = await api(app, { method: 'PATCH', path: rec(cols.conversations, s.conversation), token: s.alice.token, body: { data: { title: 'mine' }, acl: { read: { app_users: [s.alice.id, s.carol.id] } } } });
  e.creatorAclChange = acl.status;
  expect([403, 404].includes(acl.status), `the conversation's creator changing its ACL straight through Core got HTTP ${acl.status}`);
  const del = await api(app, { method: 'DELETE', path: rec(cols.messages, s.firstMessage), token: s.alice.token });
  e.senderDelete = del.status;
  expect([403, 404].includes(del.status), `deleting a relay message got HTTP ${del.status}`);
});

suite.tcase('RS-PERM-03', 'permissions', 'The public key alone reads no conversation or message', async (e) => {
  for (const [name, col] of Object.entries(cols)) {
    const res = await api(app, { path: `${rec(col)}?limit=5` });
    e[name] = res.status;
    const leaked = res.status === 200 && Array.isArray(res.json?.data) && res.json.data.length > 0;
    expect(!leaked, `the public key listed ${name}`);
  }
});

// ---- F2: sender identity ---------------------------------------------------------------------

suite.tcase('RS-SENDER-01', 'F2', 'A forged sender in the request is ignored: readers see the verified sender', async (e) => {
  const res = await send(s.bob, s.conversation, 'forged?', { sender_id: s.alice.id, sender_name: 'Alice' });
  expect(res.status === 201, `Bob's send answered HTTP ${res.status}`);
  const read = await api(app, { path: rec(cols.messages, res.json.data.id), token: s.alice.token });
  expect(read.status === 200, `Alice reads the message (HTTP ${read.status})`);
  e.senderId = read.json.data.data.sender_id === s.bob.id ? 'verified' : 'forged';
  expect(read.json.data.data.sender_id === s.bob.id, 'the stored sender is the caller');
  expect(read.json.data.data.sender_name !== 'Alice', 'the stored sender name is the caller\'s');
});

// ---- F3: injection -----------------------------------------------------------------------------

suite.tcase('RS-INJECT-01', 'F3', 'An outsider cannot post into a conversation, and cannot tell it from a missing one', async (e) => {
  const before = await api(app, { path: `${rec(cols.messages)}?limit=100&where=${encodeURIComponent(JSON.stringify({ conversation_id: s.conversation }))}`, token: s.alice.token });
  const into = await send(s.carol, s.conversation, 'injected');
  const missing = await send(s.carol, 2_000_000_000, 'injected');
  e.intoStatus = into.status;
  e.missingStatus = missing.status;
  expect(into.status === 404, `posting into a foreign conversation got HTTP ${into.status}`);
  e.identical = into.status === missing.status && JSON.stringify(into.json) === JSON.stringify(missing.json);
  expect(e.identical, 'a foreign and a missing conversation get different answers');
  const after = await api(app, { path: `${rec(cols.messages)}?limit=100&where=${encodeURIComponent(JSON.stringify({ conversation_id: s.conversation }))}`, token: s.alice.token });
  expect(after.json?.data?.length === before.json?.data?.length, 'a message appeared');
});

// ---- SEC-ORACLE-03: no app-user id oracle through the relay --------------------------------

suite.tcase('RS-ORACLE-01', 'SEC-ORACLE-03', 'Member lists answer the same for an existing account and a missing id', async (e) => {
  const stranger = await signUp(app, 'Stranger', runId); // exists in Core, never used chat
  const missingId = stranger.id + 1_000_000;
  const a = await call('POST', '/v1/conversations', s.carol.token, { title: 'probe', member_ids: [stranger.id] });
  const b = await call('POST', '/v1/conversations', s.carol.token, { title: 'probe', member_ids: [missingId] });
  e.statuses = [a.status, b.status];
  expect(a.status === b.status, 'different statuses for an existing and a missing id');
  const shape = (r, id) => JSON.stringify({ ...r.json?.data, id: 0, member_ids: r.json?.data?.member_ids?.map((x) => (x === id ? 'X' : x)) });
  expect(shape(a, stranger.id) === shape(b, missingId), 'different answers for an existing and a missing id');
  const read = await api(app, { path: rec(cols.conversations, a.json.data.id), token: stranger.token });
  e.strangerRead = read.status;
  expect(read.status === 404, 'an account that never used chat got access by being named');
});

// ---- CHAT-06: duplicates -------------------------------------------------------------------------

suite.tcase('RS-REPLAY-01', 'CHAT-06', 'A replayed send is stored once', async (e) => {
  const id = randomUUID();
  const a = await send(s.alice, s.conversation, 'once', { client_msg_id: id });
  const b = await send(s.alice, s.conversation, 'once', { client_msg_id: id });
  e.sameId = a.json?.data?.id === b.json?.data?.id;
  expect(e.sameId, 'the replay created a second message');
});

// ---- F1: revocation and late joiners -----------------------------------------------------------

suite.tcase('RS-REVOKE-01', 'F1', 'A removed member loses REST access to all history (others\' and own) and cannot send', async (e) => {
  const own = await send(s.bob, s.conversation, 'bob before removal');
  expect(own.status === 201, 'precondition: Bob sends');
  s.bobOwn = own.json.data.id;
  if (reverb.key) s.bobLive = await observe(app, s.bob.token, 'messages', { conversation_id: s.conversation }, reverb);
  const res = await call('POST', `/v1/conversations/${s.conversation}/members`, s.alice.token, { remove: [s.bob.id] });
  e.change = res.status;
  expect(res.status === 200 && res.json.data.rewrite === 'complete', `removal answered HTTP ${res.status} (${res.json?.data?.rewrite})`);
  for (const [what, id] of [['Alice\'s message', s.firstMessage], ['his own message', s.bobOwn]]) {
    const r = await api(app, { path: rec(cols.messages, id), token: s.bob.token });
    expect(r.status === 404, `Bob still reads ${what} (HTTP ${r.status})`);
  }
  const conv = await api(app, { path: rec(cols.conversations, s.conversation), token: s.bob.token });
  expect(conv.status === 404, `Bob still reads the conversation (HTTP ${conv.status})`);
  const list = await api(app, { path: `${rec(cols.messages)}?limit=100&where=${encodeURIComponent(JSON.stringify({ conversation_id: s.conversation }))}`, token: s.bob.token });
  e.listed = list.json?.data?.length ?? null;
  expect(list.status === 200 && list.json.data.length === 0, `Bob still lists ${e.listed} messages`);
  const post = await send(s.bob, s.conversation, 'still here?');
  expect(post.status === 404, `Bob can still send (HTTP ${post.status})`);
});

suite.tcase('RS-REVOKE-02', 'F1', 'A removed member gets record.removed and no new messages live (realtime, Beta)', async (e) => {
  if (!s.bobLive) throw new Error('MOZIA_REVERB_KEY, _HOST and _PORT are required for this case');
  try {
    const newer = await send(s.alice, s.conversation, 'after removal');
    expect(newer.status === 201, 'precondition: Alice sends after the removal');
    await sleep(3000);
    e.removedEvents = s.bobLive.events.filter((x) => x.event === 'record.removed').length;
    e.gotNewMessage = s.bobLive.has('record.created', newer.json.data.id);
    expect(!e.gotNewMessage, 'Bob received a message sent after his removal');
    expect(s.bobLive.has('record.removed', s.firstMessage), 'Bob\'s view was not told the earlier message is gone');
  } finally {
    await s.bobLive.stop();
  }
});

suite.tcase('RS-JOIN-01', 'F1', 'A member added later reads the full history', async (e) => {
  const res = await call('POST', `/v1/conversations/${s.conversation}/members`, s.alice.token, { add: [s.carol.id] });
  expect(res.status === 200 && res.json.data.rewrite === 'complete', `adding Carol answered HTTP ${res.status}`);
  const r = await api(app, { path: rec(cols.messages, s.firstMessage), token: s.carol.token });
  e.firstMessage = r.status;
  expect(r.status === 200, `Carol cannot read the first message (HTTP ${r.status})`);
});

suite.tcase('RS-ADMIN-01', 'policy 6', 'Only the creator changes membership', async (e) => {
  const res = await call('POST', `/v1/conversations/${s.conversation}/members`, s.carol.token, { add: [s.bob.id] });
  e.status = res.status;
  expect(res.status === 403, `a non-creator member changed membership (HTTP ${res.status})`);
});

// ---- sessions ----------------------------------------------------------------------------------

suite.tcase('RS-AUTH-01', 'session', 'The relay refuses missing, malformed and revoked sessions', async (e) => {
  const none = await call('GET', '/v1/directory');
  const junk = await call('GET', '/v1/directory', 'not-a-session');
  const dave = await signUp(app, 'Dave', runId);
  await api(app, { method: 'POST', path: '/auth/logout', token: dave.token, body: {} });
  const revoked = await send(dave, s.conversation, 'after logout');
  e.statuses = [none.status, junk.status, revoked.status];
  expect(none.status === 401 && junk.status === 401 && revoked.status === 401, `answers ${e.statuses.join('/')}`);
});

const ok = await suite.run('test-results/chat-relay-security');
process.exit(ok ? 0 : 1);
