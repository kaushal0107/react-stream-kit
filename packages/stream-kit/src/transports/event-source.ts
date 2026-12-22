import { createAbortError, StreamError } from '../core/errors';
import type { SSEMessage, Transport } from '../core/types';

type EventSourceConstructor = new (
  url: string,
  init?: { withCredentials?: boolean },
) => EventSource;

export interface EventSourceTransportOptions {
  /** Custom EventSource implementation (defaults to the global one). */
  EventSource?: EventSourceConstructor;
  withCredentials?: boolean;
  /** Named events to listen for besides `message`. */
  events?: readonly string[];
  /**
   * EventSource cannot send custom headers, so the resume id is passed as a
   * query parameter. Set to `false` to disable.
   */
  lastEventIdParam?: string | false;
}

const DEFAULT_EVENTS = ['token', 'done', 'error', 'ping', 'heartbeat'];

function withParam(url: string, name: string, value: string): string {
  const hashIndex = url.indexOf('#');
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex);
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}${encodeURIComponent(name)}=${encodeURIComponent(value)}${hash}`;
}

/**
 * Streams with the browser's native `EventSource`. Its built-in reconnect is
 * disabled (the connection is closed on the first error) so the manager can
 * apply one consistent backoff and resume policy across transports.
 */
export function createEventSourceTransport(options: EventSourceTransportOptions = {}): Transport {
  const events = options.events ?? DEFAULT_EVENTS;
  const param = options.lastEventIdParam ?? 'lastEventId';

  return ({ request, lastEventId, signal }) => ({
    [Symbol.asyncIterator](): AsyncIterator<SSEMessage> {
      const Impl = options.EventSource ?? globalThis.EventSource;
      const url = lastEventId && param ? withParam(request.url, param, lastEventId) : request.url;
      const queue: SSEMessage[] = [];
      let waiting: {
        resolve: (result: IteratorResult<SSEMessage>) => void;
        reject: (error: Error) => void;
      } | null = null;
      let failure: Error | null = null;
      let closed = false;

      const source = new Impl(url, { withCredentials: options.withCredentials ?? false });

      const push = (message: SSEMessage) => {
        if (closed) return;
        if (waiting) {
          const pending = waiting;
          waiting = null;
          pending.resolve({ value: message, done: false });
        } else {
          queue.push(message);
        }
      };

      const close = () => {
        if (closed) return;
        closed = true;
        source.close();
        signal.removeEventListener('abort', onAbort);
      };

      const fail = (error: Error) => {
        if (closed) return;
        failure = error;
        close();
        if (waiting) {
          const pending = waiting;
          waiting = null;
          pending.reject(error);
        }
      };

      const onMessage = (event: Event) => {
        const message = event as MessageEvent<unknown>;
        push({
          event: event.type,
          data: typeof message.data === 'string' ? message.data : String(message.data),
          id: message.lastEventId || undefined,
          retry: undefined,
        });
      };

      const onError = (event: Event) => {
        // A server-sent `event: error` carries data; a connection error does not.
        if ('data' in event && typeof (event as MessageEvent).data === 'string') {
          onMessage(event);
          return;
        }
        fail(new StreamError('network', 'The EventSource connection was lost'));
      };

      const onAbort = () => {
        fail(createAbortError());
      };

      source.addEventListener('message', onMessage);
      for (const name of events) {
        source.addEventListener(name, name === 'error' ? onError : onMessage);
      }
      if (!events.includes('error')) source.addEventListener('error', onError);

      if (signal.aborted) onAbort();
      else signal.addEventListener('abort', onAbort);

      return {
        next() {
          const message = queue.shift();
          if (message) return Promise.resolve({ value: message, done: false });
          if (failure !== null) return Promise.reject(failure);
          if (closed) return Promise.resolve({ value: undefined, done: true });
          return new Promise((resolve, reject) => {
            waiting = { resolve, reject };
          });
        },
        return() {
          close();
          if (waiting) {
            const pending = waiting;
            waiting = null;
            pending.resolve({ value: undefined, done: true });
          }
          return Promise.resolve({ value: undefined, done: true });
        },
      };
    },
  });
}
