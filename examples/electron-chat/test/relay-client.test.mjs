import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { test } from 'node:test';

import { createRelayClient, RelayError } from '../src/main/relay-client.js';

async function relayStub(handler) {
  const seen = [];
  const server = createServer(async (req, res) => {
    let body = '';
    for await (const c of req) body += c;
    seen.push({ method: req.method, url: req.url, auth: req.headers.authorization, body: body ? JSON.parse(body) : null });
    const [status, json, headers = {}] = handler(req);
    res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
    res.end(JSON.stringify(json));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return { server, seen, url: `http://127.0.0.1:${server.address().port}` };
}

test('sends the session as a bearer token and returns the data', async () => {
  const stub = await relayStub(() => [201, { success: true, data: { id: 7, client_msg_id: 'c1' } }]);
  try {
    const relay = createRelayClient(stub.url);
    assert.deepEqual(await relay.send('session-token', 3, 'hi', 'c1'), { id: 7, client_msg_id: 'c1' });
    assert.deepEqual(stub.seen[0], { method: 'POST', url: '/v1/conversations/3/messages', auth: 'Bearer session-token', body: { body: 'hi', client_msg_id: 'c1' } });
  } finally {
    stub.server.close();
  }
});

test('maps relay errors, Retry-After and an unreachable relay', async () => {
  const stub = await relayStub(() => [429, { success: false, code: 'RATE_LIMIT', message: 'Too many messages.' }, { 'Retry-After': '12' }]);
  try {
    await assert.rejects(createRelayClient(stub.url).send('t', 1, 'x', 'c'), (e) => e instanceof RelayError && e.code === 'RATE_LIMIT' && e.status === 429 && e.retryAfter === 12);
  } finally {
    stub.server.close();
  }
  await assert.rejects(createRelayClient('http://127.0.0.1:9').directory('t'), (e) => e instanceof RelayError && e.code === 'NETWORK_ERROR' && e.status === 0);
});
