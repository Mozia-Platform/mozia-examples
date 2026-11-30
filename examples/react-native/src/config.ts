// Where the app's Mozia backend is. All values are PUBLIC: they come from the shared backend's
// provisioning through `npm run config` (src/mozia.config.json). The client key identifies the
// app and grants nothing on its own; a server key is refused.

export interface MoziaEnvironment {
  serverURL: string;
  appKey: string;
  appId: number;
  tasksCollectionId: number;
  /** Realtime addresses collections by name; provisioning names this one `tasks`. */
  tasksCollectionName: string;
  /** Core's public Reverb settings, or null when realtime (Beta) is not provisioned. */
  reverb: ReverbConfig | null;
}

/** The PUBLIC Reverb connection values (the app key is public, like a Pusher key). */
export interface ReverbConfig {
  reverbKey: string;
  reverbHost: string;
  reverbPort: number;
  reverbSecure: boolean;
}

export class ConfigurationError extends Error {}

const PUBLIC_KEY = /^mz_(client|javascript)_\w+$/;
const POSITIVE_INTEGER = /^[1-9][0-9]*$/;

/**
 * Checks `values` and builds the environment, or throws a ConfigurationError.
 *
 * On Android, `127.0.0.1` and `localhost` become `10.0.2.2`, the emulator's address for the
 * development machine, unless MOZIA_ANDROID_SERVER_URL names another server (for example a
 * phone's https development backend). A release build must use https.
 */
export function parseEnvironment(
  values: Record<string, string | undefined>,
  { android, release }: { android: boolean; release: boolean },
): MoziaEnvironment {
  const need = (name: string): string => {
    const value = (values[name] ?? '').trim();
    if (!value) {
      throw new ConfigurationError(
        `Missing ${name}. Run the backend provisioning, then \`npm run config\` (see README).`,
      );
    }
    return value;
  };
  const id = (name: string): number => {
    const value = need(name);
    if (!POSITIVE_INTEGER.test(value)) {
      throw new ConfigurationError(`${name} must be a positive number, got "${value}".`);
    }
    return Number(value);
  };

  const appKey = need('MOZIA_PUBLIC_CLIENT_KEY');
  if (!PUBLIC_KEY.test(appKey)) {
    throw new ConfigurationError(
      'MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_…), never a server key.',
    );
  }

  let serverURL = need('MOZIA_PUBLIC_SERVER_URL');
  if (android) {
    const override = (values.MOZIA_ANDROID_SERVER_URL ?? '').trim();
    serverURL = override
      || serverURL.replace('://127.0.0.1', '://10.0.2.2').replace('://localhost', '://10.0.2.2');
  }
  if (!/^https?:\/\//.test(serverURL)) {
    throw new ConfigurationError(`The server URL must start with https:// or http://, got "${serverURL}".`);
  }
  if (release && !serverURL.startsWith('https://')) {
    throw new ConfigurationError(
      `Release builds need an https:// server URL; ${serverURL} is only allowed in debug builds.`,
    );
  }

  return {
    serverURL,
    appKey,
    appId: id('MOZIA_PUBLIC_APP_ID'),
    tasksCollectionId: id('MOZIA_PUBLIC_TASKS_COLLECTION_ID'),
    tasksCollectionName: 'tasks',
    reverb: parseReverb(values, android),
  };
}

/**
 * Realtime (Beta) is on only when provisioning wrote Core's public Reverb settings. All of the
 * key, host and port are needed together; a partial set is a configuration error. On Android
 * the emulator reaches the development machine at 10.0.2.2, so a loopback Reverb host is
 * rewritten the same way the server URL is.
 */
function parseReverb(
  values: Record<string, string | undefined>,
  android: boolean,
): ReverbConfig | null {
  const key = (values.MOZIA_PUBLIC_REVERB_KEY ?? '').trim();
  let host = (values.MOZIA_PUBLIC_REVERB_HOST ?? '').trim();
  const port = (values.MOZIA_PUBLIC_REVERB_PORT ?? '').trim();
  if (!key && !host && !port) return null; // realtime not provisioned
  if (!key || !host || !port || !POSITIVE_INTEGER.test(port)) {
    throw new ConfigurationError(
      'Realtime needs MOZIA_PUBLIC_REVERB_KEY, _HOST and a numeric _PORT together, or none of them.',
    );
  }
  if (android) host = host.replace(/^127\.0\.0\.1$/, '10.0.2.2').replace(/^localhost$/, '10.0.2.2');
  return {
    reverbKey: key,
    reverbHost: host,
    reverbPort: Number(port),
    reverbSecure: (values.MOZIA_PUBLIC_REVERB_SECURE ?? '').trim() === 'true',
  };
}
