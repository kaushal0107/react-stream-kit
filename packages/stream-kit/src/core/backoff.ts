export interface RetryOptions {
  /** Reconnect attempts per outage before giving up. Progress resets the count. */
  maxRetries: number;
  initialDelayMs: number;
  maxDelayMs: number;
  factor: number;
  /** Fraction (0..1) of each delay that is randomised to avoid reconnect storms. */
  jitter: number;
  /**
   * Hard cap on reconnects over the whole life of one run, regardless of
   * progress, so a flapping or hostile server cannot keep a stream alive forever.
   */
  maxReconnects: number;
}

export const DEFAULT_RETRY_OPTIONS: Readonly<RetryOptions> = Object.freeze({
  maxRetries: 5,
  initialDelayMs: 500,
  maxDelayMs: 10_000,
  factor: 2,
  jitter: 0.5,
  maxReconnects: 50,
});

/**
 * Exponential backoff with partial jitter. `attempt` is 1-based.
 * With jitter 0.5 and a 1000ms base, the delay lands in [500, 1000].
 */
export function computeBackoffDelay(
  attempt: number,
  options: RetryOptions,
  random: () => number = Math.random,
): number {
  const exponent = Math.max(0, attempt - 1);
  const base = Math.min(options.maxDelayMs, options.initialDelayMs * options.factor ** exponent);
  const jitter = Math.min(1, Math.max(0, options.jitter));
  return Math.round(base * (1 - jitter) + base * jitter * random());
}
