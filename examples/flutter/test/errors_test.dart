import 'dart:async';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:mozia_flutter/mozia_flutter.dart';
import 'package:mozia_tasks/src/errors.dart';

void main() {
  group('describeError', () {
    test("shows Core's code, status and field messages", () {
      final error = MoziaError(
        message: 'The given data was invalid.',
        status: 422,
        code: 'VALIDATION_ERROR',
        errors: const {
          'title': ['The title field is required.'],
        },
      );
      expect(describeError(error), 'VALIDATION_ERROR (422): The title field is required.');
    });

    test('derives a code from the status when Core sends none, and shows Retry-After', () {
      final error = MoziaError(
        message: 'Too Many Attempts.',
        status: 429,
        retryAfter: const Duration(seconds: 30),
      );
      expect(describeError(error), 'RATE_LIMIT (429): Too Many Attempts. Try again in 30 s.');
      expect(
        describeError(MoziaError(message: 'Request failed: 502', status: 502)),
        'SERVER_ERROR (502): Request failed: 502',
      );
    });

    test('names network failures, which mozia_flutter 1.0.0 lets through unchanged', () {
      expect(describeError(const SocketException('Connection refused')), startsWith('NETWORK_ERROR: '));
      expect(describeError(http.ClientException('Connection closed')), startsWith('NETWORK_ERROR: '));
    });

    test("names the app's own timeout", () {
      expect(describeError(TimeoutException('slow')), 'TIMEOUT: Mozia did not answer in time.');
    });

    test('names an answer the SDK could not decode', () {
      expect(describeError(TypeError()), startsWith('UNEXPECTED_RESPONSE: '));
      expect(describeError(const FormatException('bad')), startsWith('UNEXPECTED_RESPONSE: '));
    });

    test('falls back to the error itself', () {
      expect(describeError(StateError('odd')), 'UNEXPECTED: Bad state: odd');
    });
  });

  test('codeForStatus covers the statuses Core uses', () {
    expect(codeForStatus(401), 'UNAUTHENTICATED');
    expect(codeForStatus(403), 'FORBIDDEN');
    expect(codeForStatus(404), 'NOT_FOUND');
    expect(codeForStatus(409), 'CONFLICT');
    expect(codeForStatus(422), 'VALIDATION_ERROR');
    expect(codeForStatus(503), 'SERVER_ERROR');
    expect(codeForStatus(418), 'ERROR');
  });

  test('isUnauthenticated and isNotFound read the status or the code', () {
    expect(isUnauthenticated(MoziaError(message: 'x', status: 401)), isTrue);
    expect(isUnauthenticated(MoziaError(message: 'x', status: 0, code: 'UNAUTHENTICATED')), isTrue);
    expect(isUnauthenticated(MoziaError(message: 'x', status: 403)), isFalse);
    expect(isUnauthenticated(StateError('x')), isFalse);
    expect(isNotFound(MoziaError(message: 'x', status: 404)), isTrue);
    expect(isNotFound(MoziaError(message: 'x', status: 403)), isFalse);
  });

  test('validTitle trims and refuses a blank title', () {
    expect(validTitle('  Buy milk '), 'Buy milk');
    expect(validTitle('   '), isNull);
    expect(validTitle(''), isNull);
  });
}
