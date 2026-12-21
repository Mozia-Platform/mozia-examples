import assert from 'node:assert/strict';
import { test } from 'node:test';

import { addPending, addRecords, confirmSend, createTimeline, failPending, removeRecord, view } from '../src/main/timeline.js';

// On Core 1.7.0 the sender is the server-assigned author (record.author), not a client field.
const record = (id, body, extra = {}) => ({ id, data: { body, sender_id: 1, ...extra }, author: { id: 1, name: 'Alice' }, created_at: `2026-11-29T10:00:0${id}.000000Z` });

test('records are keyed by id and shown oldest first', () => {
  const t = createTimeline();
  addRecords(t, [record(3, 'c'), record(1, 'a'), record(2, 'b')]);
  addRecords(t, [record(2, 'b')]); // a live event for a message already loaded
  assert.deepEqual(view(t).map((m) => m.body), ['a', 'b', 'c']);
});

test('a send shows at once and is replaced by its record, whichever arrives first', () => {
  const live = createTimeline();
  addPending(live, { clientMsgId: 'x', body: 'hi', senderId: 1, senderName: 'Alice' });
  assert.equal(view(live)[0].state, 'sending');
  addRecords(live, [record(5, 'hi', { client_msg_id: 'x' })]); // realtime first
  confirmSend(live, record(5, 'hi', { client_msg_id: 'x' }));
  assert.deepEqual(view(live).map((m) => [m.id, m.state]), [[5, 'sent']]);

  const answer = createTimeline();
  addPending(answer, { clientMsgId: 'y', body: 'yo', senderId: 1, senderName: 'Alice' });
  confirmSend(answer, record(6, 'yo', { client_msg_id: 'y' })); // the create response first
  addRecords(answer, [record(6, 'yo', { client_msg_id: 'y' })]);
  assert.equal(view(answer).length, 1);
});

test('a failed send stays visible with its error; a removed record goes away', () => {
  const t = createTimeline();
  addRecords(t, [record(1, 'a')]);
  addPending(t, { clientMsgId: 'z', body: 'lost', senderId: 1, senderName: 'Alice' });
  failPending(t, 'z', { code: 'NETWORK_ERROR', status: 0, message: 'down' });
  assert.equal(view(t).at(-1).state, 'failed');
  removeRecord(t, 1);
  assert.deepEqual(view(t).map((m) => m.body), ['lost']);
});

test('list-shaped data never breaks a message', () => {
  const t = createTimeline();
  addRecords(t, [{ id: 9, data: [], created_at: null }]);
  assert.equal(view(t)[0].body, '');
});
