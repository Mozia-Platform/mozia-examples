// Where the app's Mozia backend is. All values are PUBLIC: they come from the shared backend's
// provisioning through `npm run config` (src/mozia.config.json). The client key identifies the
// app and grants nothing on its own; a server key is refused.

export interface MoziaEnvironment {
  serverURL: string;
  appKey: string;
  appId: number;
  tasksCollectionId: number;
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
  };
}
