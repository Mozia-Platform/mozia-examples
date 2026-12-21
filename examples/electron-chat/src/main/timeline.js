// One conversation's messages, safe against duplicates. Messages are keyed by record id; a
// send in flight is keyed by its client_msg_id and replaced by its record when either the
// create response or the realtime event arrives first. Realtime is best effort with no replay,
// so the app re-reads history after every reconnect and merges it here.

function asObject(value) {
  if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
  return value !== null && typeof value === 'object' ? value : {};
}

/**
 * A message as the renderer shows it, from a record of the `messages` collection. On Core 1.7.0
 * the sender is the SERVER-ASSIGNED author (record.author = { id, name }), not a client field.
 */
export function toMessage(record) {
  const d = asObject(record.data);
  const author = record.author !== null && typeof record.author === 'object' ? record.author : null;
  return {
    id: record.id,
    body: typeof d.body === 'string' ? d.body : '',
    senderId: Number.isInteger(author?.id) ? author.id : (Number.isInteger(d.sender_id) ? d.sender_id : null),
    senderName: typeof author?.name === 'string' ? author.name : null,
    clientMsgId: typeof d.client_msg_id === 'string' ? d.client_msg_id : null,
    createdAt: typeof record.created_at === 'string' ? record.created_at : null,
    state: 'sent',
  };
}

export function createTimeline() {
  return { byId: new Map(), pending: new Map() };
}

export function addRecords(timeline, records) {
  for (const record of records) {
    const message = toMessage(record);
    timeline.byId.set(message.id, message);
    if (message.clientMsgId) timeline.pending.delete(message.clientMsgId);
  }
}

/**
 * Reconciles the sender's own send with the record Core returned from `records.create`. The
 * server-assigned author is preferred; the optimistic pending (the sender themselves) fills any
 * field the create response omits, so the message never loses its sender name between send and
 * the next read.
 */
export function confirmSend(timeline, record) {
  const message = toMessage(record);
  const clientMsgId = message.clientMsgId;
  const pending = clientMsgId ? timeline.pending.get(clientMsgId) : null;
  if (clientMsgId) timeline.pending.delete(clientMsgId);
  if (!timeline.byId.has(message.id)) {
    timeline.byId.set(message.id, {
      ...message,
      body: message.body || pending?.body || '',
      senderId: message.senderId ?? pending?.senderId ?? null,
      senderName: message.senderName ?? pending?.senderName ?? null,
      state: 'sent',
    });
  }
}

export function addPending(timeline, message) {
  timeline.pending.set(message.clientMsgId, { ...message, id: null, state: 'sending', createdAt: null });
}

export function failPending(timeline, clientMsgId, error) {
  const p = timeline.pending.get(clientMsgId);
  if (p) timeline.pending.set(clientMsgId, { ...p, state: 'failed', error });
}

export function removeRecord(timeline, id) {
  timeline.byId.delete(id);
}

/** Oldest first; sends in flight (or failed) at the end. */
export function view(timeline) {
  const sent = [...timeline.byId.values()].sort((a, b) =>
    (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || a.id - b.id);
  return [...sent, ...timeline.pending.values()];
}
