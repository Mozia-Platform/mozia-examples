import 'dart:async';

import 'package:flutter/foundation.dart';
import 'package:mozia_flutter/mozia_flutter.dart';

import 'config.dart';
import 'errors.dart';
import 'session_store.dart';
import 'task.dart';

enum Phase { restoring, restoreFailed, signedOut, signedIn }

/// The All/Active/Done view filter, applied over the tasks or the search hits.
enum Filter { all, active, done }

/// All Mozia calls go through the published Flutter SDK (mozia_flutter). The signed-in client
/// lives only here and in the [TokenStore].
class TasksController extends ChangeNotifier {
  TasksController({
    required this.environment,
    required this.store,
    this.timeout = const Duration(seconds: 15),
    this.pageSize = 50,
  }) : _anonymous = Mozia(
          config: MoziaConfig(
            serverURL: environment.serverURL,
            appKey: environment.appKey,
            // The public Reverb settings (when provisioned) are used only by livequery; the
            // signed-in client made with withSession inherits them.
            reverbKey: environment.reverb?.key,
            reverbHost: environment.reverb?.host,
            reverbPort: environment.reverb?.port,
            reverbSecure: environment.reverb?.secure,
          ),
        );

  final MoziaEnvironment environment;
  final TokenStore store;

  /// mozia_flutter 1.0.0 has no request timeout, so every call gets this one.
  final Duration timeout;
  final int pageSize;

  final Mozia _anonymous;
  Mozia? _client;
  bool _disposed = false;

  /// The realtime subscription, when there is one.
  MoziaLiveQuerySubscription? _liveSub;

  /// Realtime (Beta) status line, or null when realtime is off or idle.
  String? live;

  Phase phase = Phase.restoring;
  String? email;
  List<Task> tasks = const [];

  /// Core's cursor for the next page, or null on the last one.
  String? nextCursor;

  /// The active view filter.
  Filter filter = Filter.all;

  /// Null while showing the task list; a list while showing search hits.
  List<Task>? searchResults;
  bool loadingTasks = false;
  bool busy = false;
  String? error;
  String? notice;

  int get _appId => environment.appId;
  int get _collectionId => environment.tasksCollectionId;

  /// The rows a screen shows: the search hits or the task list, narrowed by the filter.
  List<Task> get displayedTasks {
    final base = searchResults ?? tasks;
    switch (filter) {
      case Filter.active:
        return base.where((t) => !t.done).toList();
      case Filter.done:
        return base.where((t) => t.done).toList();
      case Filter.all:
        return base;
    }
  }

  // ---- session -------------------------------------------------------------------------

  /// Checks a stored session with `auth.me`. A revoked or expired one returns to sign-in;
  /// an unreachable server keeps the token so the user can retry.
  Future<void> restore() async {
    final token = await store.read();
    if (token == null) {
      phase = Phase.signedOut;
      notifyListeners();
      return;
    }
    phase = Phase.restoring;
    error = null;
    notifyListeners();
    final session = _anonymous.withSession(token);
    try {
      final me = await _call(session.auth.me(_appId));
      await _signedIn(session, me.user.email);
    } catch (e) {
      if (isUnauthenticated(e)) {
        await _signedOut('Your session has ended. Please log in again.');
      } else {
        phase = Phase.restoreFailed;
      }
      error = describeError(e);
      notifyListeners();
    }
  }

  Future<bool> login(String email, String password) => _operation(() async {
        final auth = await _call(_anonymous.auth.login(
          _appId,
          LoginParams(email: email.trim(), password: password),
        ));
        await _sessionCreated(auth);
      });

  Future<bool> signUp(String name, String email, String password, String confirmation) =>
      _operation(() async {
        final auth = await _call(_anonymous.auth.signup(
          _appId,
          SignupParams(
            name: name.trim().isEmpty ? email.trim() : name.trim(),
            email: email.trim(),
            password: password,
            passwordConfirmation: confirmation,
          ),
        ));
        await _sessionCreated(auth);
      });

  /// Revokes the session on the server, then always forgets it locally.
  Future<void> logout() async {
    final current = _client;
    if (current == null || busy) return;
    busy = true;
    error = null;
    notifyListeners();
    var revoked = false;
    try {
      await _call(current.auth.logout(_appId));
      revoked = true;
    } catch (_) {
      revoked = false;
    }
    await _signedOut(revoked
        ? 'You are logged out.'
        : 'Logged out on this device; the server could not revoke the session.');
    busy = false;
    notifyListeners();
  }

