import { Mozia } from '@mozia/react-native';

import type { MoziaEnvironment } from './config';
import { describeError, isNotFound, isUnauthenticated, validTitle } from './errors';
import { afterWrite, toTask, type Task } from './records';
import type { TokenStore } from './session';

export type Phase = 'restoring' | 'restoreFailed' | 'signedOut' | 'signedIn';

/** The All/Active/Done view filter, applied in the app over the tasks or the search hits. */
export type Filter = 'all' | 'active' | 'done';

export interface TasksState {
  phase: Phase;
  email: string | null;
  tasks: Task[];
  /** Core's cursor for the next page, or null on the last one. */
  nextCursor: string | null;
  filter: Filter;
  /** null while showing the task list; an array while showing search hits. */
  searchResults: Task[] | null;
  loadingTasks: boolean;
  busy: boolean;
  online: boolean;
  error: string | null;
  notice: string | null;
  /** Realtime (Beta) status line, or null when realtime is off or idle. */
  live: string | null;
}

/** The rows a screen shows: the search hits or the task list, narrowed by the filter. */
export function displayedTasks(state: TasksState): Task[] {
  const base = state.searchResults !== null ? state.searchResults : state.tasks;
  if (state.filter === 'active') return base.filter((t) => !t.done);
  if (state.filter === 'done') return base.filter((t) => t.done);
  return base;
}

type Client = ReturnType<Mozia['withSession']>;

const PAGE_SIZE = 50;

const initialState: TasksState = {
  phase: 'restoring',
  email: null,
  tasks: [],
  nextCursor: null,
  filter: 'all',
  searchResults: null,
  loadingTasks: false,
  busy: false,
  online: true,
  error: null,
  notice: null,
  live: null,
};

/**
 * All Mozia calls go through the published @mozia/react-native SDK. The signed-in client lives
 * only here and in the TokenStore. Screens read it with useSyncExternalStore (see App.tsx).
 */
export class TasksStore {
  private state: TasksState = initialState;
  private readonly listeners = new Set<() => void>();
  private readonly anonymous: Mozia;
  private client: Client | null = null;
  /** Ends the realtime subscription, when there is one. */
  private stopLive: (() => void | Promise<void>) | null = null;

