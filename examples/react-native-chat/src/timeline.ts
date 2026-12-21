// One conversation's messages, safe against duplicates: keyed by record id, with sends in
// flight keyed by client_msg_id and replaced by their record when either the create response or
// the live event arrives first. Realtime has no replay, so history is re-read after reconnects.

export interface Message {
  id: number | null;
  body: string;
  senderId: number | null;
  senderName: string | null;
  clientMsgId: string | null;
  createdAt: string | null;
  state: 'sent' | 'sending' | 'failed';
  error?: string;
}

interface RecordLike {
  id: number;
  data?: unknown;
  created_at?: string;
  author?: { id?: number; name?: string | null } | null;
}

function asObject(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

// On Core 1.7.0 the sender is the SERVER-ASSIGNED author (record.author = { id, name }).
export function toMessage(record: RecordLike): Message {
  const d = asObject(record.data);
  const author = record.author && typeof record.author === 'object' ? record.author : null;
  return {
    id: record.id,
    body: typeof d.body === 'string' ? d.body : '',
    senderId: typeof author?.id === 'number' ? author.id : (typeof d.sender_id === 'number' ? d.sender_id : null),
    senderName: typeof author?.name === 'string' ? author.name : null,
    clientMsgId: typeof d.client_msg_id === 'string' ? d.client_msg_id : null,
    createdAt: typeof record.created_at === 'string' ? record.created_at : null,
    state: 'sent',
  };
}

export interface Timeline {
  byId: Map<number, Message>;
  pending: Map<string, Message>;
}

export const createTimeline = (): Timeline => ({ byId: new Map(), pending: new Map() });

export function addRecords(t: Timeline, records: RecordLike[]): void {
  for (const r of records) {
    const m = toMessage(r);
    t.byId.set(r.id, m);
    if (m.clientMsgId) t.pending.delete(m.clientMsgId);
  }
}

export function addPending(t: Timeline, m: { clientMsgId: string; body: string; senderId: number; senderName: string | null }): void {
  t.pending.set(m.clientMsgId, { ...m, id: null, createdAt: null, state: 'sending' });
}

// Reconciles the sender's own send with the record Core returned from records.create. The
// server-assigned author is preferred; the optimistic pending (the sender) fills any omitted field.
export function confirmSend(t: Timeline, record: RecordLike): void {
  const message = toMessage(record);
  const cmid = message.clientMsgId;
  const p = cmid ? t.pending.get(cmid) : undefined;
  if (cmid) t.pending.delete(cmid);
  if (!t.byId.has(message.id as number)) {
    t.byId.set(message.id as number, {
      ...message,
      body: message.body || p?.body || '',
      senderId: message.senderId ?? p?.senderId ?? null,
      senderName: message.senderName ?? p?.senderName ?? null,
      state: 'sent',
    });
  }
}

export function failPending(t: Timeline, clientMsgId: string, error: string): void {
  const p = t.pending.get(clientMsgId);
  if (p) t.pending.set(clientMsgId, { ...p, state: 'failed', error });
}

export function removeRecord(t: Timeline, id: number): void {
  t.byId.delete(id);
}

/** Oldest first; sends in flight (or failed) at the end. */
export function view(t: Timeline): Message[] {
  const sent = [...t.byId.values()].sort((a, b) =>
    (a.createdAt ?? '').localeCompare(b.createdAt ?? '') || (a.id ?? 0) - (b.id ?? 0));
  return [...sent, ...t.pending.values()];
}