  /// Forgets a stored session that could not be checked, to sign in with another account.
  Future<void> forgetSession() async {
    await _signedOut(null);
    notifyListeners();
  }

  Future<void> _sessionCreated(AuthResponse auth) async {
    final token = auth.data.sessionToken;
    final stored = await store.save(token);
    await _signedIn(_anonymous.withSession(token), auth.data.user.email);
    if (!stored) {
      notice = 'This device could not store the session, so you will need to log in again '
          'next time.';
    }
  }

  Future<void> _signedIn(Mozia session, String? userEmail) async {
    _client = session;
    phase = Phase.signedIn;
    email = userEmail;
    tasks = const [];
    nextCursor = null;
    filter = Filter.all;
    searchResults = null;
    live = null;
    error = null;
    notice = null;
    notifyListeners();
    try {
      await _loadFirstPage();
    } catch (e) {
      await _report(e);
    }
    unawaited(_startLive());
  }

  Future<void> _signedOut(String? message) async {
    await _stopLive(); // while the session can still unsubscribe
    await store.clear();
    _client = null;
    phase = Phase.signedOut;
    email = null;
    tasks = const [];
    nextCursor = null;
    filter = Filter.all;
    searchResults = null;
    live = null;
    loadingTasks = false;
    error = null;
    notice = message;
  }

  // ---- tasks ---------------------------------------------------------------------------

  Future<bool> refresh() => _operation(_loadFirstPage);

  /// Appends the next page, following Core's cursor (newest first).
  Future<bool> loadMore() => _operation(() async {
        final cursor = nextCursor;
        if (cursor == null) return;
        final page = await _call(_signedInClient().records.query(
              _appId,
              _collectionId,
              QueryParams(limit: pageSize, cursor: cursor),
            ));
        final known = tasks.map((t) => t.id).toSet();
        tasks = [
          ...tasks,
          ...page.data.map(Task.fromRecord).where((t) => !known.contains(t.id)),
        ];
        nextCursor = page.meta?.nextCursor;
      });

  /// Returns true when the task was stored.
  Future<bool> add(String rawTitle) async {
    final title = validTitle(rawTitle);
    if (title == null) return _invalid('A task needs a title.');
    return _operation(() async {
      final made = await _call(_signedInClient().records.create(
            _appId,
            _collectionId,
            {'title': title, 'done': false},
          ));
      final task = Task.fromWrite(made.data, Task(id: made.data.id, title: title, done: false));
      tasks = [task, ...tasks];
    });
  }

  Future<bool> setDone(Task task, bool done) =>
      _update(task, {'done': done}, task.copyWith(done: done));

  Future<bool> rename(Task task, String rawTitle) async {
    final title = validTitle(rawTitle);
    if (title == null) return _invalid('A task needs a title.');
    return _update(task, {'title': title}, task.copyWith(title: title));
  }

  Future<bool> delete(Task task) async {
    var gone = false;
    final ok = await _operation(() async {
      try {
        await _call(_signedInClient().records.delete(_appId, _collectionId, task.id));
      } catch (e) {
        if (!isNotFound(e)) rethrow;
        gone = true;
      }
      tasks = tasks.where((t) => t.id != task.id).toList();
    });
    if (gone) {
      notice = 'That task was already gone from Mozia.';
      notifyListeners();
    }
    return ok;
  }

  void dismissError() {
    error = null;
    notifyListeners();
  }

  // ---- search & filter -----------------------------------------------------------------

  /// Searches the caller's readable records with Core's `GET /search` (a Beta substring
  /// match). An empty query clears the search and returns to the task list.
  Future<bool> search(String rawQuery) {
    final q = rawQuery.trim();
    if (q.isEmpty) {
      clearSearch();
      return Future.value(true);
    }
    return _operation(() async {
      final page = await _call(_signedInClient().records.search(
        _appId,
        q,
        collectionId: _collectionId,
        limit: pageSize,
      ));
      searchResults = page.data.map(Task.fromRecord).toList();
    });
  }

  void clearSearch() {
    if (searchResults == null) return;
    searchResults = null;
    notifyListeners();
  }

  void setFilter(Filter next) {
    if (filter == next) return;
    filter = next;
    notifyListeners();
  }

  // ---- realtime (Beta) -----------------------------------------------------------------
  // Optional: on only when provisioning wrote Core's public Reverb settings. Delivery is best
  // effort with no replay, so after every reconnect (onConnected again) the list is read from
  // Core again. The SDK's transport reconnects a dropped socket on its own.

