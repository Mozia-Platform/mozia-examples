import { MoziaError } from '@mozia/react-native';

/** Mozia Core's error, as the app shows it. */
export function describeError(error: unknown): string {
  if (error instanceof MoziaError) {
    const fields = error.errors ? Object.values(error.errors).flat().join(' ') : '';
    const status = error.status ? ` (${error.status})` : '';
    const wait = error.retryAfter !== undefined ? ` Try again in ${error.retryAfter} s.` : '';
    return `${error.code ?? 'ERROR'}${status}: ${fields || error.message}${wait}`;
  }
  return `UNEXPECTED: ${error instanceof Error ? error.message : String(error)}`;
}

export const isUnauthenticated = (error: unknown): boolean =>
  error instanceof MoziaError && (error.status === 401 || error.code === 'UNAUTHENTICATED');
