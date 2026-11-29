// One conversation's messages, safe against duplicates. Messages are keyed by record id; a
// send in flight is keyed by its client_msg_id and replaced by its record when either the
// relay's answer or the realtime event arrives first. Realtime is best effort with no replay,
// so the app re-reads history after every reconnect and merges it here.

// TODO(@mozia/js 0.4.0): drop; 0.4.0 normalises a list-shaped `data` when it decodes (Core
// 1.2.0 stops sending one at all).
function asObject(value) {
  if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
  return value !== null && typeof value === 'object' ? value : {};
}

/** A message as the renderer shows it, from a record of the `messages` collection. */
export function toMessage(record) {
  const d = asObject(record.data);
  return {
    id: record.id,
    body: typeof d.body === 'string' ? d.body : '',
    senderId: Number.isInteger(d.sender_id) ? d.sender_id : null,
    senderName: typeof d.sender_name === 'string' ? d.sender_name : null,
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

/** The relay's answer to a send: { id, client_msg_id }. The body is the app's own. */
export function confirmSend(timeline, { id, client_msg_id: clientMsgId }) {
  const pending = timeline.pending.get(clientMsgId);
  timeline.pending.delete(clientMsgId);
  if (!timeline.byId.has(id) && pending) timeline.byId.set(id, { ...pending, id, state: 'sent' });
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