  Future<void> _startLive() async {
    final reverb = environment.reverb;
    final current = _client;
    if (reverb == null || current == null) return;
    live = 'Live updates (Beta): connecting…';
    notifyListeners();
    var connectedBefore = false;
    try {
      final sub = await current.livequery.subscribe(
        _appId,
        environment.tasksCollectionName,
        onEnter: (record) => _applyLive(Task.fromRecord(record), created: true),
        onUpdate: (record) => _applyLive(Task.fromRecord(record), created: false),
        onLeave: (record) => _removeLive(record.id),
        onSubscribed: () {
          live = 'Live updates (Beta): on';
          notifyListeners();
        },
        onConnected: () {
          if (connectedBefore) unawaited(_reloadForLive()); // missed events are not replayed
          connectedBefore = true;
        },
        onDisconnected: () {
          live = 'Live updates (Beta): reconnecting…';
          notifyListeners();
        },
        onError: (e, _) {
          if (_client == current && isUnauthenticated(e)) {
            unawaited(_signedOut('Your session has ended. Please log in again.')
                .then((_) => notifyListeners()));
            return;
          }
          live = 'Live updates (Beta) stopped: ${describeError(e)}. Refresh to see changes.';
          notifyListeners();
        },
      );
      if (_client != current) {
        unawaited(sub.unsubscribe()); // signed out meanwhile
        return;
      }
      _liveSub = sub;
    } catch (e) {
      live = 'Live updates (Beta) unavailable: ${describeError(e)}';
      notifyListeners();
    }
  }

  Future<void> _stopLive() async {
    final sub = _liveSub;
    _liveSub = null;
    live = null;
    if (sub != null) {
      try {
        await sub.unsubscribe();
      } catch (_) {
        // the subscription ends with the session anyway
      }
    }
  }

  /// The same task can arrive from the app's own write and from realtime: keyed by id.
  void _applyLive(Task task, {required bool created}) {
    if (tasks.any((t) => t.id == task.id)) {
      tasks = [for (final t in tasks) if (t.id == task.id) task else t];
    } else if (created) {
      tasks = [task, ...tasks];
    } else {
      return;
    }
    notifyListeners();
  }

  void _removeLive(int id) {
    if (!tasks.any((t) => t.id == id)) return;
    tasks = tasks.where((t) => t.id != id).toList();
    notifyListeners();
  }

  Future<void> _reloadForLive() async {
    try {
      await _loadFirstPage();
    } catch (e) {
      await _report(e);
      notifyListeners();
    }
  }

  Future<bool> _update(Task task, Map<String, dynamic> changes, Task sent) =>
      _operation(() async {
        final saved = await _call(
          _signedInClient().records.patch(_appId, _collectionId, task.id, changes),
        );
        final next = Task.fromWrite(saved.data, sent);
        tasks = [for (final t in tasks) t.id == next.id ? next : t];
      });

  Future<void> _loadFirstPage() async {
    loadingTasks = true;
    notifyListeners();
    try {
      // Newest first is Core's default order; the first page already carries a cursor.
      final page = await _call(_signedInClient().records.query(
            _appId,
            _collectionId,
            QueryParams(limit: pageSize),
          ));
      tasks = page.data.map(Task.fromRecord).toList();
      nextCursor = page.meta?.nextCursor;
    } finally {
      loadingTasks = false;
      notifyListeners();
    }
  }

  // ---- plumbing ------------------------------------------------------------------------

  /// Runs one request while the UI is busy. Errors become a message, and a 401 ends the
  /// session. Returns true when [block] finished without an error.
  Future<bool> _operation(Future<void> Function() block) async {
    if (busy) return false;
    busy = true;
    error = null;
    notice = null;
    notifyListeners();
    try {
      await block();
      return true;
    } catch (e) {
      await _report(e);
      return false;
    } finally {
      busy = false;
      notifyListeners();
    }
  }

  Future<void> _report(Object e) async {
    if (_client != null && isUnauthenticated(e)) {
      await _signedOut('Your session has ended. Please log in again.');
    }
    error = describeError(e);
  }

  bool _invalid(String message) {
    error = message;
    notice = null;
    notifyListeners();
    return false;
  }

  Future<T> _call<T>(Future<T> request) => request.timeout(timeout);

  Mozia _signedInClient() {
    final client = _client;
    if (client == null) throw StateError('not signed in');
    return client;
  }

  @override
  void notifyListeners() {
    if (!_disposed) super.notifyListeners();
  }

  @override
  void dispose() {
    _disposed = true;
    unawaited(_stopLive());
    super.dispose();
  }
}
