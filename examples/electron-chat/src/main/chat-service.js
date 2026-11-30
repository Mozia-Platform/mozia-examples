// Everything the app does with Mozia, in the MAIN process: the official @mozia/js client (public
// key + the app user's session) for reads and realtime, and the chat relay for every write.
// The renderer gets plain data only, through ipc.js: never the session token, a client or an
// SDK error object.
import { randomUUID } from 'node:crypto';

import { Mozia, MoziaError } from '@mozia/js';

import { RelayError } from './relay-client.js';
import { addPending, addRecords, confirmSend, createTimeline, failPending, removeRecord, view } from './timeline.js';

const PAGE = 50;

/** Any error as the renderer shows it: { code, status, message, retryAfter? }. */
export function describe(error) {
  if (error instanceof MoziaError) {
    const fields = error.errors ? Object.values(error.errors).flat().join(' ') : '';
    return { code: error.code ?? 'ERROR', status: error.status ?? 0, message: fields || error.message, retryAfter: error.retryAfter };
  }
  if (error instanceof RelayError || error?.name === 'InputError') {
    return { code: error.code, status: error.status ?? 0, message: error.message, retryAfter: error.retryAfter };
  }
  return { code: 'UNEXPECTED', status: 0, message: error?.message ?? String(error) };
}

const unauthenticated = (error) => (error instanceof MoziaError || error instanceof RelayError)
  && (error.status === 401 || error.code === 'UNAUTHENTICATED');

// TODO(@mozia/js 0.4.0): drop; 0.4.0 normalises a list-shaped `data` (Core 1.2.0 stops sending one).
const fields = (record) => (record.data !== null && typeof record.data === 'object' && !Array.isArray(record.data) ? record.data : {});

function toConversation(record) {
  const d = fields(record);
  return {
    id: record.id,
    title: typeof d.title === 'string' ? d.title : '',
    memberIds: Array.isArray(d.member_ids) ? d.member_ids.filter(Number.isInteger) : [],
    creatorId: Number.isInteger(d.creator_id) ? d.creator_id : null,
  };
}

export class ChatService {
  constructor({ config, sessions, relay, emit = () => {}, MoziaImpl = Mozia }) {
    this.config = config;
    this.sessions = sessions;
    this.relay = relay;
    this.emit = emit;
    this.anonymous = new MoziaImpl({ serverURL: config.serverURL, appKey: config.appKey, timeoutMs: 15000, ...(config.realtime ?? {}) });
    this.reset();
  }

  reset() {
    this.token = null;
    this.client = null;
    this.user = null;
    this.conversations = new Map();
    this.timelines = new Map(); // conversation id -> { timeline, nextCursor }
    this.openId = null;
    this.stopMessages = null;
    this.stopConversations = null;
  }

  // ---- session ---------------------------------------------------------------------------

  /** Restores a stored session. Unreachable server: the token is kept for a retry. */
  async restore() {
    const token = await this.sessions.read();
    if (!token) return { signedIn: false };
    try {
      const me = await this.anonymous.withSession(token).auth.me(this.config.appId);
      return { signedIn: true, account: await this.#signedIn(token, me.data.user, false) };
    } catch (error) {
      if (unauthenticated(error)) {
        await this.sessions.clear();
        return { signedIn: false, notice: 'Your session has ended. Please log in again.' };
      }
      return { signedIn: false, restoreFailed: true, error: describe(error) };
    }
  }

  async signUp({ name, email, password, passwordConfirmation }) {
    const res = await this.anonymous.auth.signup(this.config.appId, { name: name || email, email, password, passwordConfirmation });
    return this.#signedIn(res.data.session_token, res.data.user, true);
  }

  async logIn({ email, password }) {
    const res = await this.anonymous.auth.login(this.config.appId, { email, password });
    return this.#signedIn(res.data.session_token, res.data.user, true);
  }

  /** Revokes the session on the server (ending its live subscriptions), then forgets it. */
  async logOut() {
    const client = this.client;
    await this.#stopLive();
    let revoked = false;
    try {
      if (client) { await client.auth.logout(this.config.appId); revoked = true; }
    } catch { revoked = false; }
    await this.sessions.clear();
    this.reset();
    return { revoked };
  }

  /** Forgets a stored session that could not be checked. */
  async forget() {
    await this.sessions.clear();
    this.reset();
  }

  async #signedIn(token, user, store) {
    this.token = token;
    this.client = this.anonymous.withSession(token);
    this.user = { id: user.id, name: user.name ?? null, email: user.email ?? null };
    const persistent = store ? await this.sessions.save(token).catch(() => false) : true;
    // Register with the chat relay, listed in its directory (see backend/chat-relay).
    await this.relay.register(token, true);
    await this.listConversations();
    await this.#watchConversations();
    return { ...this.user, persistent };
  }

