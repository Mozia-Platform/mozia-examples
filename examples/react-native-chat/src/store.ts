import { Mozia } from '@mozia/react-native';

import type { ChatConfig } from './config';
import { describeError, isUnauthenticated } from './errors';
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
type RecordLike = { id: number; data?: unknown; created_at?: string; created_by?: number | null };

const PAGE = 50;
const DIRECTORY_PAGE = 200;
const initial: ChatState = {
  phase: 'restoring', account: null, conversations: [], openId: null, messages: [], hasOlder: false,
  live: null, online: true, busy: false, error: null, notice: null,
};

// No crypto.randomUUID on Hermes; unique enough per sender, and within Core's client_msg_id rules.
const clientMsgId = () => `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 12)}`;

const fields = (r: RecordLike): Record<string, unknown> =>
  (r.data !== null && typeof r.data === 'object' && !Array.isArray(r.data) ? (r.data as Record<string, unknown>) : {});

function toConversation(r: RecordLike): Conversation {
  const d = fields(r);
  return {
    id: r.id,
    title: typeof d.title === 'string' ? d.title : '',
    memberIds: Array.isArray(d.member_ids) ? d.member_ids.filter((x): x is number => Number.isInteger(x)) : [],
    // On Core 1.7.0 the creator is the conversation's write-ACL holder, exposed as created_by.
    creatorId: typeof r.created_by === 'number' ? r.created_by : (typeof d.creator_id === 'number' ? d.creator_id : null),
  };
}

/**
 * Everything the app does with Mozia, through the official @mozia/react-native client (public key
 * + the user's session). On Core >= 1.7.0 there is NO trusted relay: the client creates
 * conversations and messages directly, and Core's parent-derived access_policy (ADR 0001) enforces
 * membership, assigns the author (sender_id) and derives each message's read ACL from its
 * conversation. Screens read this store with useSyncExternalStore.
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
    await this.publishDirectory();
    await this.loadConversations();
    await this.watchConversations();
  }

  /**
   * Publishes (or refreshes) this user's own public-read directory record so others can find them.
   * Best effort: a failure must not block sign-in. Opting out would delete the record.
   */
  private async publishDirectory(): Promise<void> {
    if (!this.config.directoryCollectionId || !this.client || !this.state.account) return;
    const me = this.state.account;
    try {
      const existing = await this.client.records.query(this.config.appId, this.config.directoryCollectionId, { where: { app_user_id: me.id }, limit: 1 });
      const rec = existing.data[0];
      if (rec) {
        await this.client.records.patch(this.config.appId, this.config.directoryCollectionId, rec.id, { name: me.name ?? null });
      } else {
        await this.client.records.create(this.config.appId, this.config.directoryCollectionId,
          { app_user_id: me.id, name: me.name ?? null },
          { acl: { read: { public: true }, write: { app_users: [me.id] } } });
      }
    } catch { /* directory is best-effort */ }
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
      const page = await this.requireClient().records.query(this.config.appId, this.config.directoryCollectionId, { limit: DIRECTORY_PAGE });
      const self = this.state.account?.id;
      const seen = new Set<number>();
      const out: { id: number; name: string | null }[] = [];
      for (const r of page.data) {
        const d = fields(r);
        const uid = typeof d.app_user_id === 'number' ? d.app_user_id : null;
        if (uid === null || uid === self || seen.has(uid)) continue;
        seen.add(uid);
        out.push({ id: uid, name: typeof d.name === 'string' ? d.name : null });
      }
      return out.sort((a, b) => a.id - b.id);
    } catch (error) {
      await this.report(error);
      return [];
    }
  };

  createConversation = (title: string, memberIds: number[]) => this.op(async () => {
    const account = this.state.account;
    if (!account) return;
    const members = [...new Set([account.id, ...memberIds.filter((id) => id !== account.id)])];
    const res = await this.requireClient().records.create(this.config.appId, this.config.conversationsCollectionId,
      { title: title.trim(), member_ids: members },
      { acl: { read: { app_users: members }, write: { app_users: [account.id] } } });
    await this.loadConversations();
    await this.openConversationNow(res.data.id);
  });

  changeMembers = (add: number[], remove: number[]) => this.op(async () => {
    const id = this.state.openId;
    if (!id) return;
    const current = this.conversationsById.get(id);
    const creator = current?.creatorId ?? this.state.account?.id;
    if (creator === undefined || creator === null) return;
    const removeSet = new Set(remove);
    const members = [...new Set([creator, ...(current?.memberIds ?? []).filter((m) => !removeSet.has(m)), ...add])];
    // One PATCH to the conversation's read ACL. On Core 1.7.0 every message's read follows the
    // parent's CURRENT ACL, so no message is touched and revocation takes effect at once.
    await this.requireClient().records.patch(this.config.appId, this.config.conversationsCollectionId, id,
      { member_ids: members },
      { acl: { read: { app_users: members }, write: { app_users: [creator] } } });
    await this.loadConversations();
    this.set({ notice: 'Done: access updated. Removed members immediately lose access to the whole history.' });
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
      // Secure contract: send ONLY { conversation_id, body, client_msg_id }. Core assigns the
      // author (sender_id) and derives the read ACL from the conversation.
      const res = await this.requireClient().records.create(this.config.appId, this.config.messagesCollectionId,
        { conversation_id: id, body: text, client_msg_id: cmid });
      confirmSend(this.timeline, res.data);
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
}
