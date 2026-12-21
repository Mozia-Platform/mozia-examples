import { MoziaError } from '@mozia/react-native';

/**
 * A short, readable description of any error a Mozia call can end with. @mozia/js (under
 * @mozia/react-native) already turns network failures into NETWORK_ERROR and slow answers into
 * TIMEOUT, and derives a code from the HTTP status when Core sends none.
 */
export function describeError(error: unknown): string {
  if (error instanceof MoziaError) {
    const fields = error.errors ? Object.values(error.errors).flat().join(' ') : '';
    const status = error.status ? ` (${error.status})` : '';
    // RATE_LIMIT (429) carries Retry-After; the SDK never retries on its own.
    const wait = error.retryAfter !== undefined ? ` Try again in ${error.retryAfter} s.` : '';
    return `${error.code ?? 'ERROR'}${status}: ${fields || error.message}${wait}`;
  }
  return `UNEXPECTED: ${error instanceof Error ? error.message : String(error)}`;
}

export const isUnauthenticated = (error: unknown): boolean =>
  error instanceof MoziaError && (error.status === 401 || error.code === 'UNAUTHENTICATED');

export const isNotFound = (error: unknown): boolean =>
  error instanceof MoziaError && (error.status === 404 || error.code === 'NOT_FOUND');

/**
 * The title to store, or null when there is none. Mozia Core rejects a MISSING required field
 * with 422 but stores an empty string as null, so the app checks the title itself.
 */
export function validTitle(raw: string): string | null {
  const title = raw.trim();
  return title ? title : null;
}
