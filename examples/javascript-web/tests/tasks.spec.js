// Real-backend acceptance for the Mozia Tasks web example. Needs a local Mozia Core
// provisioned by backend/setup/provision.mjs (which writes .env.local and the demo users).
// Logins are spread over the three demo users to stay within Core's per-user login limit
// (10 per minute per email, IP and app).
import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { Mozia, MoziaError } from '@mozia/js';

const readEnv = (path) => Object.fromEntries(readFileSync(new URL(path, import.meta.url), 'utf8')
  .split('\n').filter((l) => /^[A-Z0-9_]+=/.test(l)).map((l) => l.split(/=(.*)/s).slice(0, 2)));
const pub = readEnv('../.env.local');
const demo = readEnv('../../../backend/.generated/demo-users.env');
const appId = Number(pub.MOZIA_PUBLIC_APP_ID);
const tasksId = Number(pub.MOZIA_PUBLIC_TASKS_COLLECTION_ID);
const sdk = new Mozia({ serverURL: pub.MOZIA_PUBLIC_SERVER_URL, appKey: pub.MOZIA_PUBLIC_CLIENT_KEY });

const unique = () => randomBytes(4).toString('hex');
const tokenOf = (page) => page.evaluate(() => sessionStorage.getItem('mozia-tasks.session'));

async function login(page, email, password) {
  await page.goto('/');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your tasks' })).toBeVisible();
}

