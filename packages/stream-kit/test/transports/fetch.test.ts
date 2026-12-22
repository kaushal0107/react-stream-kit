import { describe, expect, it, vi } from 'vitest';
import { StreamError } from '../../src/core/errors';
import type { SSEMessage, TransportContext } from '../../src/core/types';
import { createFetchTransport } from '../../src/transports/fetch';
import { encodeSSE, streamOf } from '../helpers';

const context = (overrides: Partial<TransportContext> = {}): TransportContext => ({
  request: { url: 'https://api.test/stream' },
  lastEventId: null,
  signal: new AbortController().signal,
  ...overrides,
});

async function collect(iterable: AsyncIterable<SSEMessage>): Promise<SSEMessage[]> {
  const out: SSEMessage[] = [];
  for await (const message of iterable) out.push(message);
  return out;
}

const okResponse = (body: ReadableStream<Uint8Array> | null) =>
  new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });

describe('createFetchTransport', () => {
  it('streams parsed events from a chunked body', async () => {
    const body = encodeSSE([
      { id: '1', event: 'token', data: 'Hel' },
      { id: '2', event: 'token', data: 'lo' },
      { event: 'done', data: '' },
    ]);
    const chunks = [body.slice(0, 7), body.slice(7, 30), body.slice(30)];
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(okResponse(streamOf(chunks))),
    );
    const messages = await collect(createFetchTransport({ fetch })(context()));
    expect(messages.map((m) => [m.event, m.data, m.id])).toEqual([
      ['token', 'Hel', '1'],
      ['token', 'lo', '2'],
      ['done', '', '2'],
    ]);
  });

  it('decodes multi-byte characters split across chunks', async () => {
    const bytes = new TextEncoder().encode('data: héllo 👋\n\n');
    const chunks = [bytes.slice(0, 8), bytes.slice(8, 15), bytes.slice(15)];
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(okResponse(streamOf(chunks))),
    );
    const [message] = await collect(createFetchTransport({ fetch })(context()));
    expect(message?.data).toBe('héllo 👋');
  });

  it('sends Accept and Last-Event-ID headers and uses GET by default', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(okResponse(streamOf([]))));
    await collect(
      createFetchTransport({ fetch, init: { credentials: 'include' } })(
        context({ lastEventId: '41', request: { url: '/s', headers: { 'X-Trace': 't' } } }),
      ),
    );
    const [url, init] = fetch.mock.calls[0] ?? [];
    const headers = new Headers(init?.headers);
    expect(url).toBe('/s');
    expect(init?.method).toBe('GET');
    expect(init?.credentials).toBe('include');
    expect(init?.cache).toBe('no-store');
    expect(headers.get('Accept')).toBe('text/event-stream');
    expect(headers.get('Last-Event-ID')).toBe('41');
    expect(headers.get('X-Trace')).toBe('t');
  });

  it('POSTs a body when one is provided', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(okResponse(streamOf([]))));
    await collect(
      createFetchTransport({ fetch })(context({ request: { url: '/s', body: '{"q":1}' } })),
    );
    expect(fetch.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', body: '{"q":1}' });
  });

  it('throws a typed HTTP error for non-2xx responses', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(new Response('nope', { status: 503, statusText: 'Service Unavailable' })),
    );
    const error = await collect(createFetchTransport({ fetch })(context())).catch(
      (e: unknown) => e,
    );
    expect(error).toBeInstanceOf(StreamError);
    expect(error).toMatchObject({ kind: 'http', status: 503, retryable: true });
  });

  it('throws a protocol error when there is no body', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(okResponse(null)));
    await expect(collect(createFetchTransport({ fetch })(context()))).rejects.toMatchObject({
      kind: 'protocol',
    });
  });

  it('wraps connection failures as retryable network errors', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.reject(new TypeError('fetch failed')),
    );
    await expect(collect(createFetchTransport({ fetch })(context()))).rejects.toMatchObject({
      kind: 'network',
      retryable: true,
    });
  });

  it('wraps a mid-stream read failure as a network error', async () => {
    const fetch = vi.fn<typeof globalThis.fetch>(() =>
      Promise.resolve(okResponse(streamOf(['data: a\n\n'], new Error('reset')))),
    );
    const seen: string[] = [];
    const error = await (async () => {
      for await (const m of createFetchTransport({ fetch })(context())) seen.push(m.data);
    })().catch((e: unknown) => e);
    expect(seen).toEqual(['a']);
    expect(error).toMatchObject({
      kind: 'network',
      message: 'The stream connection was interrupted',
    });
  });

  it('throws an AbortError when aborted during connect or read', async () => {
    const controller = new AbortController();
    const fetch = vi.fn<typeof globalThis.fetch>(() => {
      controller.abort();
      return Promise.reject(new Error('aborted'));
    });
    await expect(
      collect(createFetchTransport({ fetch })(context({ signal: controller.signal }))),
    ).rejects.toMatchObject({ name: 'AbortError' });

    const readController = new AbortController();
    const failingBody = new ReadableStream<Uint8Array>({
      pull() {
        readController.abort();
        throw new Error('aborted');
      },
    });
    const fetch2 = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(okResponse(failingBody)));
    await expect(
      collect(createFetchTransport({ fetch: fetch2 })(context({ signal: readController.signal }))),
    ).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('cancels the body when the consumer stops early', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: a\n\ndata: b\n\n'));
      },
      cancel,
    });
    const fetch = vi.fn<typeof globalThis.fetch>(() => Promise.resolve(okResponse(body)));
    for await (const message of createFetchTransport({ fetch })(context())) {
      expect(message.data).toBe('a');
      break;
    }
    expect(cancel).toHaveBeenCalled();
  });

  it('uses the global fetch by default', async () => {
    const spy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(okResponse(streamOf(['data: g\n\n'])));
    const messages = await collect(createFetchTransport()(context()));
    expect(spy).toHaveBeenCalledOnce();
    expect(messages[0]?.data).toBe('g');
  });
});
