import React from 'react';
import ReactTestRenderer, { act, type ReactTestInstance } from 'react-test-renderer';

import App from '../src/App';
import type { TokenStore } from '../src/session';

// Screens only: no test here sends a request.
const values = {
  MOZIA_PUBLIC_SERVER_URL: 'http://127.0.0.1:9',
  MOZIA_PUBLIC_APP_ID: '1',
  MOZIA_PUBLIC_CLIENT_KEY: 'mz_client_test',
  MOZIA_PUBLIC_TASKS_COLLECTION_ID: '1',
};
const noSession: TokenStore = { read: async () => null, save: async () => true, clear: async () => {} };

// Host components only: a composite and its host both carry the testID.
const byTestId = (root: ReactTestInstance, id: string) =>
  root.findAll((node) => typeof node.type === 'string' && node.props.testID === id);

test('an unconfigured build explains what is missing', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<App values={{}} />);
  });
  const message = byTestId(tree.root, 'configuration-error');
  expect(message).toHaveLength(1);
  expect(message[0].props.children).toContain('Missing MOZIA_PUBLIC_CLIENT_KEY');
});

test('sign-in offers log in and sign up', async () => {
  let tree!: ReactTestRenderer.ReactTestRenderer;
  await act(async () => {
    tree = ReactTestRenderer.create(<App values={values} tokenStore={noSession} />);
  });
  expect(byTestId(tree.root, 'email')).toHaveLength(1);
  expect(byTestId(tree.root, 'name')).toHaveLength(0);

  // The Action button for the tab (a composite with onPress), not its host view.
  const signUpTab = tree.root.findAll((n) => n.props.testID === 'tab-signup' && typeof n.props.onPress === 'function')[0];
  await act(async () => {
    signUpTab.props.onPress();
  });
  expect(byTestId(tree.root, 'name')).toHaveLength(1);
  expect(byTestId(tree.root, 'confirmation')).toHaveLength(1);
});
