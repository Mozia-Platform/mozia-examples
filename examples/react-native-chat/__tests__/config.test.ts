import { ConfigurationError, parseChatConfig } from '../src/config';

const values = {
  MOZIA_PUBLIC_SERVER_URL: 'http://127.0.0.1:8080',
  MOZIA_PUBLIC_APP_ID: '3',
  MOZIA_PUBLIC_CLIENT_KEY: 'mz_client_abc',
  MOZIA_PUBLIC_CONVERSATIONS_COLLECTION_ID: '1',
  MOZIA_PUBLIC_MESSAGES_COLLECTION_ID: '2',
  MOZIA_PUBLIC_DIRECTORY_COLLECTION_ID: '4',
};
const parse = (changes: Record<string, string> = {}, android = false, release = false) =>
  parseChatConfig({ ...values, ...changes }, { android, release });

test('reads the public values; realtime is optional', () => {
  expect(parse()).toMatchObject({ appId: 3, directoryCollectionId: 4, realtime: null });
});

test("on Android, loopback becomes the emulator's 10.0.2.2, unless overridden", () => {
  const c = parse({ MOZIA_PUBLIC_REVERB_KEY: 'k', MOZIA_PUBLIC_REVERB_HOST: '127.0.0.1', MOZIA_PUBLIC_REVERB_PORT: '8081' }, true);
  expect(c.serverURL).toBe('http://10.0.2.2:8080');
  expect(c.realtime?.reverbHost).toBe('10.0.2.2');
  expect(parse({ MOZIA_ANDROID_SERVER_URL: 'https://core.example.ts.net' }, true).serverURL).toBe('https://core.example.ts.net');
});

test('refuses server keys, missing values and http in release builds', () => {
  expect(() => parse({ MOZIA_PUBLIC_CLIENT_KEY: 'mz_rest_abc' })).toThrow(ConfigurationError);
  expect(() => parse({ MOZIA_PUBLIC_DIRECTORY_COLLECTION_ID: '' })).toThrow(ConfigurationError);
  expect(() => parse({}, false, true)).toThrow(ConfigurationError);
  expect(() => parse({ MOZIA_PUBLIC_REVERB_KEY: 'k' })).toThrow(ConfigurationError);
});
