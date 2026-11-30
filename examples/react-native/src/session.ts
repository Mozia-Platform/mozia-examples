import * as Keychain from 'react-native-keychain';

/** Keeps the app user's session token between launches. */
export interface TokenStore {
  /** The stored token, or null when there is none or it cannot be read. */
  read(): Promise<string | null>;
  /** Stores the token. Resolves false when the device could not store it. */
  save(token: string): Promise<boolean>;
  /** Forgets the token. Never rejects. */
  clear(): Promise<void>;
}

const SERVICE = 'io.mozia.examples.rntasks.session';

async function clear(): Promise<void> {
  try {
    await Keychain.resetGenericPassword({ service: SERVICE });
  } catch {
    // nothing readable is stored
  }
}

/**
 * The token in the platform's secure storage through react-native-keychain: encrypted with an
 * Android Keystore key, or in the iOS Keychain (this device only, readable while unlocked). The
 * raw token is never written in the clear or logged.
 */
export const keychainStore: TokenStore = {
  async read() {
    try {
      const credentials = await Keychain.getGenericPassword({ service: SERVICE });
      return credentials ? credentials.password : null;
    } catch {
      // A lost or invalidated key: the stored value is useless, so drop it.
      await clear();
      return null;
    }
  },
  async save(token) {
    try {
      const stored = await Keychain.setGenericPassword('session', token, {
        service: SERVICE,
        accessible: Keychain.ACCESSIBLE.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
      return stored !== false;
    } catch {
      return false;
    }
  },
  clear,
};
