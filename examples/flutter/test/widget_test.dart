import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:mozia_tasks/src/app.dart';
import 'package:mozia_tasks/src/config.dart';
import 'package:mozia_tasks/src/task.dart';
import 'package:mozia_tasks/src/tasks_controller.dart';

import 'memory_token_store.dart';

// Screens only: no test here sends a request. (This file also stops `flutter create` from
// adding its counter-app template test.)
const environment = MoziaEnvironment(
  serverURL: 'http://127.0.0.1:9',
  appKey: 'mz_client_test',
  appId: 1,
  tasksCollectionId: 1,
  tasksCollectionName: 'tasks',
  reverb: null,
);

void main() {
  testWidgets('an unconfigured build explains what is missing', (tester) async {
    await tester.pumpWidget(const ConfigurationErrorApp(message: 'Missing MOZIA_PUBLIC_APP_ID.'));
    expect(find.text('Missing MOZIA_PUBLIC_APP_ID.'), findsOneWidget);
  });

  testWidgets('sign-in offers log in and sign up', (tester) async {
    final controller = TasksController(environment: environment, store: MemoryTokenStore());
    await controller.restore();
    await tester.pumpWidget(MoziaTasksApp(controller: controller));

    expect(find.byKey(const Key('email')), findsOneWidget);
    expect(find.byKey(const Key('password')), findsOneWidget);
    expect(find.byKey(const Key('name')), findsNothing);
    expect(find.byKey(const Key('confirmation')), findsNothing);

    await tester.tap(find.text('Sign up'));
    await tester.pump();
    expect(find.byKey(const Key('name')), findsOneWidget);
    expect(find.byKey(const Key('confirmation')), findsOneWidget);
  });

  testWidgets('a session that could not be checked can be retried or forgotten', (tester) async {
    final store = MemoryTokenStore('a-stored-token');
    final controller = TasksController(environment: environment, store: store)
      ..phase = Phase.restoreFailed
      ..error = 'NETWORK_ERROR: Mozia could not be reached.';
    await tester.pumpWidget(MoziaTasksApp(controller: controller));

    expect(find.text('NETWORK_ERROR: Mozia could not be reached.'), findsOneWidget);
    expect(find.byKey(const Key('retry-restore')), findsOneWidget);

    await tester.tap(find.byKey(const Key('forget-session')));
    await tester.pump(); // the store is cleared
    await tester.pump(); // the sign-in form is built
    expect(store.token, isNull);
    expect(find.byKey(const Key('email')), findsOneWidget);
  });

  testWidgets('the task list shows progress, a next page and refuses a blank title', (tester) async {
    final controller = TasksController(environment: environment, store: MemoryTokenStore())
      ..phase = Phase.signedIn
      ..email = 'alice@mozia-tasks.test'
      ..tasks = const [
        Task(id: 2, title: 'Write the report', done: true),
        Task(id: 1, title: 'Buy milk', done: false),
      ]
      ..nextCursor = 'opaque-cursor';
    await tester.pumpWidget(MoziaTasksApp(controller: controller));

    expect(find.text('Signed in as alice@mozia-tasks.test'), findsOneWidget);
    // A next page exists (nextCursor is set), so the count is a lower bound: "2+".
    expect(find.text('1 of 2+ done'), findsOneWidget);
    expect(find.text('Buy milk'), findsOneWidget);
    expect(find.byKey(const Key('load-more')), findsOneWidget);

    await tester.tap(find.byKey(const Key('add-task')));
    await tester.pump();
    expect(find.text('A task needs a title.'), findsOneWidget);
  });
}
