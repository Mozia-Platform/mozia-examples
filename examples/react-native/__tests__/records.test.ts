import { afterWrite, asObject, isReceipt, toTask } from '../src/records';

const receipt = {
  id: 5, app_id: 1, collection_id: 7, readable: false,
  created_at: '2026-11-29T10:00:00.000000Z', updated_at: '2026-11-29T10:00:00.000000Z',
};

test('a readable record becomes a task', () => {
  expect(toTask({ id: 5, data: { title: 'Buy milk', done: true } })).toEqual({ id: 5, title: 'Buy milk', done: true });
});

test('list-shaped data is read as an index-keyed object, never lost', () => {
  expect(asObject([])).toEqual({});
  expect(asObject(['a', 'b'])).toEqual({ 0: 'a', 1: 'b' });
  expect(asObject({ 10: 'a' })).toEqual({ 10: 'a' });
  expect(asObject(null)).toEqual({});
  expect(toTask({ id: 5, data: [] })).toEqual({ id: 5, title: '', done: false });
});

test('a write receipt is recognised only by readable: false, and keeps what the app sent', () => {
  expect(isReceipt(receipt)).toBe(true);
  expect(isReceipt({ id: 5, data: {} })).toBe(false);
  expect(afterWrite(receipt, { id: 5, title: 'Renamed', done: true })).toEqual({ id: 5, title: 'Renamed', done: true });
});

test("a write answer with the stored record uses Core's values", () => {
  const record = { id: 5, data: { title: 'Renamed', done: true } };
  expect(afterWrite(record, { id: 5, title: 'Renamed', done: false })).toEqual({ id: 5, title: 'Renamed', done: true });
});
