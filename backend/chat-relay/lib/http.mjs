// The relay's HTTP interface (node:http, no framework). JSON in and out, Core-style envelopes:
//   { success: true, data }                 or   { success: false, code, message, errors? }
//
// Every route but /v1/health needs `Authorization: Bearer <app-user session token>`. The relay
// asks Core who that is (`whoIs`) on EVERY request, so a logged-out or revoked session stops
// working at once. Tokens, keys and message bodies are never logged.
//
// No CORS headers: the chat clients are an Electron main process and a native app, never a
// web page, so browsers are refused by default.
import { createServer } from 'node:http';

import { RelayError } from './relay.mjs';

const MAX_BODY_BYTES = 16 * 1024;
const TOKEN = /^[A-Za-z0-9._~+/=|-]{1,512}$/;

const ROUTES = [
  { method: 'GET', path: /^\/v1\/health$/, auth: false, run: async () => ({ ok: true }) },
  { method: 'POST', path: /^\/v1\/me$/, run: (relay, user, body) => relay.register(user, body ?? {}) },
  { method: 'GET', path: /^\/v1\/directory$/, run: (relay, user) => relay.directory(user) },
  { method: 'POST', path: /^\/v1\/conversations$/, status: 201, run: (relay, user, body) => relay.createConversation(user, body) },
  {
    method: 'POST', path: /^\/v1\/conversations\/([^/]+)\/messages$/, status: 201,
    run: (relay, user, body, [id]) => relay.sendMessage(user, id, body),
  },
  {
    method: 'POST', path: /^\/v1\/conversations\/([^/]+)\/members$/,
    // changeMembers answers { status, body }: 202 while the message rewrite is still running.
    run: (relay, user, body, [id]) => relay.changeMembers(user, id, body), withStatus: true,
  },
];

export function createRelayServer({ relay, core, log = () => {} }) {
  return createServer(async (req, res) => {
    const started = Date.now();
    let userId = '-';
    let status = 500;
    try {
      const url = new URL(req.url ?? '/', 'http://relay.invalid');
      const route = ROUTES.find((r) => r.path.test(url.pathname));
      if (!route) throw new RelayError(404, 'NOT_FOUND', 'No such route.');
      if (req.method !== route.method) throw new RelayError(405, 'METHOD_NOT_ALLOWED', `Use ${route.method}.`);
      const params = route.path.exec(url.pathname).slice(1);

      let user = null;
      if (route.auth !== false) {
        const header = req.headers.authorization ?? '';
        const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
        if (!TOKEN.test(token)) throw new RelayError(401, 'UNAUTHENTICATED', 'Send your session as Authorization: Bearer <token>.');
        user = await core.whoIs(token);
        userId = String(user.id);
      }
      const body = req.method === 'POST' ? await readJson(req) : undefined;
      const result = await route.run(relay, user, body, params);
      status = route.withStatus ? result.status : (route.status ?? 200);
      send(res, status, { success: true, data: route.withStatus ? result.body : result });
    } catch (error) {
      const e = error instanceof RelayError ? error : new RelayError(500, 'SERVER_ERROR', 'The chat relay failed.');
      if (!(error instanceof RelayError)) log(`unexpected error: ${error?.stack?.split('\n')[0] ?? error}`);
      status = e.status;
      const payload = { success: false, code: e.code, message: e.message };
      if (e.status === 422 && e.field) payload.errors = { [e.field]: [e.message] };
      const headers = e.retryAfter ? { 'Retry-After': String(e.retryAfter) } : {};
      send(res, status, payload, headers);
    } finally {
      // Route and outcome only: never a token, a key or a message.
      log(`${req.method} ${routeLabel(req.url)} ${status} user=${userId} ${Date.now() - started}ms`);
    }
  });
}

function routeLabel(rawUrl) {
  const path = (rawUrl ?? '/').split('?')[0];
  return path.replace(/\/conversations\/[^/]+/, '/conversations/:id').slice(0, 80);
}

async function readJson(req) {
  const type = (req.headers['content-type'] ?? '').split(';')[0].trim().toLowerCase();
  const declared = Number(req.headers['content-length'] ?? 0);
  if (declared > MAX_BODY_BYTES) throw new RelayError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new RelayError(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
    chunks.push(chunk);
  }
  if (size === 0) return {};
  if (type !== 'application/json') throw new RelayError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Send JSON (Content-Type: application/json).');
  try {
    const value = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (value === null || typeof value !== 'object' || Array.isArray(value)) throw new Error('not an object');
    return value;
  } catch {
    throw new RelayError(400, 'BAD_REQUEST', 'The request body is not a JSON object.');
  }
}

function send(res, status, payload, headers = {}) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}
