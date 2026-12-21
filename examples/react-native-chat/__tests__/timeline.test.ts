import { addPending, addRecords, confirmSend, createTimeline, failPending, view } from '../src/timeline';

// On Core 1.7.0 the sender is the server-assigned author (record.author), not a client field.
const record = (id: number, body: string, extra: Record<string, unknown> = {}) =>
  ({ id, data: { body, sender_id: 1, ...extra }, author: { id: 1, name: 'Alice' }, created_at: `2026-11-29T10:00:0${id}.000000Z` });

test('records are keyed by id and shown oldest first', () => {
  const t = createTimeline();
  addRecords(t, [record(2, 'b'), record(1, 'a')]);
  addRecords(t, [record(2, 'b')]);
  expect(view(t).map((m) => m.body)).toEqual(['a', 'b']);
});

test('a send is replaced by its record whichever arrives first, and a failure stays visible', () => {
  const t = createTimeline();
  addPending(t, { clientMsgId: 'x', body: 'hi', senderId: 1, senderName: 'Alice' });
  addRecords(t, [record(5, 'hi', { client_msg_id: 'x' })]);
  confirmSend(t, record(5, 'hi', { client_msg_id: 'x' }));
  expect(view(t).map((m) => [m.id, m.state])).toEqual([[5, 'sent']]);
  addPending(t, { clientMsgId: 'y', body: 'lost', senderId: 1, senderName: 'Alice' });
  failPending(t, 'y', 'NETWORK_ERROR: down');
  expect(view(t).at(-1)).toMatchObject({ state: 'failed', error: 'NETWORK_ERROR: down' });
});

test('list-shaped data never breaks a message', () => {
  const t = createTimeline();
  addRecords(t, [{ id: 9, data: [] }]);
  expect(view(t)[0].body).toBe('');
});
