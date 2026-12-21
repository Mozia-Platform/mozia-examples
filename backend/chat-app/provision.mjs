// Provisions Mozia Secure Chat (template backend/templates/chat-secure) on a LOCAL Mozia Core
// >= 1.7.0. NO trusted relay: the apps talk to Core directly and Core enforces chat security
// through the generic parent-derived access_policy (ADR 0001). This model is security-qualified
// by backend/chat/security.mjs (PASS 35/0/0/0 against published Core v1.7.0).
//
//   cd backend && npm ci && npm run -s provision:chat-app
//
// Steps, all through official tools (mozia-cli 0.7.0, Core's collections API, @mozia/js 0.9.0):
//   1. `mozia login` as the platform administrator.
//   2. `mozia apps create --with-server-key`: a DEDICATED chat app. The server key is used ONLY
//      in memory to set collection schemas and is never written to disk. Unlike the old relay,
//      no long-lived server/REST key is kept anywhere.
//   3. `mozia collections create` + PUT schema for each template collection, forwarding the
//      `messages` access_policy, and `mozia collections permissions`:
//        conversations, messages, directory   app users create,read,update,delete.
//      Core enforces message membership/authorship through the access_policy, not permissions.
//   4. Demo users alice, bob and carol, signed up through @mozia/js with generated passwords;
//      each publishes an opt-in, public-read `directory` record so the others can find them.
//   5. `mozia logout`, whether or not the steps succeeded.
//
// Output (git-ignored) in backend/.generated/:
//   chat-public.env      server URL, app id, PUBLIC client key, conversations/messages/directory
//                        collection ids (+ public Reverb settings when MOZIA_REVERB_* are set).
//                        Safe for the apps; there is no relay URL and no server key.
//   chat-demo-users.env  demo user emails and passwords (mode 0600)
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { Mozia } from '@mozia/js';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(BACKEND, '.generated');
const CLI = join(BACKEND, 'node_modules', 'mozia-cli', 'dist', 'index.js');
const TEMPLATE = JSON.parse(readFileSync(join(BACKEND, 'templates', 'chat-secure', 'template.json'), 'utf8'));

function die(message) {
  console.error(`provision:chat-app: ${message}`);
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
const demoDomain = env.MOZIA_DEMO_EMAIL_DOMAIN || 'mozia-chat.test';

// Disposable local Core only, as for the Tasks backend.
const host = new URL(serverURL).hostname;
if (!/^(127\.0\.0\.1|localhost|\[::1\]|::1|.+\.localhost|.+\.test)$/.test(host)) {
  die(`${serverURL} is not a local server; Mozia Secure Chat is provisioned only on a local Mozia Core`);
}
if (!existsSync(CLI)) die('run `npm ci` in backend/ first');

async function readPassword() {
  if (env.MOZIA_ADMIN_PASSWORD) return env.MOZIA_ADMIN_PASSWORD;
  if (process.stdin.isTTY) die('set MOZIA_ADMIN_PASSWORD or pipe the password on standard input');
  const rl = createInterface({ input: process.stdin });
  for await (const line of rl) { rl.close(); return line; }
  return die('no admin password on standard input');
}

// Its own CLI config directory, so it never shares a token with the other provisioning scripts.
const cliEnv = { ...process.env, MOZIA_CONFIG_DIR: join(OUT, 'mozia-cli-chat-app') };
function mozia(args, input) {
  try {
    return execFileSync(process.execPath, [CLI, ...args], { env: cliEnv, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] });
  } catch (e) {
    // The CLI's output never carries a raw key on failure; keep only the first lines anyway.
    fail(`mozia ${args[0]} ${args[1] ?? ''} failed: ${(e.stderr || e.stdout || e.message).toString().trim().split('\n').slice(0, 3).join(' ')}`);
  }
}
const idOf = (out, what) => Number((/\(id: (\d+)\)/.exec(out) ?? fail(`no ${what} id in CLI output`))[1]);
const lineAfter = (out, label) => {
  const lines = out.split('\n');
  const i = lines.findIndex((l) => l.startsWith(label));
  return i >= 0 ? (lines[i + 1] ?? '').trim() : '';
};
const secret = () => `Mz-${randomBytes(12).toString('hex')}-Chat!`;
// `mode` applies only when a file is created, so it is set again on every write: a file left
// with broader permissions by an earlier run is narrowed too.
function writeEnv(name, values, mode) {
  const body = Object.entries(values).map(([k, v]) => `${k}=${v}`).join('\n') + '\n';
  writeFileSync(join(OUT, name), body, { mode });
  chmodSync(join(OUT, name), mode);
}

mkdirSync(OUT, { recursive: true, mode: 0o700 });
chmodSync(OUT, 0o700); // also when the Tasks provisioning created it first
const adminPassword = await readPassword();
try {
  mozia(['login', '--server', serverURL, '--email', adminEmail, '--password-stdin'], `${adminPassword}\n`);
} catch (e) {
  die(e.message);
}

