import type { Scheduler } from '../src/core/scheduler';
import type { SSEMessage, Transport, TransportContext } from '../src/core/types';

type QueueItem =
  { kind: 'message'; message: SSEMessage } | { kind: 'end' } | { kind: 'error'; error: unknown };

/** One fake server connection that the test drives by hand. */
export interface MockConnection {
  readonly context: TransportContext;
  /** True once the consumer released the iterator (break / return). */
  readonly released: boolean;
  send(message: Partial<SSEMessage>): void;
  token(text: string, id?: string): void;
  done(): void;
  /** Server closes the connection (EOF). */
  end(): void;
  /** Connection fails (network drop). */
  fail(error?: unknown): void;
}

export interface MockTransport {
  transport: Transport;
  connections: MockConnection[];
  /** The most recently opened connection. */
  readonly last: MockConnection;
}

/**
 * A transport whose connections are driven manually. It deliberately ignores
 * the AbortSignal, like a badly behaved transport would, so tests prove the
 * manager never depends on transports honouring cancellation.
 */
export function createMockTransport(): MockTransport {
  const connections: MockConnection[] = [];

  const transport: Transport = (context) => ({
    [Symbol.asyncIterator]() {
      const queue: QueueItem[] = [];
      let waiting: ((item: QueueItem) => void) | null = null;
      let released = false;

      const enqueue = (item: QueueItem) => {
        if (waiting) {
          const resolve = waiting;
          waiting = null;
          resolve(item);
        } else {
          queue.push(item);
        }
      };

      const connection: MockConnection = {
        context,
        get released() {
          return released;
        },
        send(message) {
          enqueue({
            kind: 'message',
            message: {
              event: message.event ?? 'message',
              data: message.data ?? '',
              id: message.id,
              retry: message.retry,
            },
          });
        },
        token(text, id) {
          connection.send({ event: 'token', data: text, ...(id === undefined ? {} : { id }) });
        },
        done() {
          connection.send({ event: 'done', data: '' });
        },
        end() {
          enqueue({ kind: 'end' });
        },
        fail(error = new TypeError('network down')) {
          enqueue({ kind: 'error', error });
        },
      };
      connections.push(connection);

      const toResult = (item: QueueItem): Promise<IteratorResult<SSEMessage>> => {
        if (item.kind === 'message') return Promise.resolve({ value: item.message, done: false });
        if (item.kind === 'end') return Promise.resolve({ value: undefined, done: true });
        return Promise.reject(item.error);
      };

      return {
        next() {
          const item = queue.shift();
          if (item) return toResult(item);
          return new Promise<QueueItem>((resolve) => {
            waiting = resolve;
          }).then(toResult);
        },
        return() {
          released = true;
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  });

  return {
    transport,
    connections,
    get last() {
      const connection = connections.at(-1);
      if (!connection) throw new Error('No connection has been opened yet');
      return connection;
    },
  };
}

/** A scheduler the test flushes explicitly, to observe batching. */
export function createManualScheduler(): Scheduler & { flush(): void; readonly pending: number } {
  let callbacks: Array<() => void> = [];
  return {
    schedule(callback) {
      callbacks.push(callback);
      return () => {
        callbacks = callbacks.filter((c) => c !== callback);
      };
    },
    flush() {
      const current = callbacks;
      callbacks = [];
      for (const callback of current) callback();
    },
    get pending() {
      return callbacks.length;
    },
  };
}

/** Let pending promise callbacks run. */
export async function settle(times = 10): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

/** Encode events in `text/event-stream` format. */
export function encodeSSE(
  events: Array<{ event?: string; data: string; id?: string; retry?: number }>,
): string {
  return events
    .map(({ event, data, id, retry }) => {
      const lines: string[] = [];
      if (id !== undefined) lines.push(`id: ${id}`);
      if (event !== undefined) lines.push(`event: ${event}`);
      if (retry !== undefined) lines.push(`retry: ${String(retry)}`);
      for (const line of data.split('\n')) lines.push(`data: ${line}`);
      return `${lines.join('\n')}\n\n`;
    })
    .join('');
}

/** A ReadableStream that emits the given chunks, optionally failing at the end. */
export function streamOf(
  chunks: Array<string | Uint8Array>,
  failWith?: unknown,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  let index = 0;
  return new ReadableStream<Uint8Array>({
    pull(controller) {
      const chunk = chunks[index++];
      if (chunk !== undefined) {
        controller.enqueue(typeof chunk === 'string' ? encoder.encode(chunk) : chunk);
        return;
      }
      if (failWith !== undefined) controller.error(failWith);
      else controller.close();
    },
  });
}
