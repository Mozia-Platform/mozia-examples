import 'package:mozia_tasks/src/session_store.dart';

/// A [TokenStore] in memory, for tests that must not touch the platform's secure storage.
class MemoryTokenStore implements TokenStore {
  MemoryTokenStore([this.token]);

  String? token;
  bool failSaves = false;

  @override
  Future<String?> read() async => token;

  @override
  Future<bool> save(String value) async {
    if (failSaves) return false;
    token = value;
    return true;
  }

  @override
  Future<void> clear() async => token = null;
}
