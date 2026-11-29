// Provisions the shared Mozia Tasks backend on a LOCAL Mozia Core v1.1.0.
//
//   cd backend && npm ci && npm run provision
//
// Steps, all through official tools:
//   1. `mozia login` (mozia-cli 0.2.0) as the platform administrator.
//   2. `mozia apps create --with-server-key`: the app, its public client key and one server key.
//   3. `mozia collections create`: the `tasks` collection.
//   4. PUT /api/apps/{app}/collections/{collection} with the server key: the strict schema in
//      fixtures/tasks.schema.json (the CLI has no schema option).
//   5. `mozia collections permissions --app-user create,read,update,delete`: signed-in app users
//      may manage tasks; public keys get nothing. Core makes every record an app user creates
//      owner-scoped, so each user sees only their own tasks.
//   6. @mozia/js 0.3.0: signs up the demo app users and creates their sample tasks.
//   7. `mozia logout`: the CLI token is revoked again.
//
// Output (git-ignored) in backend/.generated/:
//   public.env      server URL, app id, PUBLIC client key, tasks collection id (safe for apps),
//                   plus the public Reverb settings when MOZIA_REVERB_* are set (realtime, Beta)
//   server.env      the server key (secret; mode 0600; never give it to an app)
//   demo-users.env  demo user emails and generated passwords (mode 0600)
// and examples/javascript-web/.env.local, a copy of public.env.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Mozia } from '@mozia/js';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const ROOT = join(BACKEND, '..');
const OUT = join(BACKEND, '.generated');
const CLI = join(BACKEND, 'node_modules', 'mozia-cli', 'dist', 'index.js');

// Before login: print and stop. After login: throw, so the CLI token is still revoked.
function die(message) {
  console.error(`provision: ${message}`);
  process.exit(1);
}
function fail(message) {
  throw new Error(message);
}

function loadEnvFile(path) {
  const env = {};
  if (!existsSync(path)) return env;
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (m && !line.trimStart().startsWith('#')) env[m[1]] = m[2];
  }
  return env;
}

const env = { ...loadEnvFile(join(BACKEND, '.env')), ...process.env };
const serverURL = (env.MOZIA_SERVER_URL || 'http://127.0.0.1:8080').replace(/\/+$/, '');
const adminEmail = env.MOZIA_ADMIN_EMAIL || die('set MOZIA_ADMIN_EMAIL (see backend/.env.example)');
// App names are unique in Core, so the default name carries the time of the run.
const appName = env.MOZIA_APP_NAME || `Mozia Tasks ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`;
const demoDomain = env.MOZIA_DEMO_EMAIL_DOMAIN || 'mozia-tasks.test';

// The examples run against a local, disposable Core. Refuse anything else.
const host = new URL(serverURL).hostname;
if (!/^(127\.0\.0\.1|localhost|\[::1\]|::1|.+\.localhost|.+\.test)$/.test(host)) {
  die(`${serverURL} is not a local server; the examples provision only a local Mozia Core`);
}
if (!existsSync(CLI)) die('run `npm ci` in backend/ first');

async function readPassword() {
  if (env.MOZIA_ADMIN_PASSWORD) return env.MOZIA_ADMIN_PASSWORD;
  if (!process.stdin.isTTY) {
    const rl = createInterface({ input: process.stdin });
    for await (const line of rl) { rl.close(); return line; }
    die('no admin password on standard input');
  }
  process.stdout.write(`Password for ${adminEmail}: `);
  const rl = createInterface({ input: process.stdin, output: process.stdout, terminal: true });
  rl._writeToOutput = () => {}; // do not echo the password
  const pw = await new Promise((resolve) => rl.question('', resolve));
  rl.close();
  process.stdout.write('\n');
  return pw;
}

const cliEnv = { ...process.env, MOZIA_CONFIG_DIR: join(OUT, 'mozia-cli') };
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
const secret = () => `Mz-${randomBytes(12).toString('hex')}-Tasks!`;

// `mode` applies only when a file is created, so it is set again on every write: a file left
// with broader permissions by an earlier run is narrowed too.
function writeEnv(name, values, mode) {
  const body = Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  writeFileSync(join(OUT, name), body, { mode });
  chmodSync(join(OUT, name), mode);
}

mkdirSync(OUT, { recursive: true, mode: 0o700 });
chmodSync(OUT, 0o700); // also when an older run created it with broader permissions

// 1. Log in.
const adminPassword = await readPassword();
try {
  mozia(['login', '--server', serverURL, '--email', adminEmail, '--password-stdin'], `${adminPassword}\n`);
} catch (e) {
  die(e.message);
}

