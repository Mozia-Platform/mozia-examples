// The chat app's PUBLIC configuration (src/main/chat.config.json, from `npm run config`), read
// and checked by the main process only. The renderer never sees it.

export class ConfigurationError extends Error {}

const PUBLIC_KEY = /^mz_(client|javascript)_\w+$/;
const LOCAL_HOST = /^(127\.0\.0\.1|localhost|\[::1\])$/;

/**
 * Checks the values and builds the configuration, or throws a ConfigurationError.
 * Plain http is accepted only for this machine; anything else must be https.
 */
export function parseConfig(values) {
  const need = (name) => {
    const v = typeof values?.[name] === 'string' ? values[name].trim() : '';
    if (!v) throw new ConfigurationError(`Missing ${name}. Provision the chat app, then run \`npm run config\` (see README).`);
    return v;
  };
  const id = (name) => {
    const v = need(name);
    if (!/^[1-9][0-9]*$/.test(v)) throw new ConfigurationError(`${name} must be a positive number, got "${v}".`);
    return Number(v);
  };
  const url = (name) => {
    const v = need(name).replace(/\/+$/, '');
    let parsed;
    try { parsed = new URL(v); } catch { throw new ConfigurationError(`${name} is not a URL: "${v}".`); }
    if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && LOCAL_HOST.test(parsed.hostname))) {
      throw new ConfigurationError(`${name} must be https:// (plain http only for this machine), got "${v}".`);
    }
    return v;
  };

  const appKey = need('appKey');
  if (!PUBLIC_KEY.test(appKey)) throw new ConfigurationError('appKey must be a PUBLIC client key (mz_client_…), never a server key.');
  const config = {
    serverURL: url('serverURL'),
    appId: id('appId'),
    appKey,
    conversationsCollectionId: id('conversationsCollectionId'),
    messagesCollectionId: id('messagesCollectionId'),
    directoryCollectionId: id('directoryCollectionId'),
    realtime: null,
  };
  // Realtime (Beta) is optional, but all-or-nothing.
  if (values.reverbKey) {
    const port = Number(values.reverbPort);
    if (!values.reverbHost || !Number.isInteger(port) || port <= 0) {
      throw new ConfigurationError('reverbKey needs reverbHost and a numeric reverbPort too.');
    }
    config.realtime = { reverbKey: values.reverbKey, reverbHost: values.reverbHost, reverbPort: port, reverbSecure: values.reverbSecure === 'true' };
  }
  return config;
}
