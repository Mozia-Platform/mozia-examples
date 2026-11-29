import assert from 'node:assert/strict';
import { test } from 'node:test';

import { handlers, registerIpc } from '../src/main/ipc.js';

function fakeIpc() {
  const map = new Map();
  return { handle: (channel, fn) => map.set(channel, fn), call: (channel, event, arg) => map.get(channel)(event, arg), map };
}
const service = {
  send: async (a) => ({ sent: a }),
  createConversation: async (a) => a,
  logIn: async () => { throw Object.assign(new Error('The provided credentials are incorrect.'), { name: 'InputError', code: 'VALIDATION_ERROR', status: 422 }); },
};

test('a call from another frame is refused before anything runs', async () => {
  const ipc = fakeIpc();
  let ran = false;
  registerIpc({ ipcMain: ipc, service: { ...service, send: async () => { ran = true; } }, isTrustedSender: () => false });
  const r = await ipc.call('messages:send', {}, { conversationId: 1, body: 'x' });
  assert.equal(r.ok, false);
  assert.equal(r.error.code, 'FORBIDDEN');
  assert.equal(ran, false);
});

test('arguments are checked and answers are plain data', async () => {
  const ipc = fakeIpc();
  registerIpc({ ipcMain: ipc, service, isTrustedSender: () => true });
  assert.deepEqual(await ipc.call('messages:send', {}, { conversationId: 4, body: '  hi  ' }), { ok: true, data: { sent: { conversationId: 4, body: 'hi' } } });
  for (const bad of [null, { conversationId: 'x', body: 'hi' }, { conversationId: 4, body: '' }, { conversationId: 4, body: 'x'.repeat(4001) }]) {
    const r = await ipc.call('messages:send', {}, bad);
    assert.equal(r.ok, false);
    assert.equal(r.error.code, 'INVALID_INPUT');
  }
  const create = await ipc.call('conversations:create', {}, { title: 'T', memberIds: [2, 2, 3] });
  assert.deepEqual(create.data.memberIds, [2, 3]);
  const login = await ipc.call('auth:logIn', {}, { email: 'a@b.test', password: 'x' });
  assert.deepEqual(login, { ok: false, error: { code: 'VALIDATION_ERROR', status: 422, message: 'The provided credentials are incorrect.', retryAfter: undefined } });
});

test('an unconfigured build registers only the extra channels', () => {
  const ipc = fakeIpc();
  registerIpc({ ipcMain: ipc, service: null, isTrustedSender: () => true, extra: { 'app:status': () => ({}) } });
  assert.deepEqual([...ipc.map.keys()], ['app:status']);
  assert.ok(Object.keys(handlers(service)).includes('messages:send'));
});
