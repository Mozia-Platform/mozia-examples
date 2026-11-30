import 'package:flutter_test/flutter_test.dart';
import 'package:mozia_flutter/mozia_flutter.dart';
import 'package:mozia_tasks/src/task.dart';

MoziaRecord _record(Map<String, dynamic> data) => MoziaRecord(
      id: 5,
      appId: 1,
      collectionId: 2,
      data: data,
      createdAt: DateTime.utc(2026, 11, 29),
      updatedAt: DateTime.utc(2026, 11, 29),
    );

void main() {
  test('a read record becomes a task', () {
    expect(Task.fromRecord(_record({'title': 'Buy milk', 'done': true})),
        const Task(id: 5, title: 'Buy milk', done: true));
  });

  test('hidden or mistyped fields read as empty', () {
    expect(Task.fromRecord(_record({})), const Task(id: 5, title: '', done: false));
    expect(Task.fromRecord(_record({'title': 3, 'done': 'yes'})),
        const Task(id: 5, title: '', done: false));
  });

  test("a write receipt without data keeps what the app sent", () {
    const sent = Task(id: 5, title: 'Renamed', done: true);
    // mozia_flutter 1.0.0 decodes Core 1.1.2's receipt (no `data`) as an empty map.
    expect(Task.fromWrite(_record({}), sent), sent);
  });

  test("a write answer with the stored record uses Core's values", () {
    const sent = Task(id: 5, title: 'Renamed', done: false);
    expect(Task.fromWrite(_record({'title': 'Renamed', 'done': true}), sent),
        const Task(id: 5, title: 'Renamed', done: true));
  });

  test('copyWith changes only what it is given', () {
    const task = Task(id: 1, title: 'A', done: false);
    expect(task.copyWith(done: true), const Task(id: 1, title: 'A', done: true));
    expect(task.copyWith(title: 'B'), const Task(id: 1, title: 'B', done: false));
  });
}