  async #ended(error) {
    if (!unauthenticated(error) || !this.token) return;
    await this.#stopLive();
    await this.sessions.clear();
    this.reset();
    this.emit({ type: 'session-ended', message: 'Your session has ended. Please log in again.' });
  }

  async #guard(fn) {
    try {
      return await fn();
    } catch (error) {
      await this.#ended(error);
      throw error;
    }
  }

  #requireClient() {
    if (!this.client) throw Object.assign(new Error('Not signed in.'), { name: 'InputError', code: 'UNAUTHENTICATED', status: 401 });
    return this.client;
  }

  // ---- conversations ---------------------------------------------------------------------

  /** The conversations Core lets this user read (its members), newest first. */
  listConversations() {
    return this.#guard(async () => {
      const page = await this.#requireClient().records.query(this.config.appId, this.config.conversationsCollectionId, { limit: PAGE });
      this.conversations = new Map(page.data.map((r) => [r.id, toConversation(r)]));
      return this.#publishConversations();
    });
  }

  #publishConversations() {
    const list = [...this.conversations.values()].sort((a, b) => b.id - a.id);
    this.emit({ type: 'conversations', conversations: list });
    return list;
  }

  directory() {
    return this.#guard(() => this.relay.directory(this.token));
  }

  createConversation({ title, memberIds }) {
    return this.#guard(async () => {
      this.#requireClient();
      const created = await this.relay.createConversation(this.token, title, memberIds);
      await this.listConversations();
      return created;
    });
  }

  changeMembers({ conversationId, add, remove }) {
    return this.#guard(async () => {
      this.#requireClient();
      const result = await this.relay.changeMembers(this.token, conversationId, add, remove);
      await this.listConversations();
      return result;
    });
  }

  // ---- messages --------------------------------------------------------------------------

  /** Opens one conversation: its latest messages, then live updates for it. */
  openConversation(conversationId) {
    return this.#guard(async () => {
      this.#requireClient();
      if (this.stopMessages) await this.#stop('stopMessages');
      this.openId = conversationId;
      const entry = { timeline: createTimeline(), nextCursor: null };
      this.timelines.set(conversationId, entry);
      await this.#loadLatest(conversationId);
      await this.#watchMessages(conversationId);
      return this.#publishMessages(conversationId);
    });
  }

  loadOlder(conversationId) {
    return this.#guard(async () => {
      const entry = this.timelines.get(conversationId);
      if (!entry?.nextCursor) return this.#publishMessages(conversationId);
      const page = await this.#requireClient().records.query(this.config.appId, this.config.messagesCollectionId, {
        where: { conversation_id: conversationId }, limit: PAGE, cursor: entry.nextCursor,
      });
      addRecords(entry.timeline, page.data);
      entry.nextCursor = page.meta?.next_cursor ?? null;
      return this.#publishMessages(conversationId);
    });
  }

  async #loadLatest(conversationId) {
    const entry = this.timelines.get(conversationId);
    // Newest first is Core's default order; the timeline sorts for display.
    const page = await this.#requireClient().records.query(this.config.appId, this.config.messagesCollectionId, {
      where: { conversation_id: conversationId }, limit: PAGE,
    });
    addRecords(entry.timeline, page.data);
    if (entry.nextCursor === null) entry.nextCursor = page.meta?.next_cursor ?? null;
  }

  /** Sends through the relay. The message shows at once and is reconciled by client_msg_id. */
  send({ conversationId, body }) {
    return this.#sendWith(conversationId, body, randomUUID());
  }

  /** Retries a failed send with the SAME client_msg_id: the relay stores it at most once. */
  retry({ conversationId, clientMsgId }) {
    const p = this.timelines.get(conversationId)?.timeline.pending.get(clientMsgId);
    if (!p) return this.#publishMessages(conversationId);
    return this.#sendWith(conversationId, p.body, clientMsgId);
  }

  async #sendWith(conversationId, body, clientMsgId) {
    this.#requireClient();
    const entry = this.timelines.get(conversationId);
    if (!entry) throw Object.assign(new Error('Open the conversation first.'), { name: 'InputError', code: 'INVALID_INPUT', status: 0 });
    addPending(entry.timeline, { clientMsgId, body, senderId: this.user.id, senderName: this.user.name });
    this.#publishMessages(conversationId);
    try {
      const sent = await this.relay.send(this.token, conversationId, body, clientMsgId);
      confirmSend(entry.timeline, sent);
    } catch (error) {
      failPending(entry.timeline, clientMsgId, describe(error));
      this.#publishMessages(conversationId);
      await this.#ended(error);
      throw error;
    }
    return this.#publishMessages(conversationId);
  }

  #publishMessages(conversationId) {
    const entry = this.timelines.get(conversationId);
    const messages = entry ? view(entry.timeline) : [];
    const payload = { conversationId, messages, hasOlder: Boolean(entry?.nextCursor) };
    if (conversationId === this.openId) this.emit({ type: 'messages', ...payload });
    return payload;
  }

  // ---- realtime (Beta) -------------------------------------------------------------------

  async #watchConversations() {
    if (!this.config.realtime) {
      this.emit({ type: 'connection', state: 'unavailable', detail: 'Realtime is not configured; use Refresh.' });
      return;
    }
    try {
      this.stopConversations = await this.client.livequery.subscribe(this.config.appId, 'conversations', {}, {
        onEnter: (r) => { this.conversations.set(r.id, toConversation(r)); this.#publishConversations(); },
        onUpdate: (r) => { this.conversations.set(r.id, toConversation(r)); this.#publishConversations(); },
        // Removed from a conversation (record.removed) or a deleted one.
        onLeave: (r) => {
          this.conversations.delete(r.id);
          this.#publishConversations();
          if (this.openId === r.id) {
            this.#stop('stopMessages');
            this.openId = null;
            this.emit({ type: 'conversation-closed', conversationId: r.id, message: 'You are no longer a member of this conversation.' });
          }
        },
        onReady: () => { this.emit({ type: 'connection', state: 'live' }); this.listConversations().catch(() => {}); },
        onError: (error) => this.#liveError(error),
      });
    } catch (error) {
      this.#liveError(error);
    }
  }

  async #watchMessages(conversationId) {
    if (!this.config.realtime) return;
    let readyBefore = false;
    try {
      this.stopMessages = await this.client.livequery.subscribe(this.config.appId, 'messages', { where: { conversation_id: conversationId } }, {
        onEnter: (r) => { addRecords(this.#timeline(conversationId), [r]); this.#publishMessages(conversationId); },
        onUpdate: (r) => { addRecords(this.#timeline(conversationId), [r]); this.#publishMessages(conversationId); },
        onLeave: (r) => { removeRecord(this.#timeline(conversationId), r.id); this.#publishMessages(conversationId); },
        onReady: () => {
          // No replay after a reconnect: read the latest page again and merge it.
          if (readyBefore) this.#loadLatest(conversationId).then(() => this.#publishMessages(conversationId)).catch(() => {});
          readyBefore = true;
        },
        onError: (error) => this.#liveError(error),
      });
    } catch (error) {
      this.#liveError(error);
    }
  }

  #timeline(conversationId) {
    return this.timelines.get(conversationId)?.timeline ?? createTimeline();
  }

  #liveError(error) {
    if (unauthenticated(error)) { this.#ended(error); return; }
    this.emit({ type: 'connection', state: 'offline', detail: describe(error).message });
  }

  async #stop(name) {
    const stop = this[name];
    this[name] = null;
    if (stop) await stop().catch(() => {});
  }

  async #stopLive() {
    await this.#stop('stopMessages');
    await this.#stop('stopConversations');
  }
}