async function signUp(page) {
  const email = `user-${unique()}@mozia-tasks.test`;
  const password = `Mz-${unique()}-${unique()}!`;
  await page.goto('/');
  await page.getByRole('tab', { name: 'Sign up' }).click();
  await page.getByLabel('Name').fill('Test User');
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByLabel('Confirm password').fill(password);
  await page.getByRole('button', { name: 'Sign up', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your tasks' })).toBeVisible();
  return { email, password };
}

const taskItem = (page, title) => page.locator('#task-list li').filter({ hasText: title });

test('a demo user sees only their own sample tasks @mobile', async ({ page }) => {
  await login(page, demo.DEMO_ALICE_EMAIL, demo.DEMO_ALICE_PASSWORD);
  await expect(taskItem(page, 'Read the Mozia quick start')).toBeVisible();
  await expect(page.getByLabel('Done: Read the Mozia quick start')).toBeChecked();
  await expect(taskItem(page, "Bob's first task")).toHaveCount(0);
});

test('a new user creates, updates and deletes a task, persisted by Core @mobile', async ({ page }) => {
  const user = await signUp(page);
  await expect(page.getByText('No tasks yet')).toBeVisible();
  await expect(page.locator('#account-email')).toHaveText(user.email);

  const title = `Write the release notes ${unique()}`;
  await page.getByLabel('New task').fill(title);
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(taskItem(page, title)).toBeVisible();
  await expect(page.getByText('0 of 1 done')).toBeVisible();

  await page.reload(); // the session survives a reload; the list comes back from Core
  await expect(taskItem(page, title)).toBeVisible();

  await page.getByLabel(`Done: ${title}`).check();
  await expect(page.getByText('1 of 1 done')).toBeVisible();
  await page.reload();
  await expect(page.getByLabel(`Done: ${title}`)).toBeChecked();

  const renamed = `${title} (final)`;
  await page.getByRole('button', { name: `Rename ${title}` }).click();
  await page.getByLabel(`New title for ${title}`).fill(renamed);
  await page.getByRole('button', { name: `Save title for ${title}` }).click();
  await expect(taskItem(page, renamed)).toBeVisible();
  await page.reload();
  await expect(taskItem(page, renamed)).toBeVisible();

  await page.getByRole('button', { name: `Delete ${renamed}` }).click();
  await expect(page.getByText('No tasks yet')).toBeVisible();
  await page.reload();
  await expect(page.getByText('No tasks yet')).toBeVisible();
});

test("a long list pages with Core's cursor", async ({ page }) => {
  await login(page, demo.DEMO_ALICE_EMAIL, demo.DEMO_ALICE_PASSWORD);
  // Alice has three sample tasks; two per page leaves one for "Load more".
  await page.goto('/?pageSize=2');
  await expect(page.locator('#task-list li')).toHaveCount(2);
  await expect(page.locator('#tasks-status')).toHaveText(/ of 2\+ done$/);
  await page.getByRole('button', { name: 'Load more' }).click();
  await expect(page.locator('#task-list li')).toHaveCount(3);
  await expect(taskItem(page, 'Read the Mozia quick start')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Load more' })).toBeHidden();
  await expect(page.getByText('2 of 3 done')).toBeVisible();
});

test('realtime (Beta) shows changes made elsewhere without a reload', async ({ page }) => {
  test.skip(!pub.MOZIA_PUBLIC_REVERB_KEY, 'realtime is not configured (no MOZIA_PUBLIC_REVERB_* in .env.local)');
  await login(page, demo.DEMO_BOB_EMAIL, demo.DEMO_BOB_PASSWORD);
  await expect(page.locator('#live')).toHaveText('Live updates (Beta): on', { timeout: 20_000 });

  // Another client of the same user, through the SDK.
  const elsewhere = sdk.withSession(await tokenOf(page));
  const title = `From another device ${unique()}`;
  const made = await elsewhere.records.create(appId, tasksId, { title, done: false });
  await expect(taskItem(page, title)).toBeVisible({ timeout: 15_000 });
  await expect(taskItem(page, title)).toHaveCount(1);

  await elsewhere.records.patch(appId, tasksId, made.data.id, { done: true });
  await expect(page.getByLabel(`Done: ${title}`)).toBeChecked({ timeout: 15_000 });

  await elsewhere.records.delete(appId, tasksId, made.data.id);
  await expect(taskItem(page, title)).toHaveCount(0, { timeout: 15_000 });
});

test("Core's ACL keeps a user's task away from other users", async ({ page }) => {
  await login(page, demo.DEMO_ALICE_EMAIL, demo.DEMO_ALICE_PASSWORD);
  const title = `Private ${unique()}`;
  await page.getByLabel('New task').fill(title);
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(taskItem(page, title)).toBeVisible();

  const owner = sdk.withSession(await tokenOf(page));
  const mine = (await owner.records.query(appId, tasksId)).data.find((r) => r.data.title === title);
  expect(mine?.is_owner).toBe(true);

  const bob = await sdk.auth.login(appId, { email: demo.DEMO_BOB_EMAIL, password: demo.DEMO_BOB_PASSWORD });
  const other = sdk.withSession(bob.data.session_token);
  const seen = await other.records.query(appId, tasksId);
  expect(seen.data.map((r) => r.id)).not.toContain(mine.id);
  const read = await other.records.get(appId, tasksId, mine.id).then(() => null, (e) => e);
  expect(read).toBeInstanceOf(MoziaError);
  expect([403, 404]).toContain(read.status);
  const write = await other.records.patch(appId, tasksId, mine.id, { done: true }).then(() => null, (e) => e);
  expect([403, 404]).toContain(write.status);
  await other.auth.logout(appId);

  await page.getByRole('button', { name: `Delete ${title}` }).click(); // leave Alice's list as it was
  await expect(taskItem(page, title)).toHaveCount(0);
});

test('errors from Core and from the network are shown to the user', async ({ page }) => {
  await page.goto('/');
  await page.getByLabel('Email').fill(demo.DEMO_ALICE_EMAIL);
  await page.getByLabel('Password', { exact: true }).fill('not-the-password');
  await page.getByRole('button', { name: 'Log in', exact: true }).click();
  // Core 1.1 answers a wrong password with 422 VALIDATION_ERROR, not 401.
  await expect(page.getByRole('alert')).toContainText('VALIDATION_ERROR (422)');
  await expect(page.getByRole('alert')).toContainText('credentials are incorrect');
  await expect(page.getByRole('heading', { name: 'Your tasks' })).toBeHidden();

  await login(page, demo.DEMO_BOB_EMAIL, demo.DEMO_BOB_PASSWORD);
  // The browser's `required` check stops an empty title; a title of spaces passes it and is
  // refused by the app (Core 1.1 would store it as null). Nothing reaches Core.
  const created = [];
  page.on('request', (r) => { if (r.method() === 'POST' && /\/records$/.test(r.url())) created.push(r.url()); });
  await page.getByLabel('New task').fill('   ');
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('alert')).toHaveText('A task needs a title.');
  expect(created).toHaveLength(0);

  await page.route(/\/api\/apps\/\d+\/collections\/\d+\/records/, (route) => route.abort('internetdisconnected'));
  await page.getByLabel('New task').fill('Never saved');
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('alert')).toContainText('NETWORK_ERROR');
  await expect(taskItem(page, 'Never saved')).toHaveCount(0);
});

test('the task list shows a loading state while Core answers', async ({ page }) => {
  await login(page, demo.DEMO_BOB_EMAIL, demo.DEMO_BOB_PASSWORD);
  await page.route(/\/records(\?|$)/, async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await page.reload();
  await expect(page.getByText('Loading tasks…')).toBeVisible();
  await expect(page.locator('#task-list')).toHaveAttribute('aria-busy', 'true');
  await expect(taskItem(page, "Bob's first task")).toBeVisible();
  await expect(page.locator('#task-list')).toHaveAttribute('aria-busy', 'false');

  // While a write is pending, its controls are disabled, so it cannot be sent twice.
  await page.route(/\/records$/, async (route) => {
    await new Promise((r) => setTimeout(r, 800));
    await route.continue();
  });
  await page.getByLabel('New task').fill('Pending task');
  await page.getByRole('button', { name: 'Add' }).click();
  await expect(page.getByRole('button', { name: 'Add' })).toBeDisabled();
  await expect(taskItem(page, 'Pending task')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add' })).toBeEnabled();
  await page.getByRole('button', { name: 'Delete Pending task' }).click();
  await expect(taskItem(page, 'Pending task')).toHaveCount(0);
});

test('a session revoked elsewhere sends the user back to sign-in on the next start', async ({ page }) => {
  await login(page, demo.DEMO_CAROL_EMAIL, demo.DEMO_CAROL_PASSWORD);
  const token = await tokenOf(page);
  await sdk.withSession(token).auth.logout(appId); // e.g. "sign out everywhere"
  await page.reload();
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  await expect(page.getByRole('alert')).toContainText('(401)');
  expect(await tokenOf(page)).toBeNull();
});

test('logging out revokes the session on the server and clears it locally', async ({ page }) => {
  await login(page, demo.DEMO_CAROL_EMAIL, demo.DEMO_CAROL_PASSWORD);
  const token = await tokenOf(page);
  expect(token).toBeTruthy();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.getByText('You are logged out.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Log in', exact: true })).toBeVisible();
  expect(await tokenOf(page)).toBeNull();

  const after = await sdk.withSession(token).auth.me(appId).then(() => null, (e) => e);
  expect(after).toBeInstanceOf(MoziaError);
  expect(after.status).toBe(401);

  await page.reload(); // nothing to restore
  await expect(page.getByRole('heading', { name: 'Your tasks' })).toBeHidden();
});
