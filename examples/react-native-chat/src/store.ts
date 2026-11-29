import { Mozia } from '@mozia/react-native';

import type { ChatConfig } from './config';
import { describeError, isUnauthenticated } from './errors';
import type { RelayClient } from './relay';
import type { TokenStore } from './session';
import { addPending, addRecords, confirmSend, createTimeline, failPending, removeRecord, view, type Message, type Timeline } from './timeline';

export type Phase = 'restoring' | 'restoreFailed' | 'signedOut' | 'signedIn';

export interface Conversation {
  id: number;
  title: string;
  memberIds: number[];
  creatorId: number | null;
}

export interface ChatState {
  phase: Phase;
  account: { id: number; name: string | null; email: string | null } | null;
  conversations: Conversation[];
  openId: number | null;
  messages: Message[];
  hasOlder: boolean;
  live: string | null;
  online: boolean;
  busy: boolean;
  error: string | null;
  notice: string | null;
}

type Client = ReturnType<Mozia['withSession']>;
type Stop = () => Promise<void>;
type RecordLike = { id: number; data?: unknown; created_at?: string };

const PAGE = 50;
const initial: ChatState = {
  phase: 'restoring', account: null, conversations: [], openId: null, messages: [], hasOlder: false,
  live: null, online: true, busy: false, error: null, notice: null,
};

// No crypto.randomUUID on Hermes; unique enough per sender, and within the relay's id rules.
const clientMsgId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

// TODO(@mozia/react-native 0.3.0 with @mozia/js 0.4.0): drop; the SDK normalises list-shaped data.
const fields = (r: RecordLike): Record<string, unknown> =>
  (r.data !== null && typeof r.data === 'object' && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : {});

function toConversation(r: RecordLike): Conversation {
  const d = fields(r);
  return {
    id: r.id,
    title: typeof d.title === 'string' ? d.title : '',
    memberIds: Array.isArray(d.member_ids) ? d.member_ids.filter((x): x is number => Number.isInteger(x)) : [],
    creatorId: typeof d.creator_id === 'number' ? d.creator_id : null,
  };
}

/**
 * Everything the app does with Mozia: the official @mozia/react-native client (public key + the
 * user's session) for reads and realtime, and the chat relay for every write. Screens read it
 * with useSyncExternalStore. NOT YET SECURITY-QUALIFIED: senders are verified by the relay.
 */
export class ChatStore {
  private state: ChatState = initial;
  private readonly listeners = new Set<() => void>();
  private readonly anonymous: Mozia;
  private client: Client | null = null;
  private token: string | null = null;
  private timeline: Timeline = createTimeline();
  private nextCursor: string | null = null;
  private stopMessages: Stop | null = null;
  private stopConversations: Stop | null = null;
  private conversationsById = new Map<number, Conversation>();

