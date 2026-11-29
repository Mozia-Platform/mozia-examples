import 'dart:async';
import 'dart:io';

import 'package:flutter/foundation.dart';
import 'package:flutter/material.dart';

import 'src/app.dart';
import 'src/config.dart';
import 'src/session_store.dart';
import 'src/tasks_controller.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  final MoziaEnvironment environment;
  try {
    environment = MoziaEnvironment.parse(
      MoziaEnvironment.compiledValues,
      android: Platform.isAndroid,
      release: kReleaseMode,
    );
  } on ConfigurationError catch (e) {
    runApp(ConfigurationErrorApp(message: e.message));
    return;
  }
  final controller = TasksController(environment: environment, store: SecureTokenStore());
  unawaited(controller.restore());
  runApp(MoziaTasksApp(controller: controller));
}
