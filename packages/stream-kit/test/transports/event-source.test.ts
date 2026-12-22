import { afterEach, describe, expect, it, vi } from 'vitest';
import type { SSEMessage, TransportContext } from '../../src/core/types';
import { createEventSourceTransport } from '../../src/transports/event-source';

class MockEventSource extends EventTarget {
  static instances: MockEventSource[] = [];
  readonly url: string;
  readonly withCredentials: boolean;
  closed = false;

  constructor(url: string, init?: { withCredentials?: boolean }) {
    super();
    this.url = url;
    this.withCredentials = init?.withCredentials ?? false;
    MockEventSource.instances.push(this);
  }

  close() {
    this.closed = true;
  }

  message(type: string, data: string, lastEventId = '') {
    this.dispatchEvent(new MessageEvent(type, { data, lastEventId }));
  }

  connectionError() {
    this.dispatchEvent(new Event('error'));
  }

  static get last(): MockEventSource {
    const instance = MockEventSource.instances.at(-1);
    if (!instance) throw new Error('no EventSource');
    return instance;
  }
}

const ES = MockEventSource as unknown as new (url: string) => EventSource;

const context = (overrides: Partial<TransportContext> = {}): TransportContext => ({
  request: { url: '/events?room=1#top' },
  lastEventId: null,
  signal: new AbortController().signal,
  ...overrides,
});

describe('createEventSourceTransport', () => {
  afterEach(() => {
    MockEventSource.instances = [];
    vi.unstubAllGlobals();
  });

  it('yields message and named events, including ones queued before next()', async () => {
    const iterator = createEventSourceTransport({ EventSource: ES })(context())[
      Symbol.asyncIterator
    ]();
    MockEventSource.last.message('message', 'queued', '1');
    expect(await iterator.next()).toEqual({
      value: { event: 'message', data: 'queued', id: '1', retry: undefined },
      done: false,
    });

    const pending = iterator.next();
    MockEventSource.last.message('token', 'live', '2');
    expect((await pending).value).toMatchObject({ event: 'token', data: 'live', id: '2' });

    MockEventSource.last.message('done', '');
    expect((await iterator.next()).value).toMatchObject({ event: 'done', id: undefined });
  });

  it('passes the resume id as a query parameter, preserving the hash', () => {
    const iterable = createEventSourceTransport({ EventSource: ES, withCredentials: true })(
      context({ lastEventId: '9' }),
    );
    iterable[Symbol.asyncIterator]();
    expect(MockEventSource.last.url).toBe('/events?room=1&lastEventId=9#top');
    expect(MockEventSource.last.withCredentials).toBe(true);

    createEventSourceTransport({ EventSource: ES, lastEventIdParam: 'since' })(
      context({ lastEventId: '9', request: { url: '/e' } }),
    )[Symbol.asyncIterator]();
    expect(MockEventSource.last.url).toBe('/e?since=9');

    createEventSourceTransport({ EventSource: ES, lastEventIdParam: false })(
      context({ lastEventId: '9', request: { url: '/e' } }),
    )[Symbol.asyncIterator]();
    expect(MockEventSource.last.url).toBe('/e');
  });

  it('delivers a server-sent error event as a message', async () => {
    const iterator = createEventSourceTransport({ EventSource: ES })(context())[
      Symbol.asyncIterator
    ]();
    MockEventSource.last.message('error', 'quota');
    expect((await iterator.next()).value).toMatchObject({ event: 'error', data: 'quota' });
  });

  it('closes and rejects on a connection error, disabling native reconnect', async () => {
    const iterator = createEventSourceTransport({ EventSource: ES })(context())[
      Symbol.asyncIterator
    ]();
    const pending = iterator.next();
    MockEventSource.last.connectionError();
    await expect(pending).rejects.toMatchObject({ kind: 'network' });
    expect(MockEventSource.last.closed).toBe(true);
    await expect(iterator.next()).rejects.toMatchObject({ kind: 'network' });
    MockEventSource.last.message('message', 'ignored');
  });

  it('listens for connection errors even when "error" is not in the event list', async () => {
    const iterator = createEventSourceTransport({ EventSource: ES, events: ['token'] })(context())[
      Symbol.asyncIterator
    ]();
    MockEventSource.last.connectionError();
    await expect(iterator.next()).rejects.toMatchObject({ kind: 'network' });
  });

  it('rejects with an AbortError when the signal aborts, including pre-aborted signals', async () => {
    const controller = new AbortController();
    const iterator = createEventSourceTransport({ EventSource: ES })(
      context({ signal: controller.signal }),
    )[Symbol.asyncIterator]();
    const pending = iterator.next();
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: 'AbortError' });
    expect(MockEventSource.last.closed).toBe(true);

    const aborted = AbortSignal.abort();
    const second = createEventSourceTransport({ EventSource: ES })(context({ signal: aborted }))[
      Symbol.asyncIterator
    ]();
    await expect(second.next()).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('closes the source when the consumer returns and settles a pending read', async () => {
    const iterator = createEventSourceTransport({ EventSource: ES })(context())[
      Symbol.asyncIterator
    ]();
    const pending = iterator.next();
    await iterator.return?.();
    expect(await pending).toEqual({ value: undefined, done: true });
    expect(MockEventSource.last.closed).toBe(true);
    expect(await iterator.next()).toEqual({ value: undefined, done: true });
    await iterator.return?.();
  });

  it('stringifies non-string data and uses the global EventSource by default', async () => {
    vi.stubGlobal('EventSource', MockEventSource);
    const messages: SSEMessage[] = [];
    const iterator = createEventSourceTransport()(context())[Symbol.asyncIterator]();
    MockEventSource.last.dispatchEvent(new MessageEvent('message', { data: 42 }));
    const result = await iterator.next();
    if (!result.done) messages.push(result.value);
    expect(messages[0]?.data).toBe('42');
  });
});
