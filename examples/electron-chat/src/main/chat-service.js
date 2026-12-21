// Everything the app does with Mozia, in the MAIN process, through the official @mozia/js client
// (public key + the app user's session). On Core >= 1.7.0 there is NO trusted relay: the client
// creates conversations and messages directly, and Core's parent-derived access_policy (ADR 0001)
// enforces membership, assigns the author (sender_id) and derives each message's read ACL from
// its conversation. Membership IS the conversation record's read ACL; changing it is one PATCH.
// The renderer gets plain data only, through ipc.js: never the session token, a client or an SDK
// error object.
import { randomUUID } from 'node:crypto';

import { Mozia, MoziaError } from '@mozia/js';

import { addPending, addRecords, confirmSend, createTimeline, failPending, removeRecord, view } from './timeline.js';

const PAGE = 50;
const DIRECTORY_PAGE = 200;

/** Any error as the renderer shows it: { code, status, message, retryAfter? }. */
export function describe(error) {
  if (error instanceof MoziaError) {
    const fields = error.errors ? Object.values(error.errors).flat().join(' ') : '';
    return { code: error.code ?? 'ERROR', status: error.status ?? 0, message: fields || error.message, retryAfter: error.retryAfter };
  }
  if (error?.name === 'InputError') {
    return { code: error.code, status: error.status ?? 0, message: error.message, retryAfter: error.retryAfter };
  }
  return { code: 'UNEXPECTED', status: 0, message: error?.message ?? String(error) };
}

const unauthenticated = (error) => error instanceof MoziaError && (error.status === 401 || error.code === 'UNAUTHENTICATED');

const fields = (record) => (record.data !== null && typeof record.data === 'object' && !Array.isArray(record.data) ? record.data : {});

function toConversation(record) {
  const d = fields(record);
  return {
    id: record.id,
    title: typeof d.title === 'string' ? d.title : '',
    memberIds: Array.isArray(d.member_ids) ? d.member_ids.filter(Number.isInteger) : [],
    // On Core 1.7.0 the creator is the conversation's write-ACL holder; Core exposes it as
    // `created_by`. (member_ids is display data only; membership is the read ACL.)
    creatorId: Number.isInteger(record.created_by) ? record.created_by : (Number.isInteger(d.creator_id) ? d.creator_id : null),
  };
}

export class ChatService {
  constructor({ config, sessions, emit = () => {}, MoziaImpl = Mozia }) {
    this.config = config;
    this.sessions = sessions;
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
    // Publish an opt-in, public-read directory record so others can find this user. Best effort.
    await this.#publishDirectory();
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

  // ---- directory (opt-in, public) --------------------------------------------------------

  /**
   * Publishes (or refreshes) this user's own public-read directory record so others can find
   * them. Opting out would delete it. Best effort: a failure must not block sign-in.
   */
  async #publishDirectory() {
    if (!this.config.directoryCollectionId || !this.user) return;
    const me = this.user;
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

  /** The opted-in users (id and display name), without the caller, sorted by id. */
  directory() {
    return this.#guard(async () => {
      const page = await this.#requireClient().records.query(this.config.appId, this.config.directoryCollectionId, { limit: DIRECTORY_PAGE });
      const self = this.user?.id;
      const seen = new Set();
      const out = [];
      for (const r of page.data) {
        const d = fields(r);
        const uid = Number.isInteger(d.app_user_id) ? d.app_user_id : null;
        if (uid === null || uid === self || seen.has(uid)) continue;
        seen.add(uid);
        out.push({ id: uid, name: typeof d.name === 'string' ? d.name : null });
      }
      return out.sort((a, b) => a.id - b.id);
    });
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

  /**
   * Creates a conversation with this user as creator (write ACL) and every member in the read
   * ACL. Membership IS that read ACL; member_ids is kept as display data. Core's access_policy
   * then lets exactly these members read the conversation and its messages.
   */
  createConversation({ title, memberIds }) {
    return this.#guard(async () => {
      const client = this.#requireClient();
      const members = [...new Set([this.user.id, ...memberIds.filter((id) => id !== this.user.id)])];
      const res = await client.records.create(this.config.appId, this.config.conversationsCollectionId,
        { title, member_ids: members },
        { acl: { read: { app_users: members }, write: { app_users: [this.user.id] } } });
      await this.listConversations();
      return { id: res.data.id, title, member_ids: members };
    });
  }

  /**
   * Adds or removes members by PATCHing the conversation's read ACL (only the creator may). On
   * Core 1.7.0 every message's read follows the parent's CURRENT ACL, so no message is touched
   * and revocation is immediate.
   */
  changeMembers({ conversationId, add, remove }) {
    return this.#guard(async () => {
      const client = this.#requireClient();
      const current = this.conversations.get(conversationId);
      const base = current ? [...current.memberIds] : [];
      const creator = current?.creatorId ?? this.user.id;
      const removeSet = new Set(remove);
      const members = [...new Set([creator, ...base.filter((id) => !removeSet.has(id)), ...add])]
        .filter((id) => id !== undefined && id !== null);
      await client.records.patch(this.config.appId, this.config.conversationsCollectionId, conversationId,
        { member_ids: members },
        { acl: { read: { app_users: members }, write: { app_users: [creator] } } });
      await this.listConversations();
      return { id: conversationId, member_ids: members };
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

  /** Sends a message directly to Core. It shows at once and is reconciled by client_msg_id. */
  send({ conversationId, body }) {
    return this.#sendWith(conversationId, body, randomUUID());
  }

  /**
   * Retries a failed send with the SAME client_msg_id. Core has no idempotency key, so a retry
   * of a send that actually reached Core can store a second copy; the timeline still renders the
   * sender's own message once (keyed by client_msg_id until the record arrives).
   */
  retry({ conversationId, clientMsgId }) {
    const p = this.timelines.get(conversationId)?.timeline.pending.get(clientMsgId);
    if (!p) return this.#publishMessages(conversationId);
    return this.#sendWith(conversationId, p.body, clientMsgId);
  }

  async #sendWith(conversationId, body, clientMsgId) {
    const client = this.#requireClient();
    const entry = this.timelines.get(conversationId);
    if (!entry) throw Object.assign(new Error('Open the conversation first.'), { name: 'InputError', code: 'INVALID_INPUT', status: 0 });
    addPending(entry.timeline, { clientMsgId, body, senderId: this.user.id, senderName: this.user.name });
    this.#publishMessages(conversationId);
    try {
      // Secure contract: send ONLY { conversation_id, body, client_msg_id }. Core assigns the
      // author (sender_id) and derives the read ACL from the conversation; a client-chosen ACL
      // or sender_id would be refused (422 ACL_INHERITED / FIELD_SERVER_ASSIGNED).
      const res = await client.records.create(this.config.appId, this.config.messagesCollectionId,
        { conversation_id: conversationId, body, client_msg_id: clientMsgId });
      confirmSend(entry.timeline, res.data);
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
