// Tasks as the app shows them, read from Core's records. @mozia/js 0.3.0 passes two Core shapes
// through unchanged, so the app guards against them here:
// - a write may answer with a receipt, `{id, app_id, collection_id, readable: false, created_at,
//   updated_at}` with no `data`, when the caller may not read the written record (Core 1.1.2);
// - a record's `data` may arrive as a JSON list: `[]` when every field is hidden from the
//   caller, `["a", "b"]` when its keys are exactly 0..n-1.
// Tasks records are owner-scoped and always carry a title, so neither shape occurs in this
// journey; the guards keep a copied example from breaking on another collection.

// TODO(@mozia/js 0.4.0): remove; 0.4.0 normalises a list-shaped `data` this way when it decodes.
export function asObject(value) {
  if (Array.isArray(value)) return Object.fromEntries(value.map((v, i) => [String(i), v]));
  return value !== null && typeof value === 'object' ? value : {};
}

// TODO(@mozia/js 0.4.0): use the SDK's isReadable(record) instead.
export const isReceipt = (record) => record?.readable === false;

export function toTask(record) {
  const data = asObject(record.data);
  return {
    id: record.id,
    title: typeof data.title === 'string' ? data.title : '',
    done: data.done === true,
  };
}

// The task after a write that sent `sent`. A receipt carries no fields, and a readable answer
// may hide some, so anything missing keeps the value the app sent instead of being blanked.
export function afterWrite(record, sent) {
  if (isReceipt(record)) return { ...sent, id: record.id };
  const data = asObject(record.data);
  return {
    id: record.id,
    title: typeof data.title === 'string' ? data.title : sent.title,
    done: typeof data.done === 'boolean' ? data.done : sent.done,
  };
}
