import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncScheduler } from '../../src/core/scheduler';
import { StreamManager } from '../../src/core/stream-manager';
import { createFetchTransport } from '../../src/transports/fetch';
import { encodeSSE, settle, streamOf } from '../helpers';

/**
 * A tiny in-memory SSE "server" behind a mocked fetch. It honours
 * Last-Event-ID and can drop the connection after N tokens.
 */
function createServer(tokens: string[], { dropAfter }: { dropAfter?: number[] } = {}) {
  const drops = [...(dropAfter ?? [])];
  const requests: Array<{ lastEventId: string | null }> = [];
  const fetch = vi.fn<typeof globalThis.fetch>((_url, init) => {
    const lastEventId = new Headers(init?.headers).get('Last-Event-ID');
    requests.push({ lastEventId });
    const from = lastEventId === null ? 0 : Number(lastEventId) + 1;
    const dropAt = drops.shift();
    const end = dropAt === undefined ? tokens.length : Math.min(tokens.length, dropAt);
    const events = tokens.slice(from, end).map((data, i) => ({
      id: String(from + i),
      event: 'token',
      data,
    }));
    const finished = end === tokens.length;
    const body = encodeSSE(finished ? [...events, { event: 'done', data: '' }] : events);
    // Split into small chunks to exercise incremental parsing.
    const chunks = body.match(/[\s\S]{1,9}/g) ?? [];
    return Promise.resolve(
      new Response(streamOf(chunks, finished ? undefined : new TypeError('connection reset'))),
    );
  });
  return { fetch, requests };
}

describe('StreamManager + fetch transport', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('streams a full response over HTTP', async () => {
    const { fetch } = createServer(['Hello', ', ', 'world']);
    const manager = new StreamManager({
      transport: createFetchTransport({ fetch }),
      scheduler: syncScheduler,
    });
    const final = await manager.start('c1', { url: '/api/stream' });
    expect(final).toMatchObject({ status: 'done', text: 'Hello, world', tokenCount: 3 });
  });

  it('survives two drops, resuming with Last-Event-ID and never duplicating text', async () => {
    const tokens = 'The quick brown fox jumps over the lazy dog'.split(/(?= )/);
    const { fetch, requests } = createServer(tokens, { dropAfter: [3, 6] });
    const manager = new StreamManager({
      transport: createFetchTransport({ fetch }),
      scheduler: syncScheduler,
      retry: { initialDelayMs: 100, jitter: 0 },
    });

    const settled = manager.start('c1', { url: '/api/stream' });
    for (let i = 0; i < 10; i++) {
      await vi.advanceTimersByTimeAsync(100);
      await settle(20);
    }
    const final = await settled;

    expect(final.text).toBe(tokens.join(''));
    expect(final).toMatchObject({ status: 'done', reconnects: 2 });
    expect(requests.map((r) => r.lastEventId)).toEqual([null, '2', '5']);
  });
});