  constructor(
    private readonly config: ChatConfig,
    private readonly tokens: TokenStore,
    private readonly relay: RelayClient,
  ) {
    this.anonymous = new Mozia({ serverURL: config.serverURL, appKey: config.appKey, timeoutMs: 15000, ...(config.realtime ?? {}) });
  }

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  };

  getSnapshot = (): ChatState => this.state;

  private set(patch: Partial<ChatState>): void {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach((l) => l());
  }

  // ---- session ---------------------------------------------------------------------------

  restore = async (): Promise<void> => {
    const token = await this.tokens.read();
    if (!token) { this.set({ phase: 'signedOut' }); return; }
    this.set({ phase: 'restoring', error: null });
    try {
      const me = await this.anonymous.withSession(token).auth.me(this.config.appId);
      await this.signedIn(token, me.data.user, false);
    } catch (error) {
      if (isUnauthenticated(error)) {
        await this.signedOut('Your session has ended. Please log in again.');
      } else {
        this.set({ phase: 'restoreFailed', error: describeError(error) });
      }
    }
  };

  logIn = (email: string, password: string) => this.op(async () => {
    const res = await this.anonymous.auth.login(this.config.appId, { email: email.trim(), password });
    await this.signedIn(res.data.session_token, res.data.user, true);
  });

  signUp = (name: string, email: string, password: string, confirmation: string) => this.op(async () => {
    const res = await this.anonymous.auth.signup(this.config.appId, {
      name: name.trim() || email.trim(), email: email.trim(), password, passwordConfirmation: confirmation,
    });
    await this.signedIn(res.data.session_token, res.data.user, true);
  });

  /** Revokes the session on the server (ending its live subscriptions), then forgets it. */
  logOut = async (): Promise<void> => {
    const client = this.client;
    this.set({ busy: true, error: null });
    await this.stopLive();
    let revoked = false;
    try {
      if (client) { await client.auth.logout(this.config.appId); revoked = true; }
    } catch { revoked = false; }
    await this.signedOut(revoked ? 'You are logged out.' : 'Logged out on this device; the server could not revoke the session.');
    this.set({ busy: false });
  };

  forget = async (): Promise<void> => { await this.signedOut(null); };

  /** Network reachability from NetInfo: coming back online re-reads what may have changed. */
  setOnline = (online: boolean): void => {
    const wasOffline = !this.state.online;
    this.set({ online });
    if (!online || !wasOffline) return;
    if (this.state.phase === 'restoreFailed') void this.restore();
    else if (this.state.phase === 'signedIn') {
      void this.refresh();
      if (this.state.openId) void this.reloadLatest(this.state.openId).catch(() => {});
    }
  };

  private async signedIn(token: string, user: { id: number; name?: string | null; email?: string | null }, store: boolean): Promise<void> {
    this.token = token;
    this.client = this.anonymous.withSession(token);
    const stored = store ? await this.tokens.save(token) : true;
    this.set({
      phase: 'signedIn', account: { id: user.id, name: user.name ?? null, email: user.email ?? null }, error: null,
      notice: stored ? null : 'This device could not store the session, so you will need to log in again next time.',
    });
    await this.relay.register(token);
    await this.loadConversations();
    await this.watchConversations();
  }

  private async signedOut(notice: string | null): Promise<void> {
    await this.stopLive();
    await this.tokens.clear();
    this.client = null;
    this.token = null;
    this.timeline = createTimeline();
    this.conversationsById = new Map();
    this.state = { ...initial, online: this.state.online, phase: 'signedOut', notice };
    this.listeners.forEach((l) => l());
  }

  // ---- conversations ---------------------------------------------------------------------

  refresh = () => this.op(() => this.loadConversations());

  directory = async (): Promise<{ id: number; name: string | null }[]> => {
    try {
      return await this.relay.directory(this.requireToken());
    } catch (error) {
      await this.report(error);
      return [];
    }
  };

  createConversation = (title: string, memberIds: number[]) => this.op(async () => {
    const created = await this.relay.createConversation(this.requireToken(), title.trim(), memberIds);
    await this.loadConversations();
    await this.openConversationNow(created.id);
  });

  changeMembers = (add: number[], remove: number[]) => this.op(async () => {
    const id = this.state.openId;
    if (!id) return;
    const result = await this.relay.changeMembers(this.requireToken(), id, add, remove);
    await this.loadConversations();
    this.set({
      notice: result.rewrite === 'complete'
        ? 'Done: access updated for every message.'
        : 'Access is being updated; earlier messages may stay readable to removed members for a short while.',
    });
  });

  private async loadConversations(): Promise<void> {
    const page = await this.requireClient().records.query(this.config.appId, this.config.conversationsCollectionId, { limit: PAGE });
    this.conversationsById = new Map(page.data.map((r): [number, Conversation] => [r.id, toConversation(r)]));
    this.publishConversations();
  }

  private publishConversations(): void {
    this.set({ conversations: [...this.conversationsById.values()].sort((a, b) => b.id - a.id) });
  }

  // ---- messages --------------------------------------------------------------------------

  open = (id: number) => this.op(() => this.openConversationNow(id));

  close = async (): Promise<void> => {
    await this.stop('stopMessages');
    this.set({ openId: null, messages: [], hasOlder: false });
  };

  private async openConversationNow(id: number): Promise<void> {
    await this.stop('stopMessages');
    this.timeline = createTimeline();
    this.nextCursor = null;
    this.set({ openId: id, messages: [], hasOlder: false });
    await this.reloadLatest(id);
    await this.watchMessages(id);
  }

  older = () => this.op(async () => {
    const id = this.state.openId;
    if (!id || !this.nextCursor) return;
    const page = await this.requireClient().records.query(this.config.appId, this.config.messagesCollectionId, {
      where: { conversation_id: id }, limit: PAGE, cursor: this.nextCursor,
    });
    addRecords(this.timeline, page.data);
    this.nextCursor = page.meta?.next_cursor ?? null;
    this.publishMessages();
  });

  private async reloadLatest(id: number): Promise<void> {
    const page = await this.requireClient().records.query(this.config.appId, this.config.messagesCollectionId, {
      where: { conversation_id: id }, limit: PAGE,
    });
    if (this.state.openId !== id) return;
    addRecords(this.timeline, page.data);
    if (this.nextCursor === null) this.nextCursor = page.meta?.next_cursor ?? null;
    this.publishMessages();
  }

  /** The message shows at once; a failed send stays, with retry() reusing its client_msg_id. */
  send = async (body: string): Promise<void> => {
    const text = body.trim();
    const id = this.state.openId;
    if (!text || !id || !this.state.account) return;
    if (text.length > 4000) { this.set({ error: 'A message can have at most 4000 characters.' }); return; }
    await this.sendWith(id, text, clientMsgId());
  };

  retry = async (message: Message): Promise<void> => {
    if (!this.state.openId || !message.clientMsgId) return;
    await this.sendWith(this.state.openId, message.body, message.clientMsgId);
  };

  private async sendWith(id: number, text: string, cmid: string): Promise<void> {
    const account = this.state.account;
    if (!account) return;
    addPending(this.timeline, { clientMsgId: cmid, body: text, senderId: account.id, senderName: account.name });
    this.publishMessages();
    try {
      const sent = await this.relay.send(this.requireToken(), id, text, cmid);
      confirmSend(this.timeline, sent);
    } catch (error) {
      failPending(this.timeline, cmid, describeError(error));
      await this.report(error, { quiet: true });
    }
    this.publishMessages();
  }

  private publishMessages(): void {
    this.set({ messages: view(this.timeline), hasOlder: Boolean(this.nextCursor) });
  }

  dismissError = (): void => this.set({ error: null });

  // ---- realtime (Beta) -------------------------------------------------------------------

  private async watchConversations(): Promise<void> {
    if (!this.config.realtime || !this.client) { this.set({ live: 'Realtime is not configured; use Refresh.' }); return; }
    try {
      this.stopConversations = await this.client.livequery.subscribe(this.config.appId, 'conversations', {}, {
        onEnter: (r) => { this.conversationsById.set(r.id, toConversation(r)); this.publishConversations(); },
        onUpdate: (r) => { this.conversationsById.set(r.id, toConversation(r)); this.publishConversations(); },
        onLeave: (r) => {
          this.conversationsById.delete(r.id);
          this.publishConversations();
          if (this.state.openId === r.id) {
            void this.close();
            this.set({ notice: 'You are no longer a member of that conversation.' });
          }
        },
        onReady: () => { this.set({ live: 'Live updates (Beta): on' }); void this.loadConversations().catch(() => {}); },
        onError: (error) => this.liveError(error),
      });
    } catch (error) {
      this.liveError(error);
    }
  }

  private async watchMessages(id: number): Promise<void> {
    if (!this.config.realtime || !this.client) return;
    let readyBefore = false;
    try {
      this.stopMessages = await this.client.livequery.subscribe(this.config.appId, 'messages', { where: { conversation_id: id } }, {
        onEnter: (r) => { addRecords(this.timeline, [r]); this.publishMessages(); },
        onUpdate: (r) => { addRecords(this.timeline, [r]); this.publishMessages(); },
        onLeave: (r) => { removeRecord(this.timeline, r.id); this.publishMessages(); },
        onReady: () => {
          // No replay after a reconnect: read the latest page again and merge it.
          if (readyBefore) void this.reloadLatest(id).catch(() => {});
          readyBefore = true;
        },
        onError: (error) => this.liveError(error),
      });
    } catch (error) {
      this.liveError(error);
    }
  }

  private liveError(error: unknown): void {
    if (isUnauthenticated(error)) { void this.report(error); return; }
    this.set({ live: `Live updates (Beta) stopped: ${describeError(error)}` });
  }

  private async stop(name: 'stopMessages' | 'stopConversations'): Promise<void> {
    const stop = this[name];
    this[name] = null;
    if (stop) await stop().catch(() => {});
  }

  private async stopLive(): Promise<void> {
    await this.stop('stopMessages');
    await this.stop('stopConversations');
  }

  // ---- plumbing --------------------------------------------------------------------------

  private async op(block: () => Promise<void>): Promise<boolean> {
    if (this.state.busy) return false;
    this.set({ busy: true, error: null });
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

  private async report(error: unknown, { quiet = false } = {}): Promise<void> {
    if (this.token && isUnauthenticated(error)) {
      await this.signedOut('Your session has ended. Please log in again.');
      return;
    }
    if (!quiet) this.set({ error: describeError(error) });
  }

  private requireClient(): Client {
    if (!this.client) throw new Error('not signed in');
    return this.client;
  }

  private requireToken(): string {
    if (!this.token) throw new Error('not signed in');
    return this.token;
  }
}
