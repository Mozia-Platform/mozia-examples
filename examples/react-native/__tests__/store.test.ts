import type { TokenStore } from '../src/session';
import { TasksStore } from '../src/store';

// Nothing here reaches a server: these paths stop before the first request. The journey
// against a real Core is the manual acceptance in the README.
const env = { serverURL: 'http://127.0.0.1:9', appKey: 'mz_client_test', appId: 1, tasksCollectionId: 1, tasksCollectionName: 'tasks', reverb: null };

function memoryTokens(token: string | null = null): TokenStore & { token: string | null } {
  return {
    token,
    async read() { return this.token; },
    async save(value: string) { this.token = value; return true; },
    async clear() { this.token = null; },
  };
}

test('with no stored session, restore goes straight to sign-in', async () => {
  const store = new TasksStore(env, memoryTokens());
  await store.restore();
  expect(store.getSnapshot().phase).toBe('signedOut');
  expect(store.getSnapshot().error).toBeNull();
});

test('a blank title is refused before anything is sent', async () => {
  const store = new TasksStore(env, memoryTokens());
  expect(await store.add('   ')).toBe(false);
  expect(store.getSnapshot().error).toBe('A task needs a title.');
  expect(store.getSnapshot().busy).toBe(false);
  expect(await store.rename({ id: 1, title: 'A', done: false }, '')).toBe(false);
});

test('forgetting a session clears the stored token and notifies screens', async () => {
  const tokens = memoryTokens('a-stored-token');
  const store = new TasksStore(env, tokens);
  const listener = jest.fn();
  store.subscribe(listener);
  await store.forgetSession();
  expect(tokens.token).toBeNull();
  expect(store.getSnapshot().phase).toBe('signedOut');
  expect(listener).toHaveBeenCalled();
});

test('going offline and back while signed out sends nothing', () => {
  const store = new TasksStore(env, memoryTokens());
  store.setOnline(false);
  expect(store.getSnapshot().online).toBe(false);
  store.setOnline(true);
  expect(store.getSnapshot().online).toBe(true);
  expect(store.getSnapshot().busy).toBe(false);
});
