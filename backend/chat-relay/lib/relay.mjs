// The chat relay's rules: the only writer of conversations and messages. NOT YET SECURITY-
// QUALIFIED (the Secure Chat gate is closed).
//
// Every method takes `user` = { id, name } as Core answered `auth.me` for the caller's own
// session (see server.mjs): the relay never trusts a user id, sender or membership sent by a
// client. Core access goes through `core` (lib/core.mjs, or a fake in the unit tests):
//   core.create(collection, data, acl?)             -> new record id
//   core.patch(collection, id, data, acl?)          -> nothing
//   core.query(collection, where, { limit, cursor }) -> { records: [{ id, data }], nextCursor }
//
// Writes to `conversations` and `messages` carry a `read` grant for the members, so Core 1.1.2
// may answer them with a receipt (no `data`): only the id of the answer is ever used.
//
// One relay instance per app: membership and duplicate-send caches live in this process.

export class RelayError extends Error {
  /** `field` names the input a 422 is about; the HTTP layer answers it as `errors.<field>`. */
  constructor(status, code, message, { retryAfter, field } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryAfter = retryAfter;
    this.field = field;
  }
}

const MAX_MEMBERS = 50;
const MAX_TITLE = 200;
const MAX_BODY = 4000;
const CLIENT_MSG_ID = /^[A-Za-z0-9_-]{1,64}$/;
const PAGE = 100;
// Duplicate sends are recognised from memory first; older ones are found in relay_messages.
const MAX_REMEMBERED_SENDS = 10_000;

// The same answer for a conversation that doesn't exist and one the caller isn't in.
const notFound = () => new RelayError(404, 'NOT_FOUND', 'Conversation not found.');
const invalid = (field, message) => new RelayError(422, 'VALIDATION_ERROR', message, { field });

function positiveId(value, field) {
  const n = typeof value === 'string' && /^[1-9][0-9]*$/.test(value) ? Number(value) : value;
  if (!Number.isSafeInteger(n) || n <= 0) throw invalid(field, `${field} must be a positive integer id.`);
  return n;
}

function idList(value, field) {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw invalid(field, `${field} must be a list of user ids.`);
  if (value.length > MAX_MEMBERS) throw invalid(field, `${field} may name at most ${MAX_MEMBERS} users.`);
  return [...new Set(value.map((v) => positiveId(v, field)))];
}

const readAcl = (memberIds) => ({ read: { app_users: [...memberIds].sort((a, b) => a - b) } });

export class ChatRelay {
  /**
   * @param core     Core gateway (see the top of this file)
   * @param options  limiter: { take(userId) -> { ok, retryAfter } };
   *                 syncRewriteMs: how long a membership change waits for its message
   *                 rewrite before answering 202 with the rewrite still running.
   */
  constructor(core, { limiter = null, syncRewriteMs = 10_000, log = () => {} } = {}) {
    this.core = core;
    this.limiter = limiter;
    this.syncRewriteMs = syncRewriteMs;
    this.log = log;
    /** user id -> { stateId, name, discoverable } */
    this.users = new Map();
    /** conversation id -> state (see #conversation) */
    this.conversations = new Map();
    /** `${sender}:${client_msg_id}` -> Promise<message> (in flight or done) */
    this.sends = new Map();
    /** conversation id -> tail of its serialized membership changes */
    this.memberChains = new Map();
    this.rewrites = new Map();
  }

