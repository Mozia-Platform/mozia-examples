// Harness for the chat security suite: a raw HTTP client for Core, a raw realtime observer,
// request pacing, and the result classification. SECURITY TEST FIXTURE ONLY.
//
// Raw HTTP is used on purpose: the security cases must send shapes the SDK never sends
// (`acl: null`, malformed ACLs, invalid bodies) and must read every status code. The functional
// realtime cases use the published @mozia/js live queries; the security cases also need the
// raw Reverb events, because the SDK maps `record.removed` to `onLeave` and rebuilds each
// record with a fixed shape (any server author field would be dropped).
import { randomBytes, randomUUID } from 'node:crypto';

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const unique = () => randomBytes(4).toString('hex');

/** Polls fn every 100 ms until it is truthy or ms elapse. Returns whether it became truthy. */
export async function waitFor(fn, ms = 15000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(100);
  }
  return Boolean(fn());
}

// ---- request pacing ---------------------------------------------------------------------
//
// Core v1.1.0 allows 120 SDK requests per minute PER APP, shared by every user (finding F5).
// Unpaced, this suite would throttle itself and turn unrelated cases into false results. Every
// request to /api/apps/{id}/... goes through a rolling 60-second window per app, kept below
// the limit with headroom for realtime auth and heartbeats, which are not counted here.
// The rate-limit cases mark their apps exempt: they measure the limiter itself.
const WINDOW_MS = 60_000;
const windows = new Map();
const exempt = new Set();
const paceLimit = Number(process.env.CHAT_PACE_LIMIT ?? 100);
export const throttleStats = { paced: 0, retried429: 0 };
export function exemptFromPacing(appId) { exempt.add(String(appId)); }

async function pace(url) {
  const m = /\/api\/apps\/(\d+)\//.exec(url);
  if (!m || exempt.has(m[1])) return;
  const w = windows.get(m[1]) ?? [];
  windows.set(m[1], w);
  for (;;) {
    const now = Date.now();
    while (w.length && now - w[0] >= WINDOW_MS) w.shift();
    if (w.length < paceLimit) { w.push(now); return; }
    throttleStats.paced++;
    await sleep(WINDOW_MS - (now - w[0]) + 50);
  }
}

/** Waits until `n` requests to the app can go out back to back (for timing-sensitive cases). */
export async function headroom(appId, n) {
  const w = windows.get(String(appId)) ?? [];
  for (;;) {
    const now = Date.now();
    while (w.length && now - w[0] >= WINDOW_MS) w.shift();
    if (w.length + n <= paceLimit) return;
    await sleep(WINDOW_MS - (now - w[0]) + 50);
  }
}

// The published SDK calls the global fetch; wrapping it paces SDK traffic as well. The SDK
// starts its timeout before calling fetch, so its client needs a timeout longer than the
// longest pacing wait (one window).
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  await pace(typeof input === 'string' ? input : input.url);
  return realFetch(input, init);
};

// ---- raw HTTP ---------------------------------------------------------------------------

/**
 * One request to Core. Never throws on an HTTP status: returns { status, json, retryAfter }.
 * A 429 is retried after Retry-After (at most 3 times) unless retry429 is false: a throttled
 * request never reached its handler, so retrying cannot repeat a write.
 */
export async function api(app, { method = 'GET', path, token, body, key = app.clientKey, headers = {}, retry429 = true, raw = false }) {
  const h = { Accept: 'application/json', ...headers };
  if (key) h['X-Mozia-App-Key'] = key;
  if (token) h['X-Mozia-Session-Token'] = token;
  let payload;
  if (body !== undefined) {
    h['Content-Type'] = 'application/json';
    payload = raw ? body : JSON.stringify(body);
  }
  const url = `${app.serverURL}/api/apps/${app.id}${path}`;
  for (let attempt = 0; ; attempt++) {
    // Pace first, then start the timeout: a pacing wait must not count against the request.
    await pace(url);
    const res = await realFetch(url, { method, headers: h, body: payload, signal: AbortSignal.timeout(20000) });
    const retryAfter = Number(res.headers.get('Retry-After') ?? 0);
    if (res.status === 429 && retry429 && attempt < 3) {
      throttleStats.retried429++;
      await sleep(Math.min(Math.max(retryAfter, 1), 65) * 1000);
      continue;
    }
    let json = null;
    const text = await res.text();
    try { json = text ? JSON.parse(text) : null; } catch { json = null; }
    // Rate-limit headers as evidence (limit and remaining only; no identifiers).
    const rateLimit = { limit: res.headers.get('X-RateLimit-Limit'), remaining: res.headers.get('X-RateLimit-Remaining') };
    return { status: res.status, json, retryAfter, rateLimit };
  }
}

