import {
  anonymous, config, describeError, isNotFound, isUnauthenticated, realtimeEnabled, session, withSession,
} from './mozia.js';
import { afterWrite, toTask } from './records.js';

const $ = (id) => document.getElementById(id);
const ui = {
  account: $('account'), accountEmail: $('account-email'), logout: $('logout'),
  error: $('error'), notice: $('notice'),
  auth: $('auth'), authTitle: $('auth-title'), authForm: $('auth-form'), authSubmit: $('auth-submit'),
  tabLogin: $('tab-login'), tabSignup: $('tab-signup'), nameRow: $('name-row'), confirmRow: $('confirm-row'),
  tasks: $('tasks'), newTask: $('new-task'), status: $('tasks-status'), list: $('task-list'),
  loadMore: $('load-more'), live: $('live'),
  searchForm: $('search-form'), searchInput: $('search-input'), searchClear: $('search-clear'),
  filterAll: $('filter-all'), filterActive: $('filter-active'), filterDone: $('filter-done'),
};

// Tasks per page. `?pageSize=` (1-100) overrides it, so the acceptance tests can page through
// a demo user's few tasks.
const PAGE_SIZE = Math.min(100, Math.max(1, Number(new URLSearchParams(location.search).get('pageSize')) || 50));

let client = null; // the signed-in Mozia client, or null
let mode = 'login';
let tasks = []; // { id, title, done }, newest first
let nextCursor = null; // Core's cursor for the next page, or null on the last one
let stopLive = null; // ends the realtime subscription, when there is one
let filter = 'all'; // 'all' | 'active' | 'done' — client-side view filter
let searchResults = null; // null = showing the task list; an array = showing search hits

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
  startLive();
}

function signedOut(message) {
  stopLiveUpdates();
  session.clear();
  client = null;
  tasks = [];
  nextCursor = null;
  searchResults = null;
  filter = 'all';
  ui.list.replaceChildren();
  ui.loadMore.hidden = true;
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
  stopLiveUpdates(); // while the session can still unsubscribe
  // Revoke the session on the server first. The local token is removed either way.
  const ok = await run([ui.logout], async () => { await current.auth.logout(config.appId); return true; });
  signedOut(ok ? 'You are logged out.' : 'Logged out on this device; the server could not revoke the session.');
});

// ---- tasks ----------------------------------------------------------------------------

// The view is either the task list or a set of search hits, narrowed by the active filter.
function displayed() {
  const base = searchResults !== null ? searchResults : tasks;
  if (filter === 'active') return base.filter((t) => !t.done);
  if (filter === 'done') return base.filter((t) => t.done);
  return base;
}

function render() {
  const rows = displayed();
  ui.list.replaceChildren(...rows.map(renderTask));
  if (searchResults !== null) {
    ui.status.textContent = searchResults.length === 0 ? 'No tasks match your search.'
      : `${rows.length} search result${rows.length === 1 ? '' : 's'}${filter === 'all' ? '' : ` (${filter})`}`;
  } else {
    ui.status.textContent = tasks.length === 0 ? 'No tasks yet. Add your first one above.'
      : `${tasks.filter((t) => t.done).length} of ${tasks.length}${nextCursor ? '+' : ''} done${filter === 'all' ? '' : `, showing ${filter}`}`;
  }
  // "Load more" pages the full list; it is meaningless while showing search hits.
  ui.loadMore.hidden = searchResults !== null || !nextCursor;
  ui.searchClear.hidden = searchResults === null;
}

function renderTask(task) {
  const li = document.createElement('li');
  li.className = task.done ? 'task done' : 'task';

  const toggle = document.createElement('input');
  toggle.type = 'checkbox';
  toggle.checked = Boolean(task.done);
  toggle.setAttribute('aria-label', `Done: ${task.title}`);

  const title = document.createElement('span');
  title.className = 'title';
  title.textContent = task.title; // text only: user content is never parsed as HTML

  const rename = button('Rename', `Rename ${task.title}`, 'secondary');
  const remove = button('Delete', `Delete ${task.title}`, 'danger');
  const controls = [toggle, rename, remove];

  toggle.addEventListener('change', () => update(task, { done: toggle.checked }, controls));
  rename.addEventListener('click', () => startRename(li, task, controls));
  remove.addEventListener('click', async () => {
    let gone = false;
    const done = await run(controls, () => client.records.delete(config.appId, config.tasksCollectionId, task.id)
      .catch((error) => { if (!isNotFound(error)) throw error; gone = true; return true; }));
    if (done) {
      tasks = tasks.filter((t) => t.id !== task.id);
      render();
      if (gone) showNotice('That task was already gone from Mozia.');
    }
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
  input.value = task.title;
  input.maxLength = 200;
  input.setAttribute('aria-label', `New title for ${task.title}`);
  const save = button('Save', `Save title for ${task.title}`, '');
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
  if (result) {
    const saved = afterWrite(result.data, { ...task, ...changes });
    tasks = tasks.map((t) => (t.id === task.id ? saved : t));
  }
  render(); // also restores the previous state after a failed update
}

// Newest first is Core's default order; its first page already carries a cursor.
async function loadTasks() {
  ui.list.setAttribute('aria-busy', 'true');
  ui.status.textContent = 'Loading tasks…';
  const result = await run([], () => client.records.query(config.appId, config.tasksCollectionId, { limit: PAGE_SIZE }));
  ui.list.setAttribute('aria-busy', 'false');
  if (result) {
    tasks = result.data.map(toTask);
    nextCursor = result.meta?.next_cursor ?? null;
    render();
  } else if (client) {
    ui.status.textContent = 'Could not load tasks.';
  }
}

ui.loadMore.addEventListener('click', async () => {
  const cursor = nextCursor;
  if (!cursor) return;
  ui.list.setAttribute('aria-busy', 'true');
  const result = await run([ui.loadMore], () => client.records.query(config.appId, config.tasksCollectionId, {
    limit: PAGE_SIZE, cursor,
  }));
  ui.list.setAttribute('aria-busy', 'false');
  if (!result) return;
  const known = new Set(tasks.map((t) => t.id));
  tasks = [...tasks, ...result.data.map(toTask).filter((t) => !known.has(t.id))];
  nextCursor = result.meta?.next_cursor ?? null;
  render();
});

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
  if (result) {
    const made = afterWrite(result.data, { id: result.data.id, title, done: false });
    // Realtime may have delivered this task already, before Core's answer to the write.
    tasks = [made, ...tasks.filter((t) => t.id !== made.id)];
    input.value = '';
    render();
  }
});

