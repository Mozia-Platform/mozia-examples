import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createSessionStore } from '../src/main/session-store.js';

// A stand-in for Electron's safeStorage: reversible, but never the plain token on disk.
const fakeSafeStorage = (available = true) => ({
  isEncryptionAvailable: () => available,
  encryptString: (s) => Buffer.from(`enc:${Buffer.from(s).toString('base64')}`),
  decryptString: (b) => {
    const t = b.toString();
    if (!t.startsWith('enc:')) throw new Error('cannot decrypt');
    return Buffer.from(t.slice(4), 'base64').toString();
  },
});

test('stores only ciphertext and reads it back; clear forgets it', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mozia-chat-'));
  const store = createSessionStore({ safeStorage: fakeSafeStorage(), directory });
  assert.equal(await store.save('secret-session'), true);
  assert.ok(!(await readFile(join(directory, 'session.bin'), 'utf8')).includes('secret-session'));
  assert.equal(await store.read(), 'secret-session');
  await store.clear();
  assert.equal(await store.read(), null);
});

test('without encryption nothing is written', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mozia-chat-'));
  const store = createSessionStore({ safeStorage: fakeSafeStorage(false), directory });
  assert.equal(await store.save('secret-session'), false);
  assert.equal(await store.read(), null);
  assert.equal(store.persistent, false);
});
