import { anonymous, config, describeError, isUnauthenticated, session, withSession } from './mozia.js';

const $ = (id) => document.getElementById(id);
const ui = {
  account: $('account'), accountEmail: $('account-email'), logout: $('logout'),
  error: $('error'), notice: $('notice'),
  auth: $('auth'), authTitle: $('auth-title'), authForm: $('auth-form'), authSubmit: $('auth-submit'),
  tabLogin: $('tab-login'), tabSignup: $('tab-signup'), nameRow: $('name-row'), confirmRow: $('confirm-row'),
  tasks: $('tasks'), newTask: $('new-task'), status: $('tasks-status'), list: $('task-list'),
};

let client = null; // the signed-in Mozia client, or null
let mode = 'login';
let tasks = [];

// ---- messages -------------------------------------------------------------------------

function showError(error) {
  ui.error.textContent = describeError(error);
  ui.error.hidden = false;
}
function showNotice(text) {
  ui.notice.textContent = text;
  ui.notice.hidden = !text;
}
function showInvalid(text) {
  ui.error.textContent = text;
  ui.error.hidden = false;
}
function clearMessages() {
  ui.error.hidden = true;
  ui.error.textContent = '';
  showNotice('');
}

// Runs one request with the given controls disabled, and turns errors into messages. An
// expired or revoked session sends the user back to the sign-in form.
async function run(controls, action) {
  clearMessages();
  controls.forEach((c) => { c.disabled = true; });
  try {
    return await action();
  } catch (error) {
    if (client && isUnauthenticated(error)) {
      signedOut('Your session has ended. Please log in again.');
    }
    showError(error);
    return undefined;
  } finally {
    controls.forEach((c) => { c.disabled = false; });
  }
}

// ---- authentication -------------------------------------------------------------------

function setMode(next) {
  mode = next;
  const signup = mode === 'signup';
  ui.tabLogin.setAttribute('aria-selected', String(!signup));
  ui.tabSignup.setAttribute('aria-selected', String(signup));
  ui.nameRow.hidden = !signup;
  ui.confirmRow.hidden = !signup;
  ui.authTitle.textContent = signup ? 'Create an account' : 'Sign in';
  ui.authSubmit.textContent = signup ? 'Sign up' : 'Log in';
  ui.authForm.password.autocomplete = signup ? 'new-password' : 'current-password';
}

async function signedIn(token, user) {
  session.save(token);
  client = withSession(token);
  ui.accountEmail.textContent = user.email ?? `user ${user.id}`;
  ui.account.hidden = false;
  ui.auth.hidden = true;
  ui.tasks.hidden = false;
  ui.authForm.reset();
  await loadTasks();
}

function signedOut(message) {
  session.clear();
  client = null;
  tasks = [];
  ui.list.replaceChildren();
  ui.account.hidden = true;
  ui.tasks.hidden = true;
  ui.auth.hidden = false;
  showNotice(message ?? '');
}

ui.tabLogin.addEventListener('click', () => setMode('login'));
ui.tabSignup.addEventListener('click', () => setMode('signup'));

ui.authForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  const f = ui.authForm;
  const email = f.email.value.trim();
  const password = f.password.value;
  const result = await run([ui.authSubmit], () => (mode === 'signup'
    ? anonymous.auth.signup(config.appId, {
      name: f.name.value.trim() || email, email, password,
      passwordConfirmation: f.passwordConfirmation.value,
    })
    : anonymous.auth.login(config.appId, { email, password })));
  if (result) await signedIn(result.data.session_token, result.data.user);
});

ui.logout.addEventListener('click', async () => {
  const current = client;
  // Revoke the session on the server first. The local token is removed either way.
  const ok = await run([ui.logout], async () => { await current.auth.logout(config.appId); return true; });
  signedOut(ok ? 'You are logged out.' : 'Logged out on this device; the server could not revoke the session.');
});

// ---- tasks ----------------------------------------------------------------------------

function render() {
  ui.list.replaceChildren(...tasks.map(renderTask));
  ui.status.textContent = tasks.length === 0 ? 'No tasks yet. Add your first one above.'
    : `${tasks.filter((t) => t.data.done).length} of ${tasks.length} done`;
}

function renderTask(task) {
  const li = document.createElement('li');
  li.className = task.data.done ? 'task done' : 'task';

  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = Boolean(task.data.done);
  toggle.setAttribute('aria-label', `Done: ${task.data.title}`);

  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = task.data.title; // text only: user content is never parsed as HTML

  const rename = button('Rename', `Rename ${task.data.title}`, 'secondary');
  const remove = button('Delete', `Delete ${task.data.title}`, 'danger');
  const controls = [toggle, rename, remove];

  toggle.addEventListener('change', () => update(task, { done: toggle.checked }, controls));
  rename.addEventListener('click', () => startRename(li, task, controls));
  remove.addEventListener('click', async () => {
    const done = await run(controls, () => client.records.delete(config.appId, config.tasksCollectionId, task.id));
    if (done) { tasks = tasks.filter((t) => t.id !== task.id); render(); }
  });

  li.append(toggle, title, rename, remove);
  return li;
}

function button(text, label, kind) {
  const b = document.createElement('button');
  b.type = 'button';
  b.textContent = text;
  b.className = kind;
  b.setAttribute('aria-label', label);
  return b;
}

function startRename(li, task, controls) {
  const form = document.createElement('form');
  form.className = 'row grow';
  const input = document.createElement('input');
  input.value = task.data.title;
  input.maxLength = 200;
  input.setAttribute('aria-label', `New title for ${task.data.title}`);
  const save = button('Save', `Save title for ${task.data.title}`, '');
  save.type = 'submit';
  form.append(input, save);
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const title = input.value.trim();
    if (!title) { showInvalid('A task needs a title.'); return; }
    update(task, { title }, [...controls, input, save]);
  });
  li.querySelector('.title').replaceWith(form);
  input.focus();
}

async function update(task, changes, controls) {
  const result = await run(controls, () => client.records.patch(config.appId, config.tasksCollectionId, task.id, changes));
  if (result) tasks = tasks.map((t) => (t.id === task.id ? result.data : t));
  render(); // also restores the previous state after a failed update
}

async function loadTasks() {
  ui.list.setAttribute('aria-busy', 'true');
  ui.status.textContent = 'Loading tasks…';
  const result = await run([], () => client.records.query(config.appId, config.tasksCollectionId, { limit: 100 }));
  ui.list.setAttribute('aria-busy', 'false');
  if (result) { tasks = result.data; render(); } else if (client) { ui.status.textContent = 'Could not load tasks.'; }
}

ui.newTask.addEventListener('submit', async (event) => {
  event.preventDefault();
  const input = ui.newTask.title;
  const controls = [...ui.newTask.elements];
  // Check the title here: Mozia Core 1.1 rejects a MISSING required field with 422, but it
  // stores an empty string as null instead of rejecting it.
  const title = input.value.trim();
  if (!title) { showInvalid('A task needs a title.'); return; }
  const result = await run(controls, () => client.records.create(config.appId, config.tasksCollectionId, {
    title, done: false,
  }));
  if (result) { tasks = [result.data, ...tasks]; input.value = ''; render(); }
});

// ---- start ----------------------------------------------------------------------------

async function start() {
  setMode('login');
  const token = session.read();
  if (!token) { signedOut(); return; }
  const me = await run([], () => withSession(token).auth.me(config.appId));
  if (me) await signedIn(token, me.data.user); else signedOut();
}

start();
