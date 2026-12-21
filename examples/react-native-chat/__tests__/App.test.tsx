import React from 'react';
import ReactTestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import App from '../src/App';
import type { TokenStore } from '../src/session';

// Screens only: no test here sends a request.
const values = {
  MOZIA_PUBLIC_SERVER_URL: 'http://127.0.0.1:9',
  MOZIA_PUBLIC_APP_ID: '1',
  MOZIA_PUBLIC_CLIENT_KEY: 'mz_client_test',
  MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID: '1',
  MOZIA_PUBLIC_MESSAGES_COLLECTION_ID: '2',
  MOZIA_PUBLIC_DIRECTORY_COLLECTION_ID: '3',
};
const noSession: TokenStore = { read: async () => null, save: async () => true, clear: async () => {} };
const byTestId = (root: ReactTestInstance, id: string) =>
  root.findAll((node) => typeof node.type === 'string' && node.props.testID === id);

test('the qualification banner is always shown, even unconfigured', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => { tree = ReactTestRenderer.create(<App values={{}} />); });
  expect(byTestId(tree.root, 'qualification')[0].props.children).toContain('Chat security is enforced by Core 1.7.0');
  expect(byTestId(tree.root, 'configuration-error')[0].props.children).toContain('Missing MOZIA_PUBLIC_CLIENT_KEY');
});

test('a configured build without a session opens on sign-in, with the banner', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => { tree = ReactTestRenderer.create(<App values={values} tokenStore={noSession} />); });
  expect(byTestId(tree.root, 'email')).toHaveLength(1);
  expect(byTestId(tree.root, 'qualification')).toHaveLength(1);
});
