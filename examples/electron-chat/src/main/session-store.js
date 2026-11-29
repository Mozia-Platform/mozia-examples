// The app user's session token, kept between launches with Electron's safeStorage (the OS
// keychain: Keychain on macOS, DPAPI on Windows, libsecret or KWallet on Linux), encrypted to a
// file in the app's user-data folder. Main process only: the token never crosses to the
// renderer, never goes over IPC and is never logged.
//
// Nothing is written without real OS encryption: when safeStorage reports none, or on Linux when
// it would fall back to its `basic_text` backend (a hard-coded key, i.e. no protection), the user
// signs in on each launch instead. A Linux build that can't say which backend it uses is treated
// the same way.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function createSessionStore({ safeStorage, directory, platform = process.platform }) {
  const file = join(directory, 'session.bin');

  const protectedByOS = () => {
    if (!safeStorage.isEncryptionAvailable()) return false;
    if (platform !== 'linux') return true;
    const backend = typeof safeStorage.getSelectedStorageBackend === 'function'
      ? safeStorage.getSelectedStorageBackend()
      : 'unknown';
    return backend !== 'basic_text' && backend !== 'unknown';
  };

  return {
    get persistent() {
      return protectedByOS();
    },
    async read() {
      if (!protectedByOS()) {
        // A token stored under weaker protection (an earlier run, another backend) is not used.
        await rm(file, { force: true }).catch(() => {});
        return null;
      }
      try {
        const token = safeStorage.decryptString(await readFile(file));
        return token || null;
      } catch {
        // Missing, or encrypted with a key this machine no longer has: forget it.
        await rm(file, { force: true }).catch(() => {});
        return null;
      }
    },
    async save(token) {
      if (!protectedByOS()) return false;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, safeStorage.encryptString(token), { mode: 0o600 });
      return true;
    },
    async clear() {
      await rm(file, { force: true }).catch(() => {});
    },
  };
}
