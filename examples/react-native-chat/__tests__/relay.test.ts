import { createRelayClient, RelayError } from '../src/relay';

const answer = (status: number, json: unknown, headers: Record<string, string> = {}) =>
  jest.fn(async () => ({ ok: status < 300, status, json: async () => json, headers: { get: (k: string) => headers[k] ?? null } }) as unknown as Response);

test('sends the session as a bearer token and returns the data', async () => {
  const fetchImpl = answer(201, { success: true, data: { id: 7, conversation_id: 3, sender_id: 1, client_msg_id: 'c1' } });
  const relay = createRelayClient('http://relay.test', { fetchImpl });
  await expect(relay.send('session-token', 3, 'hi', 'c1')).resolves.toMatchObject({ id: 7 });
  const [url, init] = fetchImpl.mock.calls[0] as unknown as [string, RequestInit];
  expect(url).toBe('http://relay.test/v1/conversations/3/messages');
  expect((init.headers as Record<string, string>).Authorization).toBe('Bearer session-token');
  expect(JSON.parse(init.body as string)).toEqual({ body: 'hi', client_msg_id: 'c1' });
});

test('maps relay errors with Retry-After, and an unreachable relay', async () => {
  const relay = createRelayClient('http://relay.test', { fetchImpl: answer(429, { success: false, code: 'RATE_LIMIT', message: 'Too many.' }, { 'Retry-After': '12' }) });
  await expect(relay.send('t', 1, 'x', 'c')).rejects.toMatchObject({ code: 'RATE_LIMIT', status: 429, retryAfter: 12 });
  const down = createRelayClient('http://relay.test', { fetchImpl: jest.fn(async () => { throw new TypeError('Network request failed'); }) as unknown as typeof fetch });
  await expect(down.directory('t')).rejects.toBeInstanceOf(RelayError);
  await expect(down.directory('t')).rejects.toMatchObject({ code: 'NETWORK_ERROR', status: 0 });
});