try {
  // 2. A dedicated app. Names are unique in Core, so the default carries the time of the run.
  const appName = env.MOZIA_CHAT_APP_NAME || `Mozia Secure Chat ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`;
  const appOut = mozia(['apps', 'create', '--name', appName, '--with-server-key']);
  const appId = idOf(appOut, 'app');
  const clientKey = lineAfter(appOut, 'Public key:');
  const serverKey = lineAfter(appOut, 'Secret key:');
  if (!/^mz_client_\w+$/.test(clientKey)) fail('could not read the public client key');
  if (!/^mz_rest_\w+$/.test(serverKey)) fail('could not read the server key');

  // 3. Collections: all created first (a relation's target must exist when its schema is set),
  //    then the schema (forwarding the messages access_policy), then app-user permissions.
  const ids = {};
  for (const c of TEMPLATE.collections) {
    ids[c.name] = idOf(mozia(['collections', 'create', '--app', String(appId), '--name', c.name,
      '--description', c.description]), 'collection');
  }
  for (const c of TEMPLATE.collections) {
    const putBody = { schema: c.schema };
    if (c.access_policy !== undefined) putBody.access_policy = c.access_policy;
    const res = await fetch(`${serverURL}/api/apps/${appId}/collections/${ids[c.name]}`, {
      method: 'PUT',
      headers: { 'X-Mozia-App-Key': serverKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(putBody),
    });
    if (!res.ok) fail(`the schema of ${c.name} answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
    if (c.app_user) {
      mozia(['collections', 'permissions', '--app', String(appId), '--collection', String(ids[c.name]),
        '--app-user', c.app_user, '--yes']);
    }
  }
  // The server key was used only to set schemas; it is now dropped and never written to disk.

  const realtime = env.MOZIA_REVERB_KEY && env.MOZIA_REVERB_HOST && env.MOZIA_REVERB_PORT ? {
    MOZIA_PUBLIC_REVERB_KEY: env.MOZIA_REVERB_KEY,
    MOZIA_PUBLIC_REVERB_HOST: env.MOZIA_REVERB_HOST,
    MOZIA_PUBLIC_REVERB_PORT: env.MOZIA_REVERB_PORT,
    MOZIA_PUBLIC_REVERB_SECURE: env.MOZIA_REVERB_SECURE === 'true' ? 'true' : 'false',
  } : {};
  writeEnv('chat-public.env', {
    MOZIA_PUBLIC_SERVER_URL: serverURL,
    MOZIA_PUBLIC_APP_ID: appId,
    MOZIA_PUBLIC_CLIENT_KEY: clientKey,
    MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID: ids.conversations,
    MOZIA_PUBLIC_MESSAGES_COLLECTION_ID: ids.messages,
    MOZIA_PUBLIC_DIRECTORY_COLLECTION_ID: ids.directory,
    ...realtime,
  }, 0o644);

  // 4. Demo users, through the SDK and the PUBLIC key, exactly as an app signs them up. Each
  //    publishes an opt-in public-read directory record so the others can find them.
  const client = new Mozia({ serverURL, appKey: clientKey, timeoutMs: 15000 });
  const demo = {};
  for (const name of ['alice', 'bob', 'carol']) {
    const email = `${name}@${demoDomain}`;
    const password = secret();
    const display = name[0].toUpperCase() + name.slice(1);
    const signed = await client.auth.signup(appId, { name: display, email, password, passwordConfirmation: password });
    const session = client.withSession(signed.data.session_token);
    await session.records.create(appId, ids.directory,
      { app_user_id: signed.data.user.id, name: display },
      { acl: { read: { public: true }, write: { app_users: [signed.data.user.id] } } });
    await session.auth.logout(appId);
    demo[`CHAT_DEMO_${name.toUpperCase()}_EMAIL`] = email;
    demo[`CHAT_DEMO_${name.toUpperCase()}_PASSWORD`] = password;
    demo[`CHAT_DEMO_${name.toUpperCase()}_ID`] = signed.data.user.id;
  }
  writeEnv('chat-demo-users.env', demo, 0o600);

  console.log(`Mozia Secure Chat is ready on ${serverURL} (no relay; Core 1.7.0 access_policy):
  app "${appName}" (id ${appId}), collections ${JSON.stringify(ids)}
  no server key persisted (used in memory for schemas only)
  demo users: alice, bob, carol @${demoDomain} (passwords in backend/.generated/chat-demo-users.env)
  next: in each app run \`npm run config\`, then the app.`);
} catch (e) {
  console.error(`provision:chat-app: ${e.message}`);
  process.exitCode = 1;
} finally {
  try { mozia(['logout']); } catch (e) { console.error(`provision:chat-app: could not revoke the CLI token: ${e.message}`); }
}
