/**
 * Categories of failure a stream can hit. The kind decides the default retry
 * policy: transport-level problems are retried, application-level ones are not.
 */
export type StreamErrorKind = 'network' | 'timeout' | 'http' | 'server' | 'protocol';

export interface StreamErrorOptions {
  status?: number;
  retryable?: boolean;
  cause?: unknown;
}

function defaultRetryable(kind: StreamErrorKind, status: number | undefined): boolean {
  switch (kind) {
    case 'network':
    case 'timeout':
      return true;
    case 'http':
      return status !== undefined && (status >= 500 || status === 408 || status === 429);
    case 'server':
    case 'protocol':
      return false;
  }
}

export class StreamError extends Error {
  override readonly name = 'StreamError';
  readonly kind: StreamErrorKind;
  readonly status: number | undefined;
  readonly retryable: boolean;

  constructor(kind: StreamErrorKind, message: string, options: StreamErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.kind = kind;
    this.status = options.status;
    this.retryable = options.retryable ?? defaultRetryable(kind, options.status);
  }

  static http(status: number, statusText = ''): StreamError {
    const suffix = statusText ? ` ${statusText}` : '';
    return new StreamError('http', `Request failed with HTTP ${String(status)}${suffix}`, {
      status,
    });
  }
}

export function isAbortError(error: unknown): boolean {
  return (
    typeof error === 'object' &&
    error !== null &&
    'name' in error &&
    (error as { name: unknown }).name === 'AbortError'
  );
}

export function toStreamError(error: unknown): StreamError {
  if (error instanceof StreamError) return error;
  const message = error instanceof Error ? error.message : String(error);
  return new StreamError('network', message || 'Stream connection failed', { cause: error });
}

export function createAbortError(): Error {
  const error = new Error('The stream was aborted');
  error.name = 'AbortError';
  return error;
}
