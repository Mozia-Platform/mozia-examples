// The Mozia client, configuration and session handling. Everything the app does with Mozia
// goes through the published @mozia/js SDK; nothing here calls the HTTP API directly.
import { Mozia, MoziaError } from '@mozia/js';

const env = import.meta.env;

export const config = Object.freeze({
  serverURL: env.MOZIA_PUBLIC_SERVER_URL,
  appId: Number(env.MOZIA_PUBLIC_APP_ID),
  // A PUBLIC client key: it identifies the app but grants no access on its own. Signed-in
  // users reach the tasks collection through their session token.
  appKey: env.MOZIA_PUBLIC_CLIENT_KEY,
  tasksCollectionId: Number(env.MOZIA_PUBLIC_TASKS_COLLECTION_ID),
  // Realtime addresses collections by name; provisioning names this one `tasks`.
  tasksCollectionName: 'tasks',
});

// Realtime (Beta) is on only when provisioning wrote Core's public Reverb settings.
const reverb = env.MOZIA_PUBLIC_REVERB_KEY ? {
  reverbKey: env.MOZIA_PUBLIC_REVERB_KEY,
  reverbHost: env.MOZIA_PUBLIC_REVERB_HOST,
  reverbPort: Number(env.MOZIA_PUBLIC_REVERB_PORT),
  reverbSecure: env.MOZIA_PUBLIC_REVERB_SECURE === 'true',
} : null;
export const realtimeEnabled = reverb !== null;

const base = new Mozia({ serverURL: config.serverURL, appKey: config.appKey, timeoutMs: 15000, ...reverb });

// The session token lives in sessionStorage: it survives a reload but not closing the tab,
// and it is removed on logout. It is never written to localStorage or a cookie.
const TOKEN_KEY = 'mozia-tasks.session';

export const session = {
  read() {
    try { return sessionStorage.getItem(TOKEN_KEY); } catch { return null; }
  },
  save(token) {
    try { sessionStorage.setItem(TOKEN_KEY, token); } catch { /* memory only */ }
  },
  clear() {
    try { sessionStorage.removeItem(TOKEN_KEY); } catch { /* nothing stored */ }
  },
};

export const anonymous = base;
export const withSession = (token) => base.withSession(token);

// A short, readable description of any error the SDK raises.
export function describeError(error) {
  if (error instanceof MoziaError) {
    const fields = error.errors ? Object.values(error.errors).flat().join(' ') : '';
    const status = error.status ? ` (${error.status})` : '';
    // RATE_LIMIT (429) carries Retry-After; the SDK never retries on its own.
    const wait = error.retryAfter !== undefined ? ` Try again in ${error.retryAfter} s.` : '';
    return `${error.code ?? 'ERROR'}${status}: ${fields || error.message}${wait}`;
  }
  return `UNEXPECTED: ${error?.message ?? String(error)}`;
}

export function isUnauthenticated(error) {
  return error instanceof MoziaError && (error.status === 401 || error.code === 'UNAUTHENTICATED');
}

export function isNotFound(error) {
  return error instanceof MoziaError && (error.status === 404 || error.code === 'NOT_FOUND');
}