  /** Loads the users the relay knows and resumes membership rewrites a restart interrupted. */
  async start() {
    for await (const r of this.#all('relay_users', {})) {
      this.users.set(Number(r.data.user_id), { stateId: r.id, name: r.data.name ?? null, discoverable: r.data.discoverable === true });
    }
    for await (const r of this.#all('relay_conversations', { rewrite_pending: true })) {
      const state = this.#remember(r);
      this.log(`resuming the ACL rewrite of conversation ${state.conversationId}`);
      // In the background; a failure leaves rewrite_pending set for the next start.
      this.#startRewrite(state).catch((error) => {
        this.log(`conversation ${state.conversationId}: the resumed ACL rewrite stopped (${error?.code ?? error?.message ?? 'error'})`);
      });
    }
  }

  // ---- users -----------------------------------------------------------------------------

  /**
   * Records that `user` uses the chat app. Only known users can be added to conversations: an
   * id that never signed in to chat (or doesn't exist) is never put in an ACL, so a future
   * account with that id is never pre-authorised.
   */
  async register(user, { discoverable = true } = {}) {
    if (typeof discoverable !== 'boolean') throw invalid('discoverable', 'discoverable must be true or false.');
    const name = typeof user.name === 'string' ? user.name.slice(0, 200) : null;
    const known = this.users.get(user.id);
    if (!known) {
      const stateId = await this.core.create('relay_users', { user_id: user.id, name: name ?? '', discoverable });
      this.users.set(user.id, { stateId, name, discoverable });
    } else if (known.name !== name || known.discoverable !== discoverable) {
      await this.core.patch('relay_users', known.stateId, { name: name ?? '', discoverable });
      this.users.set(user.id, { ...known, name, discoverable });
    }
    return { id: user.id, name, discoverable };
  }

  /** Users who opted in to the directory (id and display name only), without the caller. */
  directory(user) {
    return [...this.users.entries()]
      .filter(([id, u]) => u.discoverable && id !== user.id)
      .map(([id, u]) => ({ id, name: u.name }))
      .sort((a, b) => a.id - b.id);
  }

  // ---- conversations ---------------------------------------------------------------------

  /**
   * Creates a conversation with the caller as creator and member.
   *
   * `member_ids` is stored for display exactly as requested, and answered exactly as
   * requested, whether or not each id exists or uses chat: the answer reveals nothing about
   * other accounts. Only known users get read access.
   */
  async createConversation(user, body) {
    const title = typeof body?.title === 'string' ? body.title.trim() : '';
    if (!title || title.length > MAX_TITLE) throw invalid('title', `title must be 1-${MAX_TITLE} characters.`);
    const requested = [user.id, ...idList(body?.member_ids, 'member_ids').filter((id) => id !== user.id)];
    if (requested.length > MAX_MEMBERS) throw invalid('member_ids', `A conversation has at most ${MAX_MEMBERS} members.`);
    await this.#ensureKnown(user);
    const members = new Set(requested.filter((id) => this.users.has(id)));

    const conversationId = await this.core.create(
      'conversations',
      { title, member_ids: requested, creator_id: user.id },
      readAcl(members),
    );
    const stateId = await this.core.create('relay_conversations', {
      conversation_id: conversationId,
      creator_id: user.id,
      member_ids: [...members],
      requested_member_ids: requested,
      rewrite_pending: false,
    });
    this.conversations.set(conversationId, {
      stateId, conversationId, creatorId: user.id, members, requested, rewritePending: false,
    });
    return { id: conversationId, title, member_ids: requested };
  }

  // ---- messages --------------------------------------------------------------------------

  /**
   * Posts a message as the caller. The sender is the verified user, whatever the body says;
   * the caller must be a CURRENT member. A retry with the same client_msg_id returns the first
   * message instead of writing a second one.
   */
  async sendMessage(user, conversationIdRaw, body) {
    const conversationId = positiveId(conversationIdRaw, 'conversation');
    const text = typeof body?.body === 'string' ? body.body.trim() : '';
    if (!text || text.length > MAX_BODY) throw invalid('body', `body must be 1-${MAX_BODY} characters.`);
    const clientMsgId = body?.client_msg_id;
    if (clientMsgId !== undefined && (typeof clientMsgId !== 'string' || !CLIENT_MSG_ID.test(clientMsgId))) {
      throw invalid('client_msg_id', 'client_msg_id must be 1-64 letters, digits, - or _.');
    }
    const state = await this.#conversation(conversationId);
    if (!state || !state.members.has(user.id)) throw notFound();
    if (this.limiter) {
      const verdict = this.limiter.take(user.id);
      if (!verdict.ok) throw new RelayError(429, 'RATE_LIMIT', 'Too many messages. Try again shortly.', { retryAfter: verdict.retryAfter });
    }

    if (clientMsgId === undefined) return this.#write(user, state, text, undefined);
    const key = `${user.id}:${clientMsgId}`;
    const existing = this.sends.get(key);
    if (existing) return { ...(await existing), duplicate: true };
    const pending = (async () => {
      const earlier = await this.#first('relay_messages', { sender_id: user.id, client_msg_id: clientMsgId });
      if (earlier) {
        return { id: Number(earlier.data.message_id), conversation_id: Number(earlier.data.conversation_id), sender_id: user.id, client_msg_id: clientMsgId };
      }
      return this.#write(user, state, text, clientMsgId);
    })();
    if (this.sends.size >= MAX_REMEMBERED_SENDS) this.sends.delete(this.sends.keys().next().value);
    this.sends.set(key, pending);
    try {
      const message = await pending;
      // A retry to another conversation with the same id is still the first message: say so.
      return message.conversation_id === conversationId ? message : { ...message, duplicate: true };
    } catch (error) {
      this.sends.delete(key); // a failed send may be retried
      throw error;
    }
  }

  async #write(user, state, text, clientMsgId) {
    const data = { conversation_id: state.conversationId, body: text, sender_id: user.id };
    if (typeof user.name === 'string' && user.name) data.sender_name = user.name.slice(0, 200);
    if (clientMsgId !== undefined) data.client_msg_id = clientMsgId;
    // Current members at send time; a rewrite in progress uses the same authoritative set.
    const id = await this.core.create('messages', data, readAcl(state.members));
    const index = { conversation_id: state.conversationId, message_id: id, sender_id: user.id };
    if (clientMsgId !== undefined) index.client_msg_id = clientMsgId;
    await this.core.create('relay_messages', index);
    return { id, conversation_id: state.conversationId, sender_id: user.id, ...(clientMsgId !== undefined ? { client_msg_id: clientMsgId } : {}) };
  }

  // ---- membership ------------------------------------------------------------------------

  /**
   * Adds or removes members (creator only). The relay's own state changes FIRST, so a removed
   * member can't send from that moment; then the conversation's ACL and every message's ACL are
   * rewritten, newest first. Until a message is rewritten, a removed member can still read it:
   * the answer says whether the rewrite finished (`rewrite: "complete"`) or is still running
   * (`"pending"`, status 202).
   */
  async changeMembers(user, conversationIdRaw, body) {
    const conversationId = positiveId(conversationIdRaw, 'conversation');
    const add = idList(body?.add, 'add');
    const remove = idList(body?.remove, 'remove');
    if (!add.length && !remove.length) throw invalid('add', 'Name users to add or remove.');

    // One change at a time per conversation.
    const previous = this.memberChains.get(conversationId) ?? Promise.resolve();
    const run = previous.catch(() => {}).then(() => this.#changeMembers(user, conversationId, add, remove));
    this.memberChains.set(conversationId, run.catch(() => {}));
    return run;
  }

  async #changeMembers(user, conversationId, add, remove) {
    const state = await this.#conversation(conversationId);
    if (!state || !state.members.has(user.id)) throw notFound();
    if (state.creatorId !== user.id) throw new RelayError(403, 'FORBIDDEN', "Only the conversation's creator can change its members.");
    if (remove.includes(state.creatorId)) throw invalid('remove', 'The creator cannot be removed.');

    const requested = [...state.requested.filter((id) => !remove.includes(id)), ...add.filter((id) => !state.requested.includes(id) && !remove.includes(id))];
    if (requested.length > MAX_MEMBERS) throw invalid('add', `A conversation has at most ${MAX_MEMBERS} members.`);
    const members = new Set(requested.filter((id) => id === state.creatorId || this.users.has(id)));

    // 1. Authoritative state first: from here on, removed members can't send.
    await this.core.patch('relay_conversations', state.stateId, {
      member_ids: [...members], requested_member_ids: requested, rewrite_pending: true,
    });
    state.members = members;
    state.requested = requested;
    state.rewritePending = true;
    // 2. The conversation itself.
    await this.core.patch('conversations', conversationId, { member_ids: requested }, readAcl(members));
    // 3. Every message, then clear the pending flag.
    // A failed pass leaves rewrite_pending set; start() resumes it after a restart.
    const done = this.#startRewrite(state).then(() => true, (error) => {
      this.log(`conversation ${conversationId}: the ACL rewrite stopped (${error?.code ?? error?.message ?? 'error'}); still pending`);
      return false;
    });
    const finished = await Promise.race([done, sleep(this.syncRewriteMs).then(() => false)]);
    return { status: finished ? 200 : 202, body: { id: conversationId, member_ids: requested, rewrite: finished ? 'complete' : 'pending' } };
  }

  #startRewrite(state) {
    const running = this.rewrites.get(state.conversationId);
    if (running) {
      // Rewrite again after the running pass, with the newest member set.
      const next = running.then(() => this.#rewrite(state));
      this.rewrites.set(state.conversationId, next.catch(() => {}));
      return next;
    }
    const pass = this.#rewrite(state);
    this.rewrites.set(state.conversationId, pass.catch(() => {}));
    return pass;
  }

  async #rewrite(state) {
    let rewritten = 0;
    for await (const r of this.#all('relay_messages', { conversation_id: state.conversationId })) {
      await this.core.patch('messages', Number(r.data.message_id), { conversation_id: state.conversationId }, readAcl(state.members));
      rewritten++;
    }
    await this.core.patch('relay_conversations', state.stateId, { rewrite_pending: false });
    state.rewritePending = false;
    this.log(`conversation ${state.conversationId}: ${rewritten} message ACLs rewritten`);
  }

  // ---- state -----------------------------------------------------------------------------

  async #ensureKnown(user) {
    if (!this.users.has(user.id)) await this.register(user, { discoverable: false });
  }

  async #conversation(conversationId) {
    const cached = this.conversations.get(conversationId);
    if (cached) return cached;
    const r = await this.#first('relay_conversations', { conversation_id: conversationId });
    return r ? this.#remember(r) : null;
  }

  #remember(r) {
    const state = {
      stateId: r.id,
      conversationId: Number(r.data.conversation_id),
      creatorId: Number(r.data.creator_id),
      members: new Set((r.data.member_ids ?? []).map(Number)),
      requested: (r.data.requested_member_ids ?? r.data.member_ids ?? []).map(Number),
      rewritePending: r.data.rewrite_pending === true,
    };
    this.conversations.set(state.conversationId, state);
    return state;
  }

  async #first(collection, where) {
    const page = await this.core.query(collection, where, { limit: 1 });
    return page.records[0] ?? null;
  }

  async *#all(collection, where) {
    let cursor;
    do {
      const page = await this.core.query(collection, where, { limit: PAGE, cursor });
      yield* page.records;
      cursor = page.nextCursor ?? undefined;
    } while (cursor);
  }
}

const sleep = (ms) => new Promise((resolve) => { setTimeout(resolve, ms).unref?.(); });
