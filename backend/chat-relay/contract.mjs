// Mozia Chat relay CONTRACT suite: the chat journey through the relay and the official
// @mozia/js SDK, against a REAL Core (CircleCI core-integration, after approval) with the relay
// running. NOT YET SECURITY-QUALIFIED; the attacks are in security.mjs.
//
//   node chat-relay/contract.mjs     (needs provision:chat-app and a running relay)
//
// Writes test-results/chat-relay-contract/{junit.xml,results.json,results.md}.
import { randomUUID } from 'node:crypto';

import { Mozia } from '@mozia/js';

import { signUp, sleep, unique } from '../chat/lib/harness.mjs';
import { chatEnv, createSuite, expect, relay } from './lib/suite.mjs';

const { app, cols, relayURL, reverb } = chatEnv();
const runId = `relay-${unique()}`;
const sdk = (token) => new Mozia({
  serverURL: app.serverURL, appKey: app.clientKey, timeoutMs: 15000,
  ...(reverb.key ? { reverbKey: reverb.key, reverbHost: reverb.host, reverbPort: reverb.port, reverbSecure: false } : {}),
}).withSession(token);
const call = (method, path, token, body) => relay(relayURL, method, path, { token, body });

const suite = createSuite('chat-relay-contract', 'Mozia Chat relay contract (journey through the relay; NOT a security qualification)');
const s = {}; // state shared by the cases, in order

suite.tcase('RC-01', 'users', 'Users sign up with Core and register with the relay', async (e) => {
  s.alice = await signUp(app, 'Alice', runId);
  s.bob = await signUp(app, 'Bob', runId);
  for (const u of [s.alice, s.bob]) {
    const res = await call('POST', '/v1/me', u.token, {});
    expect(res.status === 200 && res.json?.data?.id === u.id, `${u.name} registers (HTTP ${res.status})`);
  }
  const dir = await call('GET', '/v1/directory', s.alice.token);
  e.directoryStatus = dir.status;
  expect(dir.status === 200 && dir.json.data.some((u) => u.id === s.bob.id), 'Bob is in the directory');
  expect(!dir.json.data.some((u) => u.id === s.alice.id), 'the directory leaves the caller out');
});

suite.tcase('RC-02', 'conversations', 'Alice creates a conversation with Bob; both read it through the SDK', async (e) => {
  const res = await call('POST', '/v1/conversations', s.alice.token, { title: `Hello ${runId}`, member_ids: [s.bob.id] });
  expect(res.status === 201, `create answered HTTP ${res.status}`);
  s.conversation = res.json.data.id;
  for (const u of [s.alice, s.bob]) {
    const got = await sdk(u.token).records.get(app.id, cols.conversations, s.conversation);
    expect(got.data.data.title === `Hello ${runId}`, `${u.name} reads the conversation`);
    expect(got.data.data.creator_id === s.alice.id, 'the creator is stamped by the relay');
  }
  e.conversationReadable = true;
});

suite.tcase('RC-03', 'messages', 'Both send through the relay; history is persisted, newest first, with verified senders', async (e) => {
  const sent = [];
  for (const [u, text] of [[s.alice, 'one'], [s.bob, 'two'], [s.alice, 'three']]) {
    const res = await call('POST', `/v1/conversations/${s.conversation}/messages`, u.token, { body: text, client_msg_id: randomUUID() });
    expect(res.status === 201 && res.json.data.sender_id === u.id, `${u.name} sends (HTTP ${res.status})`);
    sent.push(res.json.data.id);
  }
  const page = await sdk(s.bob.token).records.query(app.id, cols.messages, { where: { conversation_id: s.conversation }, limit: 10 });
  e.count = page.data.length;
  expect(page.data.length === 3, `Bob reads 3 messages (got ${page.data.length})`);
  expect(page.data[0].id === sent[2], 'newest first');
  const senders = page.data.map((r) => r.data.sender_id);
  expect(JSON.stringify(senders) === JSON.stringify([s.alice.id, s.bob.id, s.alice.id]), 'each message carries its verified sender');
});

suite.tcase('RC-04', 'messages', 'A retried send (same client_msg_id) is stored once', async (e) => {
  const id = randomUUID();
  const a = await call('POST', `/v1/conversations/${s.conversation}/messages`, s.alice.token, { body: 'retry me', client_msg_id: id });
  const b = await call('POST', `/v1/conversations/${s.conversation}/messages`, s.alice.token, { body: 'retry me', client_msg_id: id });
  expect(a.status === 201 && b.status === 201, `both sends answered (HTTP ${a.status}, ${b.status})`);
  e.sameId = a.json.data.id === b.json.data.id;
  expect(e.sameId, 'the retry returns the first message');
  const page = await sdk(s.alice.token).records.query(app.id, cols.messages, { where: { client_msg_id: id }, limit: 10 });
  expect(page.data.length === 1, `one record for the retried send (got ${page.data.length})`);
});

suite.tcase('RC-05', 'realtime', 'Bob receives Alice\'s relay message live (realtime, Beta)', async (e) => {
  if (!reverb.key) throw new Error('MOZIA_REVERB_KEY, _HOST and _PORT are required for this case');
  const seen = [];
  let ready;
  const readyP = new Promise((r) => { ready = r; });
  const stop = await sdk(s.bob.token).livequery.subscribe(app.id, 'messages', { where: { conversation_id: s.conversation } }, {
    onEnter: (r) => seen.push(r.id), onReady: () => ready(), onError: () => {},
  });
  try {
    await Promise.race([readyP, sleep(20000).then(() => { throw new Error('the live query never became ready'); })]);
    const res = await call('POST', `/v1/conversations/${s.conversation}/messages`, s.alice.token, { body: 'live', client_msg_id: randomUUID() });
    const id = res.json?.data?.id;
    const end = Date.now() + 15000;
    while (Date.now() < end && !seen.includes(id)) await sleep(200);
    e.delivered = seen.includes(id);
    expect(e.delivered, 'Bob\'s live query delivered the message');
  } finally {
    await stop();
  }
});

suite.tcase('RC-06', 'session', 'After logout the relay refuses the old token', async (e) => {
  const carol = await signUp(app, 'Carol', runId);
  await sdk(carol.token).auth.logout(app.id);
  const res = await call('GET', '/v1/directory', carol.token);
  e.status = res.status;
  expect(res.status === 401, `the relay answered HTTP ${res.status}`);
});

const ok = await suite.run('test-results/chat-relay-contract');
process.exit(ok ? 0 : 1);
