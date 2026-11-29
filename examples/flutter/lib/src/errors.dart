import 'dart:async';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:mozia_flutter/mozia_flutter.dart';

/// A short, readable description of any error a Mozia call can end with: Core's code and
/// status, or a code the app derives where mozia_flutter 1.0.0 gives none.
String describeError(Object error) {
  if (error is MoziaError) {
    final fields = (error.errors ?? const <String, List<String>>{})
        .values
        .expand((messages) => messages)
        .join(' ');
    final status = error.status > 0 ? ' (${error.status})' : '';
    // mozia_flutter takes the code from Core's body only; a proxy's 429 or 502 has none.
    final code = error.code ?? codeForStatus(error.status);
    final retry = error.retryAfter;
    final wait = retry == null ? '' : ' Try again in ${retry.inSeconds} s.';
    return '$code$status: ${fields.isEmpty ? error.message : fields}$wait';
  }
  // The SDK has no request timeout; the app adds one (TasksController.timeout).
  if (error is TimeoutException) {
    return 'TIMEOUT: Mozia did not answer in time.';
  }
  // mozia_flutter 1.0.0 lets the platform's network exceptions through unchanged.
  if (error is http.ClientException || error is IOException) {
    return 'NETWORK_ERROR: Mozia could not be reached. Check the connection and the server URL.';
  }
  // A 2xx the SDK could not decode. mozia_flutter 1.0.0 casts a record's `data` to a map, and
  // Core returns a JSON list in documented cases (every field hidden, keys 0..n-1). The Tasks
  // schema never produces those shapes.
  // TODO(mozia_flutter 1.0.1): drop the TypeError case; 1.0.1 normalises a list `data`.
  if (error is TypeError || error is FormatException) {
    return 'UNEXPECTED_RESPONSE: the app could not read Mozia\'s answer.';
  }
  return 'UNEXPECTED: $error';
}

/// The code Core uses for [status], for errors that arrive without one.
String codeForStatus(int status) {
  switch (status) {
    case 401:
      return 'UNAUTHENTICATED';
    case 403:
      return 'FORBIDDEN';
    case 404:
      return 'NOT_FOUND';
    case 409:
      return 'CONFLICT';
    case 422:
      return 'VALIDATION_ERROR';
    case 429:
      return 'RATE_LIMIT';
    default:
      return status >= 500 ? 'SERVER_ERROR' : 'ERROR';
  }
}

bool isUnauthenticated(Object error) =>
    error is MoziaError && (error.status == 401 || error.code == 'UNAUTHENTICATED');

bool isNotFound(Object error) =>
    error is MoziaError && (error.status == 404 || error.code == 'NOT_FOUND');

/// The title to store, or null when there is none. Mozia Core rejects a MISSING required
/// field with 422 but stores an empty string as null, so the app checks the title itself.
String? validTitle(String raw) {
  final title = raw.trim();
  return title.isEmpty ? null : title;
}
