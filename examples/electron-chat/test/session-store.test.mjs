import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

import { createSessionStore } from '../src/main/session-store.js';

// A stand-in for Electron's safeStorage: reversible, but never the plain token on disk.
const fakeSafeStorage = (available = true, backend = 'gnome_libsecret') => ({
  isEncryptionAvailable: () => available,
  getSelectedStorageBackend: () => backend,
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

test('on Linux, the basic_text fallback (or an unknown backend) is not trusted with the token', async () => {
  for (const [backend, stored] of [['basic_text', false], ['unknown', false], ['gnome_libsecret', true], ['kwallet5', true]]) {
    const directory = await mkdtemp(join(tmpdir(), 'mozia-chat-'));
    const store = createSessionStore({ safeStorage: fakeSafeStorage(true, backend), directory, platform: 'linux' });
    assert.equal(await store.save('secret-session'), stored, backend);
    assert.equal(store.persistent, stored, backend);
    assert.equal(await store.read(), stored ? 'secret-session' : null, backend);
  }
});

test('a Linux safeStorage without getSelectedStorageBackend is treated as unprotected', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mozia-chat-'));
  const { getSelectedStorageBackend, ...older } = fakeSafeStorage();
  assert.equal(typeof getSelectedStorageBackend, 'function');
  const store = createSessionStore({ safeStorage: older, directory, platform: 'linux' });
  assert.equal(await store.save('secret-session'), false);
});

test('a token stored earlier is dropped once the backend is basic_text', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'mozia-chat-'));
  let backend = 'gnome_libsecret';
  const safe = { ...fakeSafeStorage(), getSelectedStorageBackend: () => backend };
  const store = createSessionStore({ safeStorage: safe, directory, platform: 'linux' });
  await store.save('secret-session');
  backend = 'basic_text';
  assert.equal(await store.read(), null);
  backend = 'gnome_libsecret';
  assert.equal(await store.read(), null, 'the weaker-era file was removed');
});
