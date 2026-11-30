// An in-memory stand-in for Mozia Core, for the relay's unit tests only. It keeps records with
// their ACLs and answers the three calls lib/core.mjs offers, newest first like Core. The
// relay's behaviour against a REAL Core is the contract and security suites (CI).
export class FakeCore {
  constructor() {
    this.nextId = 1;
    this.records = new Map(); // collection -> Map(id -> { id, data, acl })
    this.calls = [];
    this.failPatch = null; // (collection, id) => Error | null
  }

  table(collection) {
    if (!this.records.has(collection)) this.records.set(collection, new Map());
    return this.records.get(collection);
  }

  async create(collection, data, acl) {
    this.calls.push(['create', collection]);
    const id = this.nextId++;
    this.table(collection).set(id, { id, data: structuredClone(data), acl: acl ? structuredClone(acl) : null });
    return id;
  }

  async patch(collection, id, data, acl) {
    this.calls.push(['patch', collection, id]);
    const error = this.failPatch?.(collection, id);
    if (error) throw error;
    const r = this.table(collection).get(id);
    if (!r) throw Object.assign(new Error('not found'), { status: 404 });
    Object.assign(r.data, structuredClone(data));
    if (acl) r.acl = structuredClone(acl);
  }

  async query(collection, where, { limit = 100, cursor } = {}) {
    const all = [...this.table(collection).values()]
      .filter((r) => Object.entries(where ?? {}).every(([k, v]) => r.data[k] === v))
      .sort((a, b) => b.id - a.id);
    const start = cursor ? Number(cursor) : 0;
    const page = all.slice(start, start + limit);
    const next = start + limit < all.length ? String(start + limit) : null;
    return { records: page.map((r) => ({ id: r.id, data: structuredClone(r.data) })), nextCursor: next };
  }

  /** App users the ACL lets read the record (what Core would enforce). */
  readers(collection, id) {
    return this.table(collection).get(id)?.acl?.read?.app_users ?? [];
  }
}
