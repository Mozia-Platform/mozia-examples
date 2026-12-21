import 'package:flutter_test/flutter_test.dart';
import 'package:mozia_tasks/src/config.dart';
import 'package:mozia_tasks/src/task.dart';
import 'package:mozia_tasks/src/tasks_controller.dart';

import 'memory_token_store.dart';

// Nothing here reaches a server: these paths stop before the first request. The journey
// against a real Core is the manual acceptance in the README.
const environment = MoziaEnvironment(
  serverURL: 'http://127.0.0.1:9',
  appKey: 'mz_client_test',
  appId: 1,
  tasksCollectionId: 1,
  tasksCollectionName: 'tasks',
  reverb: null,
);

void main() {
  test('with no stored session, restore goes straight to sign-in', () async {
    final controller = TasksController(environment: environment, store: MemoryTokenStore());
    await controller.restore();
    expect(controller.phase, Phase.signedOut);
    expect(controller.error, isNull);
  });

  test('a blank title is refused before anything is sent', () async {
    final controller = TasksController(environment: environment, store: MemoryTokenStore());
    expect(await controller.add('   '), isFalse);
    expect(controller.error, 'A task needs a title.');
    expect(controller.busy, isFalse);

    const task = Task(id: 1, title: 'A', done: false);
    controller.dismissError();
    expect(await controller.rename(task, ''), isFalse);
    expect(controller.error, 'A task needs a title.');
  });

  test('forgetting a session clears the stored token', () async {
    final store = MemoryTokenStore('a-stored-token');
    final controller = TasksController(environment: environment, store: store);
    await controller.forgetSession();
    expect(store.token, isNull);
    expect(controller.phase, Phase.signedOut);
  });

  test('logout without a session does nothing', () async {
    final store = MemoryTokenStore();
    final controller = TasksController(environment: environment, store: store);
    await controller.logout();
    expect(controller.phase, Phase.restoring);
    expect(controller.busy, isFalse);
  });
}
