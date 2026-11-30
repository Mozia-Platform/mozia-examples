import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

/// Keeps the app user's session token between launches.
abstract interface class TokenStore {
  /// The stored token, or null when there is none or it cannot be read.
  Future<String?> read();

  /// Stores [token]. Returns false when the device could not store it.
  Future<bool> save(String token);

  /// Forgets the token. Never throws.
  Future<void> clear();
}

/// The token in flutter_secure_storage: encrypted with a key in the Android Keystore (the
/// iOS Keychain on iOS). The raw token is never written in the clear or logged.
class SecureTokenStore implements TokenStore {
  SecureTokenStore([FlutterSecureStorage? storage])
      : _storage = storage ?? const FlutterSecureStorage();

  static const _key = 'mozia-tasks.session';

  final FlutterSecureStorage _storage;

  @override
  Future<String?> read() async {
    try {
      final token = await _storage.read(key: _key);
      return (token == null || token.isEmpty) ? null : token;
    } on PlatformException {
      // A lost or invalidated Keystore key: the ciphertext is useless, so drop it and let
      // the user sign in again.
      await clear();
      return null;
    }
  }

  @override
  Future<bool> save(String token) async {
    try {
      await _storage.write(key: _key, value: token);
      return true;
    } on PlatformException {
      return false;
    }
  }

  @override
  Future<void> clear() async {
    try {
      await _storage.delete(key: _key);
    } on PlatformException {
      // Nothing readable is stored.
    }
  }
}