try {

  // 2. App with its public client key and one server key (both shown once by the CLI).
  const appOut = mozia(['apps', 'create', '--name', appName, '--with-server-key']);
  const appId = idOf(appOut, 'app');
  const clientKey = lineAfter(appOut, 'Public key:');
  const serverKey = lineAfter(appOut, 'Secret key:');
  if (!/^mz_client_\w+$/.test(clientKey)) fail('could not read the public client key from `mozia apps create`');
  if (!/^mz_rest_\w+$/.test(serverKey)) fail('could not read the server key from `mozia apps create`');
  writeEnv('server.env', {
    MOZIA_SERVER_URL: serverURL, MOZIA_APP_ID: appId, MOZIA_SERVER_KEY: serverKey,
  }, 0o600);

  // 3. Collection.
  const collectionId = idOf(mozia(['collections', 'create', '--app', String(appId), '--name', 'tasks',
    '--description', 'Mozia Tasks: one record per task, owned by the app user who created it']), 'collection');

  // 4. Schema, through the documented API (the CLI has no schema option).
  const schema = JSON.parse(readFileSync(join(BACKEND, 'fixtures', 'tasks.schema.json'), 'utf8'));
  const res = await fetch(`${serverURL}/api/apps/${appId}/collections/${collectionId}`, {
    method: 'PUT',
    headers: { 'X-Mozia-App-Key': serverKey, 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ schema }),
  });
  if (!res.ok) fail(`setting the tasks schema answered ${res.status}: ${await res.text()}`);

  // 5. Signed-in app users may manage tasks; public keys get nothing.
  mozia(['collections', 'permissions', '--app', String(appId), '--collection', String(collectionId),
    '--app-user', 'create,read,update,delete', '--yes']);

  // Realtime (Beta) is optional: with MOZIA_REVERB_KEY, _HOST and _PORT set (CI sets them), the
  // apps get Core's Reverb settings too. The Reverb app KEY is public, like a Pusher key; the
  // Reverb secret never leaves Core.
  const realtime = env.MOZIA_REVERB_KEY && env.MOZIA_REVERB_HOST && env.MOZIA_REVERB_PORT ? {
    MOZIA_PUBLIC_REVERB_KEY: env.MOZIA_REVERB_KEY,
    MOZIA_PUBLIC_REVERB_HOST: env.MOZIA_REVERB_HOST,
    MOZIA_PUBLIC_REVERB_PORT: env.MOZIA_REVERB_PORT,
    MOZIA_PUBLIC_REVERB_SECURE: env.MOZIA_REVERB_SECURE === 'true' ? 'true' : 'false',
  } : {};
  writeEnv('public.env', {
    MOZIA_PUBLIC_SERVER_URL: serverURL,
    MOZIA_PUBLIC_APP_ID: appId,
    MOZIA_PUBLIC_CLIENT_KEY: clientKey,
    MOZIA_PUBLIC_TASKS_COLLECTION_ID: collectionId,
    ...realtime,
  }, 0o644);

  // 6. Demo users and their sample tasks, through the SDK.
  const samples = JSON.parse(readFileSync(join(BACKEND, 'fixtures', 'sample-tasks.json'), 'utf8'));
  const client = new Mozia({ serverURL, appKey: clientKey, timeoutMs: 15000 });
  const demo = {};
  for (const [name, tasks] of Object.entries(samples)) {
    const email = `${name}@${demoDomain}`;
    const password = secret();
    const signed = await client.auth.signup(appId, {
      name: name[0].toUpperCase() + name.slice(1), email, password, passwordConfirmation: password,
    });
    const user = client.withSession(signed.data.session_token);
    for (const task of tasks) await user.records.create(appId, collectionId, { done: false, ...task });
    await user.auth.logout(appId);
    demo[`DEMO_${name.toUpperCase()}_EMAIL`] = email;
    demo[`DEMO_${name.toUpperCase()}_PASSWORD`] = password;
  }
  writeEnv('demo-users.env', demo, 0o600);
  copyFileSync(join(OUT, 'public.env'), join(ROOT, 'examples', 'javascript-web', '.env.local'));

  console.log(`Mozia Tasks is ready on ${serverURL}:
  app "${appName}" (id ${appId}), tasks collection id ${collectionId}
  demo users: ${Object.keys(samples).map((n) => `${n}@${demoDomain}`).join(', ')} (passwords in backend/.generated/demo-users.env)
  wrote backend/.generated/{public,server,demo-users}.env and examples/javascript-web/.env.local`);
} catch (e) {
  console.error(`provision: ${e.message}`);
  process.exitCode = 1;
} finally {
  // 7. Revoke the CLI token, whether or not the steps above succeeded.
  try { mozia(['logout']); } catch (e) { console.error(`provision: could not revoke the CLI token: ${e.message}`); }
}

