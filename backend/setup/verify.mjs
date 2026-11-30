// Checks the provisioned Mozia Tasks backend against its contract, on a real Core:
// strict schema, app-user-only permissions, no public-key access, and owner-scoped records.
// Reads the files provision.mjs wrote; prints no key or password.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { Mozia, MoziaError } from '@mozia/js';

const BACKEND = join(dirname(fileURLToPath(import.meta.url)), '..');
const env = (name) => Object.fromEntries(readFileSync(join(BACKEND, '.generated', name), 'utf8')
  .split('\n').filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const pub = env('public.env');
const server = env('server.env');
const demo = env('demo-users.env');
const appId = Number(pub.MOZIA_PUBLIC_APP_ID);
const tasks = Number(pub.MOZIA_PUBLIC_TASKS_COLLECTION_ID);
const base = pub.MOZIA_PUBLIC_SERVER_URL;

const results = [];
async function check(name, fn) {
  try { await fn(); results.push({ name }); console.log(`ok   ${name}`); }
  catch (e) { results.push({ name, error: e.message }); console.log(`FAIL ${name}: ${e.message}`); }
}
const expect = (cond, msg) => { if (!cond) throw new Error(msg); };

const client = new Mozia({ serverURL: base, appKey: pub.MOZIA_PUBLIC_CLIENT_KEY, timeoutMs: 15000 });
const login = async (who) => {
  const s = await client.auth.login(appId, { email: demo[`DEMO_${who}_EMAIL`], password: demo[`DEMO_${who}_PASSWORD`] });
  return client.withSession(s.data.session_token);
};

await check('tasks collection has the strict schema', async () => {
  const res = await fetch(`${base}/api/apps/${appId}/collections/${tasks}`, {
    headers: { 'X-Mozia-App-Key': server.MOZIA_SERVER_KEY, Accept: 'application/json' },
  });
  const body = await res.json();
  const col = body.data ?? body;
  const fields = (col.schema?.fields ?? []).map((f) => `${f.name}:${f.type}${f.required ? '!' : ''}`).join(',');
  expect(col.schema?.strict === true, 'schema is not strict');
  expect(fields === 'title:string!,done:boolean,notes:text', `fields are ${fields}`);
  // Compared as objects: key order is not part of the contract (MySQL's JSON type reorders keys),
  // while types are (true, never 1 or "1").
  expect(isDeepStrictEqual(col.app_user_permissions, { create: true, read: true, update: true, delete: true }),
    `app_user_permissions ${JSON.stringify(col.app_user_permissions)}`);
  expect(col.public_key_permissions == null, 'public keys have access');
});

await check('a public key without a session cannot list tasks', async () => {
  const e = await client.records.query(appId, tasks).then(() => null, (err) => err);
  expect(e instanceof MoziaError && [401, 403, 404].includes(e.status), `answered ${e?.status ?? 'success'}`);
});

await check('each demo user sees exactly their own sample tasks', async () => {
  const alice = await login('ALICE');
  const bob = await login('BOB');
  const a = (await alice.records.query(appId, tasks)).data;
  const b = (await bob.records.query(appId, tasks)).data;
  expect(a.length === 3 && a.every((r) => r.is_owner), `alice sees ${a.length}`);
  expect(b.length === 1 && b.every((r) => r.is_owner), `bob sees ${b.length}`);
  const denied = await bob.records.get(appId, tasks, a[0].id).then(() => null, (err) => err);
  expect(denied instanceof MoziaError && [403, 404].includes(denied.status), 'bob read an alice task');
  await alice.auth.logout(appId);
  await bob.auth.logout(appId);
});

const failures = results.filter((r) => r.error);
mkdirSync('test-results/backend', { recursive: true });
const esc = (s) => s.replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);
writeFileSync('test-results/backend/junit.xml', `<testsuite name="backend-contract" tests="${results.length}" failures="${failures.length}">\n${
  results.map((r) => `  <testcase name="${esc(r.name)}">${r.error ? `<failure message="${esc(r.error)}"/>` : ''}</testcase>`).join('\n')}\n</testsuite>\n`);
console.log(`backend contract: ${results.length - failures.length}/${results.length} passed`);
process.exit(failures.length ? 1 : 0);
