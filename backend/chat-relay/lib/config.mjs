// The relay's configuration: backend/.generated/relay.env (written by provision.mjs, mode
// 0600), overridden by the environment. The relay key is never logged.
import { existsSync, readFileSync } from 'node:fs';

export function loadEnvFile(path) {
  const env = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith('#')) env[m[1]] = m[2];
  }
  return env;
}

export function relayConfig(env) {
  const need = (name) => {
    const v = (env[name] ?? '').trim();
    if (!v) throw new Error(`missing ${name} (run npm run provision:chat-app)`);
    return v;
  };
  const id = (name) => {
    const v = Number(need(name));
    if (!Number.isSafeInteger(v) || v <= 0) throw new Error(`${name} must be a positive integer`);
    return v;
  };
  const relayKey = need('CHAT_RELAY_KEY');
  if (!/^mz_rest_\w+$/.test(relayKey)) throw new Error('CHAT_RELAY_KEY must be the relay server key (mz_rest_…)');
  const clientKey = need('CHAT_RELAY_CLIENT_KEY');
  if (!/^mz_client_\w+$/.test(clientKey)) throw new Error('CHAT_RELAY_CLIENT_KEY must be the PUBLIC client key (mz_client_…)');
  return {
    serverURL: need('CHAT_RELAY_SERVER_URL').replace(/\/+$/, ''),
    appId: id('CHAT_RELAY_APP_ID'),
    clientKey,
    relayKey,
    host: env.CHAT_RELAY_HOST || '127.0.0.1',
    port: Number(env.CHAT_RELAY_PORT || 8790),
    perMinute: Number(env.CHAT_RELAY_MESSAGES_PER_MINUTE || 30),
    collections: {
      conversations: id('CHAT_RELAY_COL_CONVERSATIONS'),
      messages: id('CHAT_RELAY_COL_MESSAGES'),
      relay_users: id('CHAT_RELAY_COL_RELAY_USERS'),
      relay_conversations: id('CHAT_RELAY_COL_RELAY_CONVERSATIONS'),
      relay_messages: id('CHAT_RELAY_COL_RELAY_MESSAGES'),
    },
  };
}
