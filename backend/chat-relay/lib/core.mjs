// The relay's access to Mozia Core, through the official @mozia/js SDK only.
//
// Two clients:
//   - `relay`: the RELAY KEY (rest_api_key scoped to records.read/create/update of the chat
//     app). It writes conversations and messages and reads the server-only relay_* records.
//   - `public`: the app's PUBLIC client key. With a caller's session token it asks Core who
//     the caller is (`auth.me`); the relay never decides that itself.
import { Mozia, MoziaError } from '@mozia/js';

import { RelayError } from './relay.mjs';

export function createCore(config) {
  const relay = new Mozia({ serverURL: config.serverURL, appKey: config.relayKey, timeoutMs: 15000 });
  const publicClient = new Mozia({ serverURL: config.serverURL, appKey: config.clientKey, timeoutMs: 15000 });
  const collectionId = (name) => {
    const id = config.collections[name];
    if (!id) throw new Error(`unknown collection ${name}`);
    return id;
  };

  return {
    /** The verified caller for a session token: { id, name }. A refused token is a 401. */
    async whoIs(token) {
      try {
        const me = await publicClient.withSession(token).auth.me(config.appId);
        const user = me.data.user;
        if (!Number.isSafeInteger(user?.id)) throw new RelayError(502, 'UPSTREAM_ERROR', 'Mozia Core answered without a user.');
        return { id: user.id, name: typeof user.name === 'string' ? user.name : null };
      } catch (error) {
        if (error instanceof MoziaError && (error.status === 401 || error.status === 403)) {
          throw new RelayError(401, 'UNAUTHENTICATED', 'Your session is not valid. Log in again.');
        }
        throw upstream(error);
      }
    },

    // Only the id of a write's answer is used: Core 1.1.2 answers a write whose record the
    // relay key may not read (a `read` grant naming users) with a receipt that has no `data`.
    async create(collection, data, acl) {
      try {
        const res = await relay.records.create(config.appId, collectionId(collection), data, acl ? { acl } : {});
        return res.data.id;
      } catch (error) {
        throw upstream(error);
      }
    },

    async patch(collection, id, data, acl) {
      try {
        await relay.records.patch(config.appId, collectionId(collection), id, data, acl ? { acl } : {});
      } catch (error) {
        throw upstream(error);
      }
    },

    async query(collection, where, { limit = 100, cursor } = {}) {
      try {
        const res = await relay.records.query(config.appId, collectionId(collection), { where, limit, cursor });
        // relay_* records are written by the relay with plain objects; anything else is skipped.
        const records = res.data
          .filter((r) => r && typeof r.data === 'object' && r.data !== null && !Array.isArray(r.data))
          .map((r) => ({ id: r.id, data: r.data }));
        return { records, nextCursor: res.meta?.next_cursor ?? null };
      } catch (error) {
        throw upstream(error);
      }
    },
  };
}

/** Core trouble is never passed through as-is: status and code only, no bodies or keys. */
function upstream(error) {
  if (error instanceof RelayError) return error;
  if (error instanceof MoziaError) {
    if (error.status === 429) {
      return new RelayError(503, 'SERVICE_UNAVAILABLE', 'The chat relay is over its request budget. Try again shortly.', { retryAfter: error.retryAfter ?? 5 });
    }
    return new RelayError(502, 'UPSTREAM_ERROR', `Mozia Core answered ${error.code ?? error.status}.`);
  }
  return new RelayError(502, 'UPSTREAM_ERROR', 'Mozia Core could not be reached.');
}
