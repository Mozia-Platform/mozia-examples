// Client-side message timeline: the duplicate-safe rendering rules the Chat apps will use.
//
// - Records are keyed by their Core record id, so the same message arriving from a query, a
//   realtime event and a resync is rendered once.
// - A client folds ITS OWN retried sends (several records it created with one client_msg_id)
//   using the record ids Core returned to it. It never folds by client_msg_id alone: that field
//   is client data, and folding other people's records by it would let anyone hide a message.
// - Order: newest first by created_at, then record id (created_at has whole-second precision).
export class Timeline {
  constructor() {
    this.byId = new Map();
    this.ownByClientId = new Map(); // client_msg_id -> first record id this client created
    this.hidden = new Set(); // record ids of this client's own retried duplicates
  }

  /** Records a send this client made: `clientMsgId` and the id Core returned for it. */
  sent(clientMsgId, recordId) {
    const first = this.ownByClientId.get(clientMsgId);
    if (first === undefined) this.ownByClientId.set(clientMsgId, recordId);
    else if (first !== recordId) this.hidden.add(recordId);
  }

  /** Adds or replaces records from a query page or realtime events ({ id, data, created_at }). */
  merge(records) {
    for (const r of records) {
      if (!Number.isInteger(r?.id)) continue;
      const prev = this.byId.get(r.id);
      if (!prev || String(r.updated_at ?? '') >= String(prev.updated_at ?? '')) this.byId.set(r.id, r);
    }
    return this;
  }

  remove(id) {
    this.byId.delete(id);
    return this;
  }

  /** The rendered list: one entry per message. */
  view() {
    return [...this.byId.values()]
      .filter((r) => !this.hidden.has(r.id))
      .sort((a, b) => (String(b.created_at).localeCompare(String(a.created_at))) || (b.id - a.id));
  }
}
