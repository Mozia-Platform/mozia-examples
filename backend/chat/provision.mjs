// SECURITY TEST FIXTURE ONLY - NOT PRODUCTION READY.
//
// Provisions the apps the chat security suite (security.mjs) measures, on a LOCAL, disposable
// Mozia Core v1.1.0. It is not a chat template: see backend/chat/README.md.
//
//   cd backend && npm ci && npm run -s provision:chat
//
// Same official tools as setup/provision.mjs (mozia-cli 0.2.0 and Core's collections API):
//   1. `mozia login` as the platform administrator.
//   2. For each app in fixtures/chat-security.fixture.json: `mozia apps create --with-server-key`,
//      `mozia collections create` for every collection, the schema through
//      PUT /api/apps/{app}/collections/{collection} with the server key, and
//      `mozia collections permissions`.
//   3. `mozia logout`, whether or not the steps succeeded.
//
// App users are NOT created here: the suite signs them up itself with unique emails.
// Every run creates new apps (names carry a run id), so runs never share state.
//
// Output (git-ignored, mode 0600): backend/.generated/chat.env with each app's id, PUBLIC client
// key and collection ids. The server keys are used for the schemas only and never written.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(BACKEND, '.generated');
const CLI = join(BACKEND, 'node_modules', 'mozia-cli', 'dist', 'index.js');
// Core >= 1.7.0 secure template: `messages` opts into the generic parent-derived access_policy
// (ADR 0001), so Core enforces membership, server-assigned authorship and revocation of history.
// The baseline chat-security.fixture.json remains for measuring the vulnerable v1.1.x behaviour.
const FIXTURE = join(BACKEND, 'chat', 'fixtures', 'chat-secure-1.7.0.fixture.json');

function die(message) {
  console.error(`provision:chat: ${message}`);
  process.exit(1);
}
function fail(message) {
  throw new Error(message);
}

const serverURL = (process.env.MOZIA_SERVER_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const adminEmail = process.env.MOZIA_ADMIN_EMAIL || die('set MOZIA_ADMIN_EMAIL');

// Disposable local Core only, as for the Tasks backend.
const host = new URL(serverURL).hostname;
if (!/^(127\.0\.0\.1|localhost|\[::1\]|::1|.+\.localhost|.+\.test)$/.test(host)) {
  die(`${serverURL} is not a local server; the chat security fixture is provisioned only on a local Mozia Core`);
}
if (!existsSync(CLI)) die('run `npm ci` in backend/ first');

async function readPassword() {
  if (process.env.MOZIA_ADMIN_PASSWORD) return process.env.MOZIA_ADMIN_PASSWORD;
  if (process.stdin.isTTY) die('set MOZIA_ADMIN_PASSWORD or pipe the password on standard input');
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) { rl.close(); return line; }
  return die('no admin password on standard input');
}

// A separate CLI config directory from the Tasks provisioning, so the two never share a token.
const cliEnv = { ...process.env, MOZIA_CONFIG_DIR: join(OUT, 'mozia-cli-chat') };
function mozia(args, input) {
  try {
    return execFileSync(process.execPath, [CLI, ...args], { env: cliEnv, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    fail(`mozia ${args[0]} ${args[1] ?? ''} failed: ${(e.stderr || e.stdout || e.message).toString().trim()}`);
  }
}
const idOf = (out, what) => Number((/\(id: (\d+)\)/.exec(out) ?? fail(`no ${what} id in CLI output`))[1]);
const lineAfter = (out, label) => {
  const lines = out.split('\n');
  const i = lines.findIndex((l) => l.startsWith(label));
  return i >= 0 ? (lines[i + 1] ?? '').trim() : '';
};

const fixture = JSON.parse(readFileSync(FIXTURE, 'utf8'));
const runId = `${new Date().toISOString().slice(0, 19).replace(/[-:T]/g, '')}-${randomBytes(3).toString('hex')}`;
mkdirSync(OUT, { recursive: true, mode: 0o700 });

const adminPassword = await readPassword();
try {
  mozia(['login', '--server', serverURL, '--email', adminEmail, '--password-stdin'], `${adminPassword}\n`);
} catch (e) {
  die(e.message);
}

try {
  const out = { CHAT_SECURITY_RUN_ID: runId, CHAT_SERVER_URL: serverURL };
  for (const app of fixture.apps) {
    const appOut = mozia(['apps', 'create', '--name', `${app.name} ${runId}`, '--with-server-key']);
    const appId = idOf(appOut, 'app');
    const clientKey = lineAfter(appOut, 'Public key:');
    const serverKey = lineAfter(appOut, 'Secret key:');
    if (!/^mz_client_\w+$/.test(clientKey)) fail(`could not read the public client key of ${app.key}`);
    if (!/^mz_rest_\w+$/.test(serverKey)) fail(`could not read the server key of ${app.key}`);
    out[`CHAT_${app.key}_APP_ID`] = appId;
    out[`CHAT_${app.key}_CLIENT_KEY`] = clientKey;

    // Every collection first: a relation's target must exist when its schema is applied.
    const ids = {};
    for (const c of app.collections) {
      ids[c.name] = idOf(mozia(['collections', 'create', '--app', String(appId), '--name', c.name,
        '--description', c.description]), 'collection');
      out[`CHAT_${app.key}_COL_${c.name.toUpperCase()}`] = ids[c.name];
    }
    for (const c of app.collections) {
      // Forward the collection's opt-in access_policy (ADR 0001) alongside the schema, so Core
      // actually applies the parent-derived read / server-assigned author policy to the collection.
      // Without this a secure fixture would be provisioned as a plain (vulnerable) collection.
      const putBody = { schema: c.schema };
      if (c.access_policy !== undefined) putBody.access_policy = c.access_policy;
      const res = await fetch(`${serverURL}/api/apps/${appId}/collections/${ids[c.name]}`, {
        method: 'PUT',
        headers: { 'X-Mozia-App-Key': serverKey, 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(putBody),
      });
      if (!res.ok) fail(`schema of ${app.key}/${c.name} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
      // Record, per app, whether a collection inherits (has an access_policy parent) so the suite
      // can exercise the secure-client contract (no client acl.read / no forged author) for it.
      if (c.access_policy?.parent !== undefined) out[`CHAT_${app.key}_${c.name.toUpperCase()}_INHERITING`] = 1;
      const perms = ['collections', 'permissions', '--app', String(appId), '--collection', String(ids[c.name]),
        '--app-user', c.app_user];
      if (c.public_read) perms.push('--public-read');
      mozia([...perms, '--yes']);
    }
    console.log(`provision:chat: ${app.key} app ${appId}, collections ${JSON.stringify(ids)}`);
  }
  const body = Object.entries(out).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  writeFileSync(join(OUT, 'chat.env'), body, { mode: 0o600 });
  console.log(`provision:chat: SECURITY TEST FIXTURE ready (run ${runId}); wrote backend/.generated/chat.env`);
} catch (e) {
  console.error(`provision:chat: ${e.message}`);
  process.exitCode = 1;
} finally {
  try { mozia(['logout']); } catch (e) { console.error(`provision:chat: could not revoke the CLI token: ${e.message}`); }
}
