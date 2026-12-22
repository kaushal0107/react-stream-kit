import type { StreamError } from './errors';

/**
 * Lifecycle of a single keyed stream.
 *
 * idle -> queued? -> connecting -> streaming -> done
 *                        |             |
 *                        +--> reconnecting --+--> streaming
 *                                             +--> error
 * Any active state can move to `aborted` via `stop()`.
 */
export type StreamStatus =
  'idle' | 'queued' | 'connecting' | 'streaming' | 'reconnecting' | 'done' | 'error' | 'aborted';

const ACTIVE_STATUSES: ReadonlySet<StreamStatus> = new Set([
  'queued',
  'connecting',
  'streaming',
  'reconnecting',
]);

/** True while the stream is waiting, connecting, receiving or retrying. */
export function isActiveStatus(status: StreamStatus): boolean {
  return ACTIVE_STATUSES.has(status);
}

/** One dispatched Server-Sent Event. */
export interface SSEMessage {
  /** Event name; `message` when the server did not set one. */
  event: string;
  data: string;
  /** Last event id in effect when this event was dispatched. */
  id: string | undefined;
  /** Most recent `retry:` hint from the server, in milliseconds. */
  retry: number | undefined;
}

/** Describes how to open (and re-open) a stream. Must be replayable. */
export interface StreamRequest {
  url: string;
  method?: 'GET' | 'POST';
  headers?: Record<string, string>;
  /** Sent again on every reconnect, so it has to be a plain string. */
  body?: string;
}

export interface TransportContext {
  request: StreamRequest;
  /** Id of the last event applied to the UI; send it so the server can resume. */
  lastEventId: string | null;
  signal: AbortSignal;
}

/**
 * A transport opens one connection and yields parsed events until the server
 * closes it. It throws on failure. Reconnecting is the manager's job.
 */
export type Transport = (context: TransportContext) => AsyncIterable<SSEMessage>;

/** What the manager should do with an incoming event. */
export type StreamAction =
  | { type: 'token'; text: string }
  | { type: 'done' }
  | { type: 'error'; message: string; retryable?: boolean }
  | { type: 'event'; name: string; data: string }
  | { type: 'ignore' };

export type Decoder = (message: SSEMessage) => StreamAction;

/** Immutable view of a stream. A new object is produced for every change. */
export interface StreamSnapshot {
  readonly key: string;
  readonly status: StreamStatus;
  /** All text received so far, in order. */
  readonly text: string;
  readonly tokenCount: number;
  readonly error: StreamError | null;
  /** Consecutive failed attempts in the current outage (0 when healthy). */
  readonly attempt: number;
  /** Total reconnects performed during this run. */
  readonly reconnects: number;
  readonly lastEventId: string | null;
  /** Arbitrary input the stream was started with (e.g. the prompt). */
  readonly input: unknown;
  /** Increments on every `start()`; lets consumers detect a fresh run. */
  readonly runId: number;
  readonly startedAt: number | null;
  readonly finishedAt: number | null;
}
