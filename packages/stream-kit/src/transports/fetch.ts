import { createAbortError, StreamError } from '../core/errors';
import { SSEParser } from '../core/sse-parser';
import type { SSEMessage, Transport, TransportContext } from '../core/types';

export interface FetchTransportOptions {
  /** Custom fetch implementation (defaults to the global one). */
  fetch?: typeof fetch;
  /** Extra `RequestInit` fields such as `credentials`. */
  init?: Omit<RequestInit, 'method' | 'headers' | 'body' | 'signal'>;
}

/**
 * Streams Server-Sent Events over `fetch` + `ReadableStream`. Unlike
 * `EventSource`, this supports POST bodies and custom headers, and sends the
 * standard `Last-Event-ID` header when resuming.
 */
export function createFetchTransport(options: FetchTransportOptions = {}): Transport {
  return (context) => streamWithFetch(context, options);
}

async function* streamWithFetch(
  { request, lastEventId, signal }: TransportContext,
  options: FetchTransportOptions,
): AsyncGenerator<SSEMessage> {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const headers = new Headers(request.headers);
  headers.set('Accept', 'text/event-stream');
  if (lastEventId) headers.set('Last-Event-ID', lastEventId);

  let response: Response;
  try {
    response = await fetchImpl(request.url, {
      cache: 'no-store',
      ...options.init,
      method: request.method ?? (request.body === undefined ? 'GET' : 'POST'),
      headers,
      body: request.body ?? null,
      signal,
    });
  } catch (error) {
    if (signal.aborted) throw createAbortError();
    throw new StreamError('network', 'Could not connect to the stream', { cause: error });
  }

  if (!response.ok) throw StreamError.http(response.status, response.statusText);
  if (!response.body) throw new StreamError('protocol', 'The response has no body to stream');

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const parser = new SSEParser();

  try {
    for (;;) {
      let chunk: ReadableStreamReadResult<Uint8Array>;
      try {
        chunk = await reader.read();
      } catch (error) {
        if (signal.aborted) throw createAbortError();
        throw new StreamError('network', 'The stream connection was interrupted', {
          cause: error,
        });
      }
      if (chunk.done) break;
      yield* parser.feed(decoder.decode(chunk.value, { stream: true }));
    }
    yield* parser.feed(decoder.decode());
    yield* parser.end();
  } finally {
    reader.cancel().catch(() => undefined);
  }
}