// ---- search & filter ------------------------------------------------------------------
// Search goes to Core's `GET /search` (a Beta substring match over readable records); the
// filter is applied in the browser, over either the hits or the loaded task list.

async function runSearch(q) {
  const term = q.trim();
  if (!term) { clearSearch(); return; }
  const result = await run([ui.searchInput], () => client.records.search(config.appId, {
    q: term, collectionId: config.tasksCollectionId, limit: PAGE_SIZE,
  }));
  if (!result) return;
  searchResults = result.data.map(toTask);
  render();
}

function clearSearch() {
  if (searchResults === null && ui.searchInput.value === '') return;
  searchResults = null;
  ui.searchInput.value = '';
  render();
}

function setFilter(next) {
  filter = next;
  for (const [name, el] of [['all', ui.filterAll], ['active', ui.filterActive], ['done', ui.filterDone]]) {
    el.setAttribute('aria-pressed', String(name === next));
  }
  render();
}

ui.searchForm.addEventListener('submit', (event) => {
  event.preventDefault();
  runSearch(ui.searchInput.value);
});
ui.searchClear.addEventListener('click', clearSearch);
ui.filterAll.addEventListener('click', () => setFilter('all'));
ui.filterActive.addEventListener('click', () => setFilter('active'));
ui.filterDone.addEventListener('click', () => setFilter('done'));

// ---- realtime (Beta) ------------------------------------------------------------------
// Optional: on when provisioning wrote Core's Reverb settings. Delivery is best effort with no
// replay, so after every reconnect (`onReady` again) the list is read from Core again.

function setLive(text) {
  ui.live.textContent = text;
  ui.live.hidden = !text;
}

async function startLive() {
  if (!realtimeEnabled || !client) return;
  const owner = client;
  let readyBefore = false;
  setLive('Live updates (Beta): connecting…');
  try {
    const stop = await owner.livequery.subscribe(config.appId, config.tasksCollectionName, {}, {
      onEnter: (record) => applyLive(toTask(record), true),
      onUpdate: (record) => applyLive(toTask(record), false),
      onLeave: (record) => removeLive(record.id),
      onReady: () => {
        setLive('Live updates (Beta): on');
        if (readyBefore) loadTasks(); // events missed while reconnecting are not replayed
        readyBefore = true;
      },
      onError: (error) => {
        if (client === owner && isUnauthenticated(error)) {
          signedOut('Your session has ended. Please log in again.');
          return;
        }
        setLive(`Live updates (Beta) stopped: ${describeError(error)}. Use reload to see changes.`);
      },
    });
    if (client !== owner) { await stop().catch(() => {}); return; } // signed out meanwhile
    stopLive = stop;
  } catch (error) {
    setLive(`Live updates (Beta) unavailable: ${describeError(error)}`);
  }
}

function stopLiveUpdates() {
  const stop = stopLive;
  stopLive = null;
  setLive('');
  if (stop) stop().catch(() => { /* the subscription ends with the session anyway */ });
}

// The same task can arrive from the app's own write and from realtime: keyed by id, never twice.
// While a rename is being typed, the list is updated without re-rendering, so the form stays.
function applyLive(task, created) {
  if (tasks.some((t) => t.id === task.id)) tasks = tasks.map((t) => (t.id === task.id ? task : t));
  else if (created) tasks = [task, ...tasks];
  else return; // an update to a task on a page that isn't loaded
  if (!ui.list.querySelector('form')) render();
}

function removeLive(id) {
  if (!tasks.some((t) => t.id === id)) return;
  tasks = tasks.filter((t) => t.id !== id);
  if (!ui.list.querySelector('form')) render();
}

// ---- start ----------------------------------------------------------------------------

async function start() {
  setMode('login');
  const token = session.read();
  if (!token) { signedOut(); return; }
  const me = await run([], () => withSession(token).auth.me(config.appId));
  if (me) await signedIn(token, me.data.user); else signedOut();
}

start();