const describeRes = (res) => `HTTP ${res.status}${typeof res.json?.code === 'string' ? ` ${res.json.code}` : ''}`;

/**
 * Maps a response to a named outcome by its status, e.g.
 *   outcomeOf(res, { created: [201], refused: [403, 404, 422] }, 'non-member create')
 * Any other status (401 on an authenticated call, 429 left after retries, 5xx, ...) is a
 * harness or environment ERROR, classified FAIL: it is neither a reproduced vulnerability
 * nor a verified protection.
 */
export function outcomeOf(res, map, what) {
  for (const [name, statuses] of Object.entries(map)) {
    if (statuses.includes(res.status)) return name;
  }
  const expected = Object.entries(map).map(([n, s]) => `${n}: ${s.join('/')}`).join('; ');
  throw new Error(`${what}: unexpected ${describeRes(res)} (expected ${expected})`);
}

/** Read access by status: 200 readable, 404 hidden; anything else is a harness ERROR. */
export const visibility = (res, what) => outcomeOf(res, { readable: [200], hidden: [404] }, what);

/** A write by status: 2xx allowed, 403/404 denied; anything else is a harness ERROR. */
export const writeOutcome = (res, what) => outcomeOf(res, { allowed: [200, 201, 204], denied: [403, 404] }, what);

/**
 * A 422 counts as a refusal only when Core says it is about the field under test (error keys
 * `field` or `field.*`). A 422 about anything else means the request itself was wrong: ERROR.
 */
export function assertValidationOn(res, fields, what) {
  const keys = Object.keys(res.json?.errors ?? {});
  const about = keys.some((k) => fields.some((f) => k === f || k.startsWith(`${f}.`)));
  if (res.json?.code !== 'VALIDATION_ERROR' || !about) {
    throw new Error(`${what}: the 422 is not about ${fields.join(' or ')} (errors on: ${keys.join(', ') || 'none'})`);
  }
}

/** Precondition: the session is valid right now, so a later 401/404 is not an auth problem. */
export async function assertSession(app, user, what = user.name) {
  const res = await api(app, { path: '/auth/me', token: user.token });
  if (res.status !== 200 || res.json?.data?.user?.id !== user.id) {
    throw new Error(`precondition: ${what}'s session is not valid (${describeRes(res)})`);
  }
}

/** Throws a harness ERROR (not a security result) unless the status is one of `ok`. */
export function must(res, ok, what) {
  const list = Array.isArray(ok) ? ok : [ok];
  if (!list.includes(res.status)) {
    const msg = typeof res.json?.message === 'string' ? res.json.message.slice(0, 200) : '';
    throw new Error(`${what}: HTTP ${res.status}${msg ? ` (${msg})` : ''}`);
  }
  return res.json;
}

// ---- app users --------------------------------------------------------------------------

/** Signs up a new app user with a unique email; returns { name, id, token, email, password }. */
export async function signUp(app, name, runId) {
  const email = `${name.toLowerCase()}-${runId}-${unique()}@chat-security.test`;
  const password = `Mz-${randomBytes(12).toString('hex')}-Chat!`;
  const res = await api(app, {
    method: 'POST', path: '/auth/signup',
    body: { name, email, password, password_confirmation: password },
  });
  const token = must(res, [200, 201], `sign up ${name}`)?.data?.session_token;
  if (!token) throw new Error(`sign up ${name}: no session token in the response`);
  const id = must(await api(app, { path: '/auth/me', token }), 200, `me ${name}`)?.data?.user?.id;
  if (!Number.isInteger(id)) throw new Error(`me ${name}: no user id`);
  return { name, id, token, email, password };
}

export async function logIn(app, user) {
  const res = await api(app, { method: 'POST', path: '/auth/login', body: { email: user.email, password: user.password } });
  const token = must(res, 200, `log in ${user.name}`)?.data?.session_token;
  if (!token) throw new Error(`log in ${user.name}: no session token`);
  return token;
}

// ---- raw realtime observer --------------------------------------------------------------

let PusherCtor;
async function pusher() {
  if (PusherCtor) return PusherCtor;
  // pusher-js is the realtime client @mozia/js 0.3.0 loads; it is pinned through backend's lockfile.
  const m = await import('pusher-js');
  const d = m?.default;
  PusherCtor = [d, d?.Pusher, m?.Pusher, d?.default].find((c) => typeof c === 'function');
  if (!PusherCtor) throw new Error('pusher-js exports no Pusher constructor');
  return PusherCtor;
}

/**
 * Subscribes like @mozia/js does (POST /realtime/subscribe, then the private Reverb channel) but
 * records every raw event: { event, id, payload }. Resolves when the channel is ready.
 * Returns { events, errors, subscribeStatus, stop(), has(event, id) }.
 * A refusal (403/404) throws unless allowRefusal, which resolves with no channel; any other
 * status is a harness ERROR.
 */
