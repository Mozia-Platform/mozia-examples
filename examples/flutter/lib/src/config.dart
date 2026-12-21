/// Where the app's Mozia backend is.
///
/// All four values are PUBLIC. They come from the shared backend's provisioning
/// (`backend/.generated/public.env`) and are compiled in with
/// `--dart-define-from-file=../../backend/.generated/public.env` (see README). The client key
/// identifies the app and grants nothing on its own; a server key is refused.
class MoziaEnvironment {
  const MoziaEnvironment({
    required this.serverURL,
    required this.appKey,
    required this.appId,
    required this.tasksCollectionId,
    required this.tasksCollectionName,
    required this.reverb,
  });

  final String serverURL;
  final String appKey;
  final int appId;
  final int tasksCollectionId;

  /// Realtime addresses collections by name; provisioning names this one `tasks`.
  final String tasksCollectionName;

  /// Core's public Reverb settings, or null when realtime (Beta) is not provisioned.
  final ReverbConfig? reverb;

  /// The values compiled into this build.
  static const Map<String, String> compiledValues = {
    'MOZIA_PUBLIC_SERVER_URL': String.fromEnvironment('MOZIA_PUBLIC_SERVER_URL'),
    'MOZIA_PUBLIC_APP_ID': String.fromEnvironment('MOZIA_PUBLIC_APP_ID'),
    'MOZIA_PUBLIC_CLIENT_KEY': String.fromEnvironment('MOZIA_PUBLIC_CLIENT_KEY'),
    'MOZIA_PUBLIC_TASKS_COLLECTION_ID':
        String.fromEnvironment('MOZIA_PUBLIC_TASKS_COLLECTION_ID'),
    'MOZIA_ANDROID_SERVER_URL': String.fromEnvironment('MOZIA_ANDROID_SERVER_URL'),
    // Optional, realtime (Beta): Core's public Reverb settings. The Reverb app KEY is public.
    'MOZIA_PUBLIC_REVERB_KEY': String.fromEnvironment('MOZIA_PUBLIC_REVERB_KEY'),
    'MOZIA_PUBLIC_REVERB_HOST': String.fromEnvironment('MOZIA_PUBLIC_REVERB_HOST'),
    'MOZIA_PUBLIC_REVERB_PORT': String.fromEnvironment('MOZIA_PUBLIC_REVERB_PORT'),
    'MOZIA_PUBLIC_REVERB_SECURE': String.fromEnvironment('MOZIA_PUBLIC_REVERB_SECURE'),
  };

  static final RegExp _publicKey = RegExp(r'^mz_(client|javascript)_\w+$');
  static final RegExp _positiveInteger = RegExp(r'^[1-9][0-9]*$');

  /// Checks [values] and builds the environment, or throws a [ConfigurationError].
  ///
  /// On Android, `127.0.0.1` and `localhost` become `10.0.2.2`, the emulator's address for
  /// the development machine, unless `MOZIA_ANDROID_SERVER_URL` names another server (for
  /// example a phone's https development backend). A [release] build must use https.
  static MoziaEnvironment parse(
    Map<String, String> values, {
    required bool android,
    required bool release,
  }) {
    String need(String name) {
      final value = (values[name] ?? '').trim();
      if (value.isEmpty) {
        throw ConfigurationError(
          'Missing $name. Build with '
          '--dart-define-from-file=../../backend/.generated/public.env '
          'after running the backend provisioning (see README).',
        );
      }
      return value;
    }

    int id(String name) {
      final value = need(name);
      if (!_positiveInteger.hasMatch(value)) {
        throw ConfigurationError('$name must be a positive number, got "$value".');
      }
      return int.parse(value);
    }

    final appKey = need('MOZIA_PUBLIC_CLIENT_KEY');
    if (!_publicKey.hasMatch(appKey)) {
      throw const ConfigurationError(
        'MOZIA_PUBLIC_CLIENT_KEY must be a PUBLIC client key (mz_client_…), never a server key.',
      );
    }

    final androidOverride = (values['MOZIA_ANDROID_SERVER_URL'] ?? '').trim();
    var serverURL = need('MOZIA_PUBLIC_SERVER_URL');
    if (android) {
      serverURL = androidOverride.isNotEmpty
          ? androidOverride
          : serverURL
              .replaceFirst('://127.0.0.1', '://10.0.2.2')
              .replaceFirst('://localhost', '://10.0.2.2');
    }

    if (!serverURL.startsWith('https://') && !serverURL.startsWith('http://')) {
      throw ConfigurationError('The server URL must start with https:// or http://, got "$serverURL".');
    }
    if (release && !serverURL.startsWith('https://')) {
      throw ConfigurationError(
        'Release builds need an https:// server URL; $serverURL is only allowed in debug builds.',
      );
    }

    return MoziaEnvironment(
      serverURL: serverURL,
      appKey: appKey,
      appId: id('MOZIA_PUBLIC_APP_ID'),
      tasksCollectionId: id('MOZIA_PUBLIC_TASKS_COLLECTION_ID'),
      tasksCollectionName: 'tasks',
      reverb: _parseReverb(values, android: android),
    );
  }

  /// Realtime (Beta) is on only when provisioning wrote Core's public Reverb settings. The key,
  /// host and port are needed together; a partial set is a configuration error. On Android a
  /// loopback Reverb host is rewritten to the emulator's 10.0.2.2, like the server URL.
  static ReverbConfig? _parseReverb(
    Map<String, String> values, {
    required bool android,
  }) {
    final key = (values['MOZIA_PUBLIC_REVERB_KEY'] ?? '').trim();
    var host = (values['MOZIA_PUBLIC_REVERB_HOST'] ?? '').trim();
    final port = (values['MOZIA_PUBLIC_REVERB_PORT'] ?? '').trim();
    if (key.isEmpty && host.isEmpty && port.isEmpty) return null; // realtime not provisioned
    if (key.isEmpty || host.isEmpty || !_positiveInteger.hasMatch(port)) {
      throw const ConfigurationError(
        'Realtime needs MOZIA_PUBLIC_REVERB_KEY, _HOST and a numeric _PORT together, or none of them.',
      );
    }
    if (android) {
      host = host == '127.0.0.1' || host == 'localhost' ? '10.0.2.2' : host;
    }
    return ReverbConfig(
      key: key,
      host: host,
      port: int.parse(port),
      secure: (values['MOZIA_PUBLIC_REVERB_SECURE'] ?? '').trim() == 'true',
    );
  }
}

/// The PUBLIC Reverb connection values (the app key is public, like a Pusher key).
class ReverbConfig {
  const ReverbConfig({
    required this.key,
    required this.host,
    required this.port,
    required this.secure,
  });

  final String key;
  final String host;
  final int port;
  final bool secure;
}

/// The build's configuration is missing or unsafe. The app shows [message] instead of starting.
class ConfigurationError implements Exception {
  const ConfigurationError(this.message);

  final String message;

  @override
  String toString() => 'ConfigurationError: $message';
}
