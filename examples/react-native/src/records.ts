// Tasks as the app shows them, read from Core's records. @mozia/react-native 0.2.0 (through
// @mozia/js 0.3.0) passes two Core shapes through unchanged, so the app guards against them:
// - a write may answer with a receipt, `{id, app_id, collection_id, readable: false,
//   created_at, updated_at}` with no `data`, when the caller may not read the record (1.1.2);
// - a record's `data` may arrive as a JSON list: `[]` when every field is hidden from the
//   caller, `["a", "b"]` when its keys are exactly 0..n-1.
// Tasks records are owner-scoped and always carry a title, so neither shape occurs in this
// journey; the guards keep a copied example from breaking on another collection.

export interface Task {
  id: number;
  title: string;
  done: boolean;
}

/** What a record looks like on the wire, including a receipt. */
interface RecordLike {
  id: number;
  data?: unknown;
  readable?: boolean;
}

// TODO(@mozia/react-native 0.3.0 with @mozia/js 0.4.0): remove; the SDK normalises a
// list-shaped `data` this way when it decodes.
export function asObject(value: unknown): Record<string, unknown> {
  if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
  return value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};
}

// TODO(@mozia/react-native 0.3.0 with @mozia/js 0.4.0): use the SDK's isReadable(record).
export const isReceipt = (record: RecordLike): boolean => record.readable === false;

export function toTask(record: RecordLike): Task {
  const data = asObject(record.data);
  return {
    id: record.id,
    title: typeof data.title === 'string' ? data.title : '',
    done: data.done === true,
  };
}

/**
 * The task after a write that sent `sent`. A receipt carries no fields and a readable answer
 * may hide some, so anything missing keeps the value the app sent instead of being blanked.
 */
export function afterWrite(record: RecordLike, sent: Task): Task {
  if (isReceipt(record)) return { ...sent, id: record.id };
  const data = asObject(record.data);
  return {
    id: record.id,
    title: typeof data.title === 'string' ? data.title : sent.title,
    done: typeof data.done === 'boolean' ? data.done : sent.done,
  };
}
