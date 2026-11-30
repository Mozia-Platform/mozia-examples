import 'package:flutter_test/flutter_test.dart';
import 'package:mozia_tasks/src/config.dart';

const _values = {
  'MOZIA_PUBLIC_SERVER_URL': 'http://127.0.0.1:8080',
  'MOZIA_PUBLIC_APP_ID': '3',
  'MOZIA_PUBLIC_CLIENT_KEY': 'mz_client_abc123',
  'MOZIA_PUBLIC_TASKS_COLLECTION_ID': '7',
};

MoziaEnvironment _parse(
  Map<String, String> changes, {
  bool android = false,
  bool release = false,
}) =>
    MoziaEnvironment.parse({..._values, ...changes}, android: android, release: release);

void main() {
  test('reads the four public values; realtime is off with no Reverb settings', () {
    final env = _parse(const {});
    expect(env.serverURL, 'http://127.0.0.1:8080');
    expect(env.appKey, 'mz_client_abc123');
    expect(env.appId, 3);
    expect(env.tasksCollectionId, 7);
    expect(env.tasksCollectionName, 'tasks');
    expect(env.reverb, isNull);
  });

  test('reads the public Reverb settings together (realtime Beta)', () {
    final env = _parse(const {
      'MOZIA_PUBLIC_REVERB_KEY': 'mozia',
      'MOZIA_PUBLIC_REVERB_HOST': '127.0.0.1',
      'MOZIA_PUBLIC_REVERB_PORT': '8081',
      'MOZIA_PUBLIC_REVERB_SECURE': 'false',
    });
    expect(env.reverb?.key, 'mozia');
    expect(env.reverb?.host, '127.0.0.1');
    expect(env.reverb?.port, 8081);
    expect(env.reverb?.secure, false);
  });

  test('on Android a loopback Reverb host becomes the emulator address', () {
    final env = _parse(const {
      'MOZIA_PUBLIC_REVERB_KEY': 'mozia',
      'MOZIA_PUBLIC_REVERB_HOST': '127.0.0.1',
      'MOZIA_PUBLIC_REVERB_PORT': '8081',
    }, android: true);
    expect(env.reverb?.host, '10.0.2.2');
  });

  test('refuses a partial Reverb configuration', () {
    expect(
      () => _parse(const {'MOZIA_PUBLIC_REVERB_KEY': 'mozia'}),
      throwsA(isA<ConfigurationError>()),
    );
    expect(
      () => _parse(const {
        'MOZIA_PUBLIC_REVERB_KEY': 'mozia',
        'MOZIA_PUBLIC_REVERB_HOST': '127.0.0.1',
        'MOZIA_PUBLIC_REVERB_PORT': 'abc',
      }),
      throwsA(isA<ConfigurationError>()),
    );
  });

  test("on Android, loopback becomes the emulator's 10.0.2.2", () {
    expect(_parse(const {}, android: true).serverURL, 'http://10.0.2.2:8080');
    expect(
      _parse(const {'MOZIA_PUBLIC_SERVER_URL': 'http://localhost:8080'}, android: true).serverURL,
      'http://10.0.2.2:8080',
    );
  });

  test('MOZIA_ANDROID_SERVER_URL overrides the server on Android only', () {
    const device = {'MOZIA_ANDROID_SERVER_URL': 'https://mozia-dev.example.ts.net'};
    expect(_parse(device, android: true).serverURL, 'https://mozia-dev.example.ts.net');
    expect(_parse(device).serverURL, 'http://127.0.0.1:8080');
  });

  test('refuses a missing value', () {
    expect(() => _parse(const {'MOZIA_PUBLIC_APP_ID': ''}), throwsA(isA<ConfigurationError>()));
    expect(
      () => MoziaEnvironment.parse(const {}, android: false, release: false),
      throwsA(isA<ConfigurationError>()),
    );
  });

  test('refuses anything but a public client key', () {
    expect(
      () => _parse(const {'MOZIA_PUBLIC_CLIENT_KEY': 'mz_secret_abc123'}),
      throwsA(isA<ConfigurationError>()),
    );
    expect(_parse(const {'MOZIA_PUBLIC_CLIENT_KEY': 'mz_javascript_abc'}).appKey, 'mz_javascript_abc');
  });

  test('refuses ids that are not positive numbers', () {
    expect(() => _parse(const {'MOZIA_PUBLIC_APP_ID': 'abc'}), throwsA(isA<ConfigurationError>()));
    expect(
      () => _parse(const {'MOZIA_PUBLIC_TASKS_COLLECTION_ID': '0'}),
      throwsA(isA<ConfigurationError>()),
    );
  });

  test('release builds need https', () {
    expect(() => _parse(const {}, release: true), throwsA(isA<ConfigurationError>()));
    final env = _parse(const {'MOZIA_PUBLIC_SERVER_URL': 'https://mozia.example'}, release: true);
    expect(env.serverURL, 'https://mozia.example');
  });

  test('refuses a server URL without a scheme', () {
    expect(
      () => _parse(const {'MOZIA_PUBLIC_SERVER_URL': '127.0.0.1:8080'}),
      throwsA(isA<ConfigurationError>()),
    );
  });
}
