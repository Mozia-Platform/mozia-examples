import { MoziaError } from '@mozia/react-native';

import { RelayError } from './relay';

/** Core's or the relay's error, as the app shows it. */
export function describeError(error: unknown): string {
  if (error instanceof MoziaError) {
    const fields = error.errors ? Object.values(error.errors).flat().join(' ') : '';
    const status = error.status ? ` (${error.status})` : '';
    const wait = error.retryAfter !== undefined ? ` Try again in ${error.retryAfter} s.` : '';
    return `${error.code ?? 'ERROR'}${status}: ${fields || error.message}${wait}`;
  }
  if (error instanceof RelayError) {
    const status = error.status ? ` (${error.status})` : '';
    const wait = error.retryAfter !== undefined ? ` Try again in ${error.retryAfter} s.` : '';
    return `${error.code}${status}: ${error.message}${wait}`;
  }
  return `UNEXPECTED: ${error instanceof Error ? error.message : String(error)}`;
}

export const isUnauthenticated = (error: unknown): boolean =>
  (error instanceof MoziaError || error instanceof RelayError)
  && (error.status === 401 || error.code === 'UNAUTHENTICATED');
