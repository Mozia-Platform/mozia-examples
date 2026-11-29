// The chat app's PUBLIC configuration (src/chat.config.json, from `npm run config`). The client
// key identifies the app and grants nothing on its own; a server key is refused.

export interface ChatConfig {
  serverURL: string;
  appId: number;
  appKey: string;
  conversationsCollectionId: number;
  messagesCollectionId: number;
  relayURL: string;
  realtime: { reverbKey: string; reverbHost: string; reverbPort: number; reverbSecure: boolean } | null;
}

export class ConfigurationError extends Error {}

const PUBLIC_KEY = /^mz_(client|javascript)_\w+$/;
const loopbackToEmulator = (url: string) =>
  url.replace('://127.0.0.1', '://10.0.2.2').replace('://localhost', '://10.0.2.2');

/**
 * Checks the values and builds the configuration, or throws a ConfigurationError.
 *
 * On Android, `127.0.0.1` and `localhost` become `10.0.2.2` (the emulator's address for the
 * development machine) in the server, relay and Reverb addresses, unless
 * MOZIA_ANDROID_SERVER_URL / MOZIA_ANDROID_CHAT_RELAY_URL name others (a phone's https
 * development backend). A release build must use https for both.
 */
export function parseChatConfig(
  values: Record<string, string | undefined>,
  { android, release }: { android: boolean; release: boolean },
): ChatConfig {
  const need = (name: string): string => {
    const v = (values[name] ?? '').trim();
    if (!v) throw new ConfigurationError(`Missing ${name}. Provision the chat app, then run \`npm run config\` (see README).`);
    return v;
  };
  const id = (name: string): number => {
    const v = need(name);
    if (!/^[1-9][0-9]*$/.test(v)) throw new ConfigurationError(`${name} must be a positive number, got "${v}".`);
    return Number(v);
  };
  const url = (name: string, androidOverride: string): string => {
    let v = need(name).replace(/\/+$/, '');
    if (android) v = (values[androidOverride] ?? '').trim().replace(/\/+$/, '') || loopbackToEmulator(v);
    if (!/^https?:\/\//.test(v)) throw new ConfigurationError(`${name} must start with https:// or http://, got "${v}".`);
    if (release && !v.startsWith('https://')) throw new ConfigurationError(`Release builds need https://; ${v} is only allowed in debug builds.`);
    return v;
  };

  const appKey = need('MOZIA_PUBLIC_CLIENT_KEY');
  if (!PUBLIC_KEY.test(appKey)) throw new ConfigurationError('MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_…), never a server key.');
  let realtime: ChatConfig['realtime'] = null;
  if (values.MOZIA_PUBLIC_REVERB_KEY) {
    const port = Number(values.MOZIA_PUBLIC_REVERB_PORT);
    const host = (values.MOZIA_PUBLIC_REVERB_HOST ?? '').trim();
    if (!host || !Number.isInteger(port) || port <= 0) throw new ConfigurationError('MOZIA_PUBLIC_REVERB_KEY needs a host and a numeric port too.');
    realtime = {
      reverbKey: values.MOZIA_PUBLIC_REVERB_KEY,
      reverbHost: android && (host === '127.0.0.1' || host === 'localhost') ? '10.0.2.2' : host,
      reverbPort: port,
      reverbSecure: values.MOZIA_PUBLIC_REVERB_SECURE === 'true',
    };
  }
  return {
    serverURL: url('MOZIA_PUBLIC_SERVER_URL', 'MOZIA_ANDROID_SERVER_URL'),
    appId: id('MOZIA_PUBLIC_APP_ID'),
    appKey,
    conversationsCollectionId: id('MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID'),
    messagesCollectionId: id('MOZIA_PUBLIC_MESSAGES_COLLECTION_ID'),
    relayURL: url('MOZIA_PUBLIC_CHAT_RELAY_URL', 'MOZIA_ANDROID_CHAT_RELAY_URL'),
    realtime,
  };
}
