import 'package:flutter/foundation.dart';
import 'package:mozia_flutter/mozia_flutter.dart';

/// One task as the app shows it.
@immutable
class Task {
  const Task({required this.id, required this.title, required this.done});

  /// A task read from Core. Fields the caller cannot see are shown as empty.
  factory Task.fromRecord(MoziaRecord record) => Task(
        id: record.id,
        title: _string(record.data['title']) ?? '',
        done: _bool(record.data['done']) ?? false,
      );

  /// The task after a write that sent [sent].
  ///
  /// Core answers a write with the stored record when the caller can read it. Otherwise it
  /// answers with a receipt that has no `data` (Core 1.1.2), which mozia_flutter 1.0.0 turns
  /// into an empty map. A field missing from the answer therefore keeps the value the app
  /// sent instead of being blanked.
  // TODO(mozia_flutter 1.1.0): check the SDK's `record.readable` instead of inferring a receipt
  // from missing fields.
  factory Task.fromWrite(MoziaRecord record, Task sent) => Task(
        id: record.id,
        title: _string(record.data['title']) ?? sent.title,
        done: _bool(record.data['done']) ?? sent.done,
      );

  final int id;
  final String title;
  final bool done;

  Task copyWith({String? title, bool? done}) =>
      Task(id: id, title: title ?? this.title, done: done ?? this.done);

  static String? _string(Object? value) => value is String ? value : null;
  static bool? _bool(Object? value) => value is bool ? value : null;

  @override
  bool operator ==(Object other) =>
      other is Task && other.id == id && other.title == title && other.done == done;

  @override
  int get hashCode => Object.hash(id, title, done);

  @override
  String toString() => 'Task($id, $title, done: $done)';
}
