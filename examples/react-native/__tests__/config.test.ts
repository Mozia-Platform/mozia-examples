import { ConfigurationError, parseEnvironment } from '../src/config';

const values = {
  MOZIA_PUBLIC_SERVER_URL: 'http://127.0.0.1:8080',
  MOZIA_PUBLIC_APP_ID: '3',
  MOZIA_PUBLIC_CLIENT_KEY: 'mz_client_abc123',
  MOZIA_PUBLIC_TASKS_COLLECTION_ID: '7',
};
const parse = (changes: Record<string, string> = {}, android = false, release = false) =>
  parseEnvironment({ ...values, ...changes }, { android, release });

test('reads the public values; realtime is off with no Reverb settings', () => {
  expect(parse()).toEqual({
    serverURL: 'http://127.0.0.1:8080',
    appKey: 'mz_client_abc123',
    appId: 3,
    tasksCollectionId: 7,
    tasksCollectionName: 'tasks',
    reverb: null,
  });
});

test('reads the public Reverb settings together (realtime Beta)', () => {
  const reverb = parse({
    MOZIA_PUBLIC_REVERB_KEY: 'mozia',
    MOZIA_PUBLIC_REVERB_HOST: '127.0.0.1',
    MOZIA_PUBLIC_REVERB_PORT: '8081',
    MOZIA_PUBLIC_REVERB_SECURE: 'false',
  }).reverb;
  expect(reverb).toEqual({ reverbKey: 'mozia', reverbHost: '127.0.0.1', reverbPort: 8081, reverbSecure: false });
});

test('on Android a loopback Reverb host becomes the emulator address', () => {
  const reverb = parse({
    MOZIA_PUBLIC_REVERB_KEY: 'mozia',
    MOZIA_PUBLIC_REVERB_HOST: '127.0.0.1',
    MOZIA_PUBLIC_REVERB_PORT: '8081',
  }, true).reverb;
  expect(reverb?.reverbHost).toBe('10.0.2.2');
});

test('refuses a partial Reverb configuration', () => {
  expect(() => parse({ MOZIA_PUBLIC_REVERB_KEY: 'mozia' })).toThrow(ConfigurationError);
  expect(() => parse({
    MOZIA_PUBLIC_REVERB_KEY: 'mozia', MOZIA_PUBLIC_REVERB_HOST: '127.0.0.1', MOZIA_PUBLIC_REVERB_PORT: 'abc',
  })).toThrow(ConfigurationError);
});

test("on Android, loopback becomes the emulator's 10.0.2.2 unless overridden", () => {
  expect(parse({}, true).serverURL).toBe('http://10.0.2.2:8080');
  expect(parse({ MOZIA_PUBLIC_SERVER_URL: 'http://localhost:8080' }, true).serverURL).toBe('http://10.0.2.2:8080');
  expect(parse({ MOZIA_ANDROID_SERVER_URL: 'https://dev.example.ts.net' }, true).serverURL).toBe('https://dev.example.ts.net');
  expect(parse({ MOZIA_ANDROID_SERVER_URL: 'https://dev.example.ts.net' }).serverURL).toBe('http://127.0.0.1:8080');
});

test('refuses missing values, server keys and bad ids', () => {
  expect(() => parseEnvironment({}, { android: false, release: false })).toThrow(ConfigurationError);
  expect(() => parse({ MOZIA_PUBLIC_CLIENT_KEY: 'mz_secret_abc' })).toThrow(ConfigurationError);
  expect(() => parse({ MOZIA_PUBLIC_APP_ID: 'abc' })).toThrow(ConfigurationError);
});

test('release builds need https', () => {
  expect(() => parse({}, false, true)).toThrow(ConfigurationError);
  expect(parse({ MOZIA_PUBLIC_SERVER_URL: 'https://mozia.example' }, false, true).serverURL).toBe('https://mozia.example');
});
