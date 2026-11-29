import { MoziaError } from '@mozia/react-native';

import { describeError, isNotFound, isUnauthenticated, validTitle } from '../src/errors';

test("shows Core's code, status and field messages", () => {
  const error = new MoziaError('Validation failed.', 422, 'VALIDATION_ERROR', {
    'data.title': ['The title field is required.'],
  });
  expect(describeError(error)).toBe('VALIDATION_ERROR (422): The title field is required.');
});

test('shows the wait from Retry-After on RATE_LIMIT', () => {
  const error = new MoziaError('Too Many Attempts.', 429, 'RATE_LIMIT', undefined, 30);
  expect(describeError(error)).toBe('RATE_LIMIT (429): Too Many Attempts. Try again in 30 s.');
});

test("shows the SDK's network error, which has no status", () => {
  const error = new MoziaError('Network request failed', 0, 'NETWORK_ERROR');
  expect(describeError(error)).toBe('NETWORK_ERROR: Network request failed');
});

test('falls back to the error itself', () => {
  expect(describeError(new Error('odd'))).toBe('UNEXPECTED: odd');
  expect(describeError('odd')).toBe('UNEXPECTED: odd');
});

test('recognises 401 and 404 by status or code', () => {
  expect(isUnauthenticated(new MoziaError('x', 401))).toBe(true);
  expect(isUnauthenticated(new MoziaError('x', 0, 'UNAUTHENTICATED'))).toBe(true);
  expect(isUnauthenticated(new MoziaError('x', 403, 'FORBIDDEN'))).toBe(false);
  expect(isUnauthenticated(new Error('x'))).toBe(false);
  expect(isNotFound(new MoziaError('x', 404))).toBe(true);
  expect(isNotFound(new MoziaError('x', 403))).toBe(false);
});

test('trims titles and refuses blank ones', () => {
  expect(validTitle('  Buy milk ')).toBe('Buy milk');
  expect(validTitle('   ')).toBeNull();
});
