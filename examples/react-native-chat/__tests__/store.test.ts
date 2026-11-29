import type { ChatConfig } from '../src/config';
import type { RelayClient } from '../src/relay';
import type { TokenStore } from '../src/session';
import { ChatStore } from '../src/store';

// Nothing here reaches a server: these paths stop before the first request.
const config: ChatConfig = {
  serverURL: 'http://127.0.0.1:9', appId: 1, appKey: 'mz_client_test',
  conversationsCollectionId: 1, messagesCollectionId: 2, relayURL: 'http://127.0.0.1:9', realtime: null,
};
const noRelay = {} as RelayClient;
const tokens = (token: string | null = null): TokenStore & { token: string | null } => ({
  token,
  async read() { return this.token; },
  async save(value: string) { this.token = value; return true; },
  async clear() { this.token = null; },
});

test('with no stored session, restore goes straight to sign-in', async () => {
  const store = new ChatStore(config, tokens(), noRelay);
  await store.restore();
  expect(store.getSnapshot().phase).toBe('signedOut');
});

test('forgetting a session clears the stored token', async () => {
  const t = tokens('stored');
  const store = new ChatStore(config, t, noRelay);
  await store.forget();
  expect(t.token).toBeNull();
  expect(store.getSnapshot().phase).toBe('signedOut');
});

test('sending without an open conversation does nothing', async () => {
  const store = new ChatStore(config, tokens(), noRelay);
  await store.send('hello');
  expect(store.getSnapshot().messages).toEqual([]);
});
