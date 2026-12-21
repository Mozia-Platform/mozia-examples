import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';

import { createRelayServer } from '../lib/http.mjs';
import { ChatRelay, RelayError } from '../lib/relay.mjs';
import { FakeCore } from './fake-core.mjs';

// The fake answers whoIs for two tokens; any other token is refused like Core refuses it.
async function start() {
  const core = new FakeCore();
  core.whoIs = async (token) => {
    if (token === 'alice-token') return { id: 1, name: 'Alice' };
    if (token === 'bob-token') return { id: 2, name: 'Bob' };
    throw new RelayError(401, 'UNAUTHENTICATED', 'Your session is not valid. Log in again.');
  };
  const relay = new ChatRelay(core);
  const lines = [];
  const server = createRelayServer({ relay, core, log: (l) => lines.push(l) });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const base = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, path, { token, body, type = 'application/json' } = {}) => {
    const headers = {};
    if (token) headers.Authorization = `Bearer ${token}`;
    if (body !== undefined) headers['Content-Type'] = type;
    const res = await fetch(`${base}${path}`, { method, headers, body: body === undefined ? undefined : (typeof body === 'string' ? body : JSON.stringify(body)) });
    return { status: res.status, headers: res.headers, json: await res.json() };
  };
  return { server, call, lines };
}

test('health needs no session; everything else does', async () => {
  const { server, call } = await start();
  try {
    assert.equal((await call('GET', '/v1/health')).status, 200);
    const anon = await call('GET', '/v1/directory');
    assert.equal(anon.status, 401);
    assert.equal(anon.json.code, 'UNAUTHENTICATED');
    assert.equal((await call('GET', '/v1/directory', { token: 'revoked-token' })).status, 401);
  } finally {
    server.close();
  }
});

test('a member journey over HTTP, with Core-style envelopes', async () => {
  const { server, call } = await start();
  try {
    await call('POST', '/v1/me', { token: 'alice-token', body: {} });
    await call('POST', '/v1/me', { token: 'bob-token', body: {} });
    const c = await call('POST', '/v1/conversations', { token: 'alice-token', body: { title: 'Hello', member_ids: [2] } });
    assert.equal(c.status, 201);
    assert.equal(c.json.success, true);
    const m = await call('POST', `/v1/conversations/${c.json.data.id}/messages`, { token: 'bob-token', body: { body: 'hi' } });
    assert.equal(m.status, 201);
    assert.equal(m.json.data.sender_id, 2);
    const bad = await call('POST', `/v1/conversations/${c.json.data.id}/messages`, { token: 'bob-token', body: { body: '' } });
    assert.equal(bad.status, 422);
    assert.deepEqual(Object.keys(bad.json.errors), ['body']);
  } finally {
    server.close();
  }
});

test('refuses non-JSON, oversized and malformed bodies, unknown routes and wrong methods', async () => {
  const { server, call } = await start();
  try {
    assert.equal((await call('POST', '/v1/conversations', { token: 'alice-token', body: 'title=x', type: 'text/plain' })).status, 415);
    assert.equal((await call('POST', '/v1/conversations', { token: 'alice-token', body: '{not json' })).status, 400);
    assert.equal((await call('POST', '/v1/conversations', { token: 'alice-token', body: { title: 'x'.repeat(20_000) } })).status, 413);
    assert.equal((await call('GET', '/v1/nothing', { token: 'alice-token' })).status, 404);
    assert.equal((await call('GET', '/v1/conversations', { token: 'alice-token' })).status, 405);
  } finally {
    server.close();
  }
});

test('sends no CORS grant and never logs a token', async () => {
  const { server, call, lines } = await start();
  try {
    const res = await call('GET', '/v1/directory', { token: 'alice-token' });
    assert.equal(res.headers.get('access-control-allow-origin'), null);
    assert.equal(res.headers.get('cache-control'), 'no-store');
    assert.ok(lines.length > 0);
    assert.ok(lines.every((l) => !l.includes('alice-token')));
  } finally {
    server.close();
  }
});