  constructor(
    private readonly env: MoziaEnvironment,
    private readonly tokens: TokenStore,
  ) {
    // The public Reverb settings (when provisioned) go on the base client; they are used only
    // by livequery, and the signed-in client made with withSession inherits them.
    this.anonymous = new Mozia({
      serverURL: env.serverURL,
      appKey: env.appKey,
      timeoutMs: 15000,
      ...(env.reverb ?? {}),
    });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = (): TasksState => this.state;

  private set(patch: Partial<TasksState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((listener) => listener());
  }

  // ---- session ---------------------------------------------------------------------------

  /** Checks a stored session with `auth.me`. A revoked or expired one returns to sign-in; an
   *  unreachable server keeps the token so the user can retry. */
  restore = async (): Promise<void> => {
    const token = await this.tokens.read();
    if (!token) {
      this.set({ phase: 'signedOut' });
      return;
    }
    this.set({ phase: 'restoring', error: null });
    const session = this.anonymous.withSession(token);
    try {
      const me = await session.auth.me(this.env.appId);
      await this.signedIn(session, me.data.user.email ?? null);
    } catch (error) {
      if (isUnauthenticated(error)) {
        await this.signedOut('Your session has ended. Please log in again.');
        this.set({ error: describeError(error) });
      } else {
        this.set({ phase: 'restoreFailed', error: describeError(error) });
      }
    }
  };

  login = (email: string, password: string): Promise<boolean> =>
    this.operation(async () => {
      const auth = await this.anonymous.auth.login(this.env.appId, { email: email.trim(), password });
      await this.sessionCreated(auth.data.session_token, auth.data.user.email ?? null);
    });

  signUp = (name: string, email: string, password: string, confirmation: string): Promise<boolean> =>
    this.operation(async () => {
      const auth = await this.anonymous.auth.signup(this.env.appId, {
        name: name.trim() || email.trim(),
        email: email.trim(),
        password,
        passwordConfirmation: confirmation,
      });
      await this.sessionCreated(auth.data.session_token, auth.data.user.email ?? null);
    });

  /** Revokes the session on the server, then always forgets it locally. */
  logout = async (): Promise<void> => {
    const current = this.client;
    if (!current || this.state.busy) return;
    this.set({ busy: true, error: null });
    let revoked = false;
    try {
      await current.auth.logout(this.env.appId);
      revoked = true;
    } catch {
      revoked = false;
    }
    await this.signedOut(revoked
      ? 'You are logged out.'
      : 'Logged out on this device; the server could not revoke the session.');
    this.set({ busy: false });
  };

  /** Forgets a stored session that could not be checked, to sign in with another account. */
  forgetSession = async (): Promise<void> => {
    await this.signedOut(null);
  };

  /** Network reachability from NetInfo. Coming back online re-reads what may have changed. */
  setOnline = (online: boolean): void => {
    const wasOffline = !this.state.online;
    this.set({ online });
    if (!online || !wasOffline) return;
    if (this.state.phase === 'restoreFailed') void this.restore();
    else if (this.state.phase === 'signedIn' && !this.state.busy) void this.refresh();
  };

  private async sessionCreated(token: string, email: string | null): Promise<void> {
    const stored = await this.tokens.save(token);
    await this.signedIn(this.anonymous.withSession(token), email);
    if (!stored) {
      this.set({ notice: 'This device could not store the session, so you will need to log in again next time.' });
    }
  }

  private async signedIn(session: Client, email: string | null): Promise<void> {
    this.client = session;
    this.set({
      phase: 'signedIn', email, tasks: [], nextCursor: null,
      filter: 'all', searchResults: null, error: null, notice: null, live: null,
    });
    try {
      await this.loadFirstPage();
    } catch (error) {
      await this.report(error);
    }
    this.startLive();
  }

  private async signedOut(notice: string | null): Promise<void> {
    this.stopLiveUpdates(); // while the session can still unsubscribe
    await this.tokens.clear();
    this.client = null;
    this.set({
      phase: 'signedOut', email: null, tasks: [], nextCursor: null,
      filter: 'all', searchResults: null, loadingTasks: false, error: null, notice, live: null,
    });
  }

  // ---- tasks -----------------------------------------------------------------------------

  refresh = (): Promise<boolean> => this.operation(() => this.loadFirstPage());

  /** Appends the next page, following Core's cursor (newest first). */
  loadMore = (): Promise<boolean> =>
    this.operation(async () => {
      const cursor = this.state.nextCursor;
      if (!cursor) return;
      const page = await this.signedInClient().records.query(
        this.env.appId, this.env.tasksCollectionId, { limit: PAGE_SIZE, cursor },
      );
      const known = new Set(this.state.tasks.map((t) => t.id));
      this.set({
        tasks: [...this.state.tasks, ...page.data.map(toTask).filter((t) => !known.has(t.id))],
        nextCursor: page.meta?.next_cursor ?? null,
      });
    });

  /** Resolves true when the task was stored. */
  add = async (rawTitle: string): Promise<boolean> => {
    const title = validTitle(rawTitle);
    if (!title) return this.invalid('A task needs a title.');
    return this.operation(async () => {
      const made = await this.signedInClient().records.create(
        this.env.appId, this.env.tasksCollectionId, { title, done: false },
      );
      const task = afterWrite(made.data, { id: made.data.id, title, done: false });
      this.set({ tasks: [task, ...this.state.tasks.filter((t) => t.id !== task.id)] });
    });
  };

  setDone = (task: Task, done: boolean): Promise<boolean> => this.update(task, { done }, { ...task, done });

  rename = async (task: Task, rawTitle: string): Promise<boolean> => {
    const title = validTitle(rawTitle);
    if (!title) return this.invalid('A task needs a title.');
    return this.update(task, { title }, { ...task, title });
  };

  /** A task that is already gone (404) is removed too, with a notice. */
  delete = (task: Task): Promise<boolean> =>
    this.operation(async () => {
      let gone = false;
      try {
        await this.signedInClient().records.delete(this.env.appId, this.env.tasksCollectionId, task.id);
      } catch (error) {
        if (!isNotFound(error)) throw error;
        gone = true;
      }
      this.set({
        tasks: this.state.tasks.filter((t) => t.id !== task.id),
        notice: gone ? 'That task was already gone from Mozia.' : this.state.notice,
      });
    });

  dismissError = (): void => this.set({ error: null });

  // ---- search & filter -------------------------------------------------------------------

  /** Searches the caller's readable records with Core's `GET /search` (a Beta substring
   *  match). An empty query clears the search and returns to the task list. */
  search = (rawQuery: string): Promise<boolean> => {
    const q = rawQuery.trim();
    if (!q) {
      this.clearSearch();
      return Promise.resolve(true);
    }
    return this.operation(async () => {
      const page = await this.signedInClient().records.search(
        this.env.appId, { q, collectionId: this.env.tasksCollectionId, limit: PAGE_SIZE },
      );
      this.set({ searchResults: page.data.map(toTask) });
    });
  };

  clearSearch = (): void => {
    if (this.state.searchResults === null) return;
    this.set({ searchResults: null });
  };

  setFilter = (filter: Filter): void => {
    if (this.state.filter === filter) return;
    this.set({ filter });
  };

  private update(task: Task, changes: Partial<Task>, sent: Task): Promise<boolean> {
    return this.operation(async () => {
      const saved = await this.signedInClient().records.patch(
        this.env.appId, this.env.tasksCollectionId, task.id, changes,
      );
      const next = afterWrite(saved.data, sent);
      this.set({ tasks: this.state.tasks.map((t) => (t.id === next.id ? next : t)) });
    });
  }

  private async loadFirstPage(): Promise<void> {
    this.set({ loadingTasks: true });
    try {
      // Newest first is Core's default order; the first page already carries a cursor.
      const page = await this.signedInClient().records.query(
        this.env.appId, this.env.tasksCollectionId, { limit: PAGE_SIZE },
      );
      this.set({ tasks: page.data.map(toTask), nextCursor: page.meta?.next_cursor ?? null });
    } finally {
      this.set({ loadingTasks: false });
    }
  }

  // ---- realtime (Beta) -------------------------------------------------------------------
  // Optional: on only when provisioning wrote Core's public Reverb settings. Delivery is best
  // effort with no replay, so after every reconnect (onReady again) the list is read from Core
  // again. pusher-js reconnects on its own after a dropped socket and when the device comes
  // back online, so there is no manual resubscribe here.

  private startLive(): void {
    if (!this.env.reverb || !this.client) return;
    const owner = this.client;
    let readyBefore = false;
    this.set({ live: 'Live updates (Beta): connecting…' });
    owner.livequery
      .subscribe(this.env.appId, this.env.tasksCollectionName, {}, {
        onEnter: (record) => this.applyLive(toTask(record), true),
        onUpdate: (record) => this.applyLive(toTask(record), false),
        onLeave: (record) => this.removeLive(record.id),
        onReady: () => {
          this.set({ live: 'Live updates (Beta): on' });
          if (readyBefore) void this.reloadForLive(); // missed events are not replayed
          readyBefore = true;
        },
        onError: (error) => {
          if (this.client === owner && isUnauthenticated(error)) {
            void this.signedOut('Your session has ended. Please log in again.');
            return;
          }
          this.set({ live: `Live updates (Beta) stopped: ${describeError(error)}. Refresh to see changes.` });
        },
      })
      .then((stop) => {
        if (this.client !== owner) { void Promise.resolve(stop()).catch(() => {}); return; } // signed out meanwhile
        this.stopLive = stop;
      })
      .catch((error) => {
        this.set({ live: `Live updates (Beta) unavailable: ${describeError(error)}` });
      });
  }

  private stopLiveUpdates(): void {
    const stop = this.stopLive;
    this.stopLive = null;
    this.set({ live: null });
    if (stop) void Promise.resolve(stop()).catch(() => { /* the subscription ends with the session anyway */ });
  }

  // The same task can arrive from the app's own write and from realtime: keyed by id, never twice.
  private applyLive(task: Task, created: boolean): void {
    if (this.state.tasks.some((t) => t.id === task.id)) {
      this.set({ tasks: this.state.tasks.map((t) => (t.id === task.id ? task : t)) });
    } else if (created) {
      this.set({ tasks: [task, ...this.state.tasks] });
    }
  }

  private removeLive(id: number): void {
    if (!this.state.tasks.some((t) => t.id === id)) return;
    this.set({ tasks: this.state.tasks.filter((t) => t.id !== id) });
  }

  private async reloadForLive(): Promise<void> {
    try {
      await this.loadFirstPage();
    } catch (error) {
      await this.report(error);
    }
  }

  // ---- plumbing --------------------------------------------------------------------------

  /** Runs one request while the UI is busy. Errors become a message and a 401 ends the
   *  session. Resolves true when `block` finished without an error. */
  private async operation(block: () => Promise<void>): Promise<boolean> {
    if (this.state.busy) return false;
    this.set({ busy: true, error: null, notice: null });
    try {
      await block();
      return true;
    } catch (error) {
      await this.report(error);
      return false;
    } finally {
      this.set({ busy: false });
    }
  }

  private async report(error: unknown): Promise<void> {
    if (this.client && isUnauthenticated(error)) {
      await this.signedOut('Your session has ended. Please log in again.');
    }
    this.set({ error: describeError(error) });
  }

  private invalid(message: string): boolean {
    this.set({ error: message, notice: null });
    return false;
  }

  private signedInClient(): Client {
    if (!this.client) throw new Error('not signed in');
    return this.client;
  }
}
