// The app user's session token, kept between launches with Electron's safeStorage (the OS
// keychain: Keychain on macOS, DPAPI on Windows, libsecret on Linux), encrypted to a file in
// the app's user-data folder. Main process only: the token never crosses to the renderer,
// never goes over IPC and is never logged.
//
// Without encryption (safeStorage.isEncryptionAvailable() false, for example Linux with no
// keyring), nothing is written: the user signs in on each launch.
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

export function createSessionStore({ safeStorage, directory }) {
  const file = join(directory, 'session.bin');
  return {
    get persistent() {
      return safeStorage.isEncryptionAvailable();
    },
    async read() {
      if (!safeStorage.isEncryptionAvailable()) return null;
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
      if (!safeStorage.isEncryptionAvailable()) return false;
      await mkdir(dirname(file), { recursive: true });
      await writeFile(file, safeStorage.encryptString(token), { mode: 0o600 });
      return true;
    },
    async clear() {
      await rm(file, { force: true }).catch(() => {});
    },
  };
}
