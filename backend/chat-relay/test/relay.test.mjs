import assert from 'node:assert/strict';
import { test } from 'node:test';

import { createLimiter } from '../lib/limits.mjs';
import { ChatRelay, RelayError } from '../lib/relay.mjs';
import { FakeCore } from './fake-core.mjs';

const alice = { id: 1, name: 'Alice' };
const bob = { id: 2, name: 'Bob' };
const carol = { id: 3, name: 'Carol' };

async function setup(options = {}) {
  const core = new FakeCore();
  const relay = new ChatRelay(core, { syncRewriteMs: 1000, ...options });
  await relay.start();
  for (const u of [alice, bob, carol]) await relay.register(u);
  return { core, relay };
}

const rejects = (promise, status, code) => assert.rejects(promise, (e) => e instanceof RelayError && e.status === status && e.code === code);

test('a conversation is readable by its members only, and the creator is always a member', async () => {
  const { core, relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Hello', member_ids: [2] });
  assert.deepEqual(c.member_ids, [1, 2]);
  assert.deepEqual(core.readers('conversations', c.id), [1, 2]);
  const stored = core.table('conversations').get(c.id);
  assert.equal(stored.data.creator_id, 1);
  assert.equal(stored.acl.write, undefined, 'no app user gets write');
});

test('unknown or missing member ids get no access and do not change the answer (no id oracle)', async () => {
  const { core, relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Probe', member_ids: [2, 999] });
  assert.deepEqual(c.member_ids, [1, 2, 999], 'answered exactly as requested');
  assert.deepEqual(core.table('conversations').get(c.id).data.member_ids, [1, 2, 999], 'displayed exactly as requested');
  assert.deepEqual(core.readers('conversations', c.id), [1, 2], 'only known users may read');
});

test('the sender is the verified caller, whatever the body says', async () => {
  const { core, relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Hello', member_ids: [2] });
  const m = await relay.sendMessage(bob, c.id, { body: 'hi', sender_id: 1, sender_name: 'Alice' });
  const stored = core.table('messages').get(m.id);
  assert.equal(stored.data.sender_id, 2);
  assert.equal(stored.data.sender_name, 'Bob');
  assert.deepEqual(core.readers('messages', m.id), [1, 2]);
});

test('an outsider cannot post, and cannot tell a foreign conversation from a missing one', async () => {
  const { relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Hello', member_ids: [2] });
  await rejects(relay.sendMessage(carol, c.id, { body: 'injected' }), 404, 'NOT_FOUND');
  await rejects(relay.sendMessage(carol, 424242, { body: 'injected' }), 404, 'NOT_FOUND');
});

test('a retried send with the same client_msg_id returns the first message, even concurrently', async () => {
  const { core, relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Hello', member_ids: [2] });
  const [a, b] = await Promise.all([
    relay.sendMessage(alice, c.id, { body: 'once', client_msg_id: 'm-1' }),
    relay.sendMessage(alice, c.id, { body: 'once', client_msg_id: 'm-1' }),
  ]);
  assert.equal(a.id, b.id);
  assert.equal(core.table('messages').size, 1);
  // After a restart (empty memory) the index in relay_messages still finds it.
  const restarted = new ChatRelay(core);
  await restarted.start();
  const again = await restarted.sendMessage(alice, c.id, { body: 'once', client_msg_id: 'm-1' });
  assert.equal(again.id, a.id);
  assert.equal(core.table('messages').size, 1);
});

test('removing a member stops their sends first, then rewrites every message ACL', async () => {
  const { core, relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Team', member_ids: [2, 3] });
  const ids = [];
  for (let i = 0; i < 5; i++) ids.push((await relay.sendMessage(i % 2 ? bob : alice, c.id, { body: `m${i}` })).id);
  const result = await relay.changeMembers(alice, c.id, { remove: [3] });
  assert.equal(result.status, 200);
  assert.equal(result.body.rewrite, 'complete');
  await rejects(relay.sendMessage(carol, c.id, { body: 'still here?' }), 404, 'NOT_FOUND');
  assert.deepEqual(core.readers('conversations', c.id), [1, 2]);
  for (const id of ids) assert.deepEqual(core.readers('messages', id), [1, 2]);
  // Relay state was written before any message.
  const firstStatePatch = core.calls.findIndex((x) => x[0] === 'patch' && x[1] === 'relay_conversations');
  const firstMessagePatch = core.calls.findIndex((x) => x[0] === 'patch' && x[1] === 'messages');
  assert.ok(firstStatePatch >= 0 && firstStatePatch < firstMessagePatch);
});

test('a member added later reads the full history after the rewrite', async () => {
  const { core, relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Pair', member_ids: [2] });
  const m = await relay.sendMessage(alice, c.id, { body: 'before carol' });
  await relay.changeMembers(alice, c.id, { add: [3] });
  assert.deepEqual(core.readers('messages', m.id), [1, 2, 3]);
});

test('only the creator changes membership, and cannot remove themselves', async () => {
  const { relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Team', member_ids: [2] });
  await rejects(relay.changeMembers(bob, c.id, { add: [3] }), 403, 'FORBIDDEN');
  await rejects(relay.changeMembers(carol, c.id, { add: [3] }), 404, 'NOT_FOUND');
  await rejects(relay.changeMembers(alice, c.id, { remove: [1] }), 422, 'VALIDATION_ERROR');
});

test('a failed rewrite answers pending and resumes after a restart', async () => {
  const { core, relay } = await setup();
  const c = await relay.createConversation(alice, { title: 'Team', member_ids: [2, 3] });
  const m = await relay.sendMessage(alice, c.id, { body: 'x' });
  core.failPatch = (collection) => (collection === 'messages' ? new RelayError(503, 'SERVICE_UNAVAILABLE', 'busy') : null);
  const result = await relay.changeMembers(alice, c.id, { remove: [3] });
  assert.equal(result.status, 202);
  assert.equal(result.body.rewrite, 'pending');
  await rejects(relay.sendMessage(carol, c.id, { body: 'x' }), 404, 'NOT_FOUND');
  core.failPatch = null;
  const restarted = new ChatRelay(core);
  await restarted.start();
  await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(core.readers('messages', m.id), [1, 2]);
});

test('input is validated before anything is written', async () => {
  const { core, relay } = await setup();
  const before = core.calls.length;
  // Each 422 names the input it is about (answered as errors.<field> over HTTP).
  await assert.rejects(relay.sendMessage(alice, 1, { body: '' }), (e) => e.status === 422 && e.field === 'body');
  await rejects(relay.createConversation(alice, { title: '' }), 422, 'VALIDATION_ERROR');
  await rejects(relay.createConversation(alice, { title: 'x', member_ids: 'everyone' }), 422, 'VALIDATION_ERROR');
  await rejects(relay.sendMessage(alice, 'abc', { body: 'x' }), 422, 'VALIDATION_ERROR');
  await rejects(relay.sendMessage(alice, 1, { body: 'x', client_msg_id: 'bad id!' }), 422, 'VALIDATION_ERROR');
  assert.equal(core.calls.length, before);
});

test('one sender is rate limited without affecting others', async () => {
  let t = 0;
  const { relay } = await setup({ limiter: createLimiter({ perMinute: 60, burst: 2, now: () => t }) });
  const c = await relay.createConversation(alice, { title: 'Busy', member_ids: [2] });
  await relay.sendMessage(alice, c.id, { body: '1' });
  await relay.sendMessage(alice, c.id, { body: '2' });
  await assert.rejects(relay.sendMessage(alice, c.id, { body: '3' }), (e) => e.status === 429 && e.retryAfter >= 1);
  await relay.sendMessage(bob, c.id, { body: 'bob is fine' });
  t += 1000;
  await relay.sendMessage(alice, c.id, { body: '4' });
});

test('the directory lists opted-in users only, never the caller', async () => {
  const { relay } = await setup();
  await relay.register(carol, { discoverable: false });
  assert.deepEqual(relay.directory(alice), [{ id: 2, name: 'Bob' }]);
});