export async function observe(app, token, collection, where, rt, { allowRefusal = false } = {}) {
  const connectionId = `sec-${randomUUID()}`;
  const res = await api(app, {
    method: 'POST', path: '/realtime/subscribe', token,
    headers: { 'X-Connection-Id': connectionId }, body: { collection, where },
  });
  const o = outcomeOf(res, { subscribed: [200, 201], refused: [403, 404] }, `subscribe to ${collection}`);
  if (o === 'refused') {
    if (!allowRefusal) throw new Error(`subscribe to ${collection}: refused with HTTP ${res.status}`);
    return { subscribeStatus: res.status, events: [], errors: [], stop: async () => {}, has: () => false };
  }
  const { subscription_id: subscriptionId, channel } = res.json.data;
  const Pusher = await pusher();
  const client = new Pusher(rt.key, {
    cluster: 'mt1', wsHost: rt.host, wsPort: rt.port, wssPort: rt.port, forceTLS: false,
    enabledTransports: ['ws', 'wss'], disableStats: true,
    authEndpoint: `${app.serverURL}/api/apps/${app.id}/broadcasting/auth`,
    auth: { headers: { 'X-Mozia-App-Key': app.clientKey, 'X-Connection-Id': connectionId, 'X-Mozia-Session-Token': token } },
  });
  const events = [];
  const errors = [];
  const ch = client.subscribe(channel);
  let ready;
  const readyP = new Promise((r) => { ready = r; });
  ch.bind('pusher:subscription_succeeded', () => ready(true));
  ch.bind('pusher:subscription_error', (e) => { errors.push(`subscription_error ${e?.status ?? ''}`); ready(false); });
  ch.bind_global((event, payload) => {
    if (event.startsWith('pusher')) return; // pusher: and pusher_internal: protocol events
    events.push({ event, id: payload?.record?.id, payload });
  });
  const ok = await Promise.race([readyP, sleep(20000).then(() => false)]);
  // Core drops a connection after 120 s without a heartbeat. Every 30 s, so even a full pacing
  // wait (up to 60 s) keeps the connection alive.
  const beat = setInterval(() => {
    api(app, { method: 'POST', path: '/realtime/heartbeat', token, headers: { 'X-Connection-Id': connectionId } }).catch(() => {});
  }, 30_000);
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    clearInterval(beat);
    ch.unbind_all();
    client.unsubscribe(channel);
    client.disconnect();
    await api(app, {
      method: 'POST', path: '/realtime/unsubscribe', token,
      headers: { 'X-Connection-Id': connectionId }, body: { collection, subscription_id: subscriptionId },
    }).catch(() => {});
  };
  if (!ok) {
    await stop();
    throw new Error(`realtime channel for ${collection} never became ready (${errors.join(', ') || 'timeout'})`);
  }
  return { subscribeStatus: res.status, events, errors, stop, has: (event, id) => events.some((e) => e.event === event && e.id === id) };
}

// ---- classification ---------------------------------------------------------------------

/** The target security behaviour did not hold. */
export class Violation extends Error {}
/** The run could not produce enough evidence either way. */
export class Inconclusive extends Error {}

/** Asserts the TARGET (secure) behaviour. A failed assertion is a Violation, never a pass. */
export function secure(condition, message) {
  if (!condition) throw new Violation(message);
}
export function inconclusive(message) {
  throw new Inconclusive(message);
}

/**
 * Classifies one result against what was expected of Core v1.1.0:
 *   expect 'secure'     - the target is expected to hold: ok -> PASS, violation -> FAIL
 *   expect 'vulnerable' - a documented finding:        violation -> XFAIL, ok -> XPASS
 *   expect 'hypothesis' - not established beforehand:  violation -> XFAIL (new, confirmed), ok -> PASS (refuted)
 * Any other error is a harness or environment failure: FAIL, whatever was expected, because it
 * proves nothing. INCONCLUSIVE is accepted only from cases that declare it possible.
 */
export function classify(spec, outcome) {
  if (outcome.kind === 'error') return 'FAIL';
  if (outcome.kind === 'inconclusive') return spec.mayBeInconclusive ? 'INCONCLUSIVE' : 'FAIL';
  const held = outcome.kind === 'ok';
  if (spec.expect === 'secure') return held ? 'PASS' : 'FAIL';
  if (spec.expect === 'vulnerable') return held ? 'XPASS' : 'XFAIL';
  if (spec.expect === 'hypothesis') return held ? 'PASS' : 'XFAIL';
  return 'FAIL';
}
