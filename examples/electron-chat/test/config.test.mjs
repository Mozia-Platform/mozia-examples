import assert from 'node:assert/strict';
import { test } from 'node:test';

import { ConfigurationError, parseConfig } from '../src/main/config.js';

const values = {
  serverURL: 'http://127.0.0.1:8080', appId: '3', appKey: 'mz_client_abc',
  conversationsCollectionId: '1', messagesCollectionId: '2', directoryCollectionId: '4',
};

test('reads the public values; realtime is optional', () => {
  const c = parseConfig(values);
  assert.equal(c.appId, 3);
  assert.equal(c.directoryCollectionId, 4);
  assert.equal(c.realtime, null);
  const live = parseConfig({ ...values, reverbKey: 'k', reverbHost: '127.0.0.1', reverbPort: '8081', reverbSecure: 'false' });
  assert.deepEqual(live.realtime, { reverbKey: 'k', reverbHost: '127.0.0.1', reverbPort: 8081, reverbSecure: false });
});

test('refuses server keys, missing values and remote plain http', () => {
  assert.throws(() => parseConfig({ ...values, appKey: 'mz_rest_abc' }), ConfigurationError);
  assert.throws(() => parseConfig({ ...values, directoryCollectionId: '' }), ConfigurationError);
  assert.throws(() => parseConfig({ ...values, serverURL: 'http://core.example.com' }), ConfigurationError);
  assert.equal(parseConfig({ ...values, serverURL: 'https://core.example.com/' }).serverURL, 'https://core.example.com');
  assert.throws(() => parseConfig({ ...values, reverbKey: 'k' }), ConfigurationError);
});
