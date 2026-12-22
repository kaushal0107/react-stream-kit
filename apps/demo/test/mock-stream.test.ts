import { parseSSE } from 'react-stream-kit';
import { describe, expect, it } from 'vitest';
import { GET } from '@/app/api/stream/route';
import { createRandom, responseFor, tokenize } from '@/lib/canned';
import { createMockStream } from '@/lib/mock-stream';
import { formatEvent } from '@/lib/sse';

const instant = () => Promise.resolve();

async function readAll(stream: ReadableStream<Uint8Array>) {
  return parseSSE(await new Response(stream).text());
}

function stream(options: Partial<Parameters<typeof createMockStream>[0]> = {}) {
  return createMockStream({
    prompt: 'haiku',
    lastEventId: null,
    drop: false,
    delayMs: 0,
    signal: new AbortController().signal,
    sleep: instant,
    ...options,
  });
}

describe('canned content', () => {
  it('picks responses by keyword and falls back deterministically', () => {
    expect(responseFor('Write a HAIKU')).toMatch(/^Reconnecting quietly/);
    expect(responseFor('anything else')).toBe(responseFor('  Anything else '));
  });

  it('tokenizes with whitespace attached to the following word', () => {
    expect(tokenize('Hello  big\nworld')).toEqual(['Hello', '  big', '\nworld']);
    expect(tokenize('')).toEqual([]);
  });

  it('produces repeatable jitter for a seed', () => {
    const a = createRandom('x');
    const b = createRandom('x');
    expect([a(), a(), a()]).toEqual([b(), b(), b()]);
  });

  it('encodes multi-line data as several data lines', () => {
    expect(formatEvent({ id: '1', event: 'token', data: 'a\nb' })).toBe(
      'id: 1\nevent: token\ndata: a\ndata: b\n\n',
    );
  });
});

describe('createMockStream', () => {
  const tokens = tokenize(responseFor('haiku'));

  it('streams every token with sequential ids, then done', async () => {
    const events = await readAll(stream());
    expect(events.at(-1)?.event).toBe('done');
    const tokenEvents = events.filter((e) => e.event === 'token');
    expect(tokenEvents.map((e) => e.data).join('')).toBe(tokens.join(''));
    expect(tokenEvents.map((e) => e.id)).toEqual(tokens.map((_, i) => String(i)));
  });

  it('resumes after Last-Event-ID', async () => {
    const events = await readAll(stream({ lastEventId: '9' }));
    expect(events[0]?.id).toBe('10');
  });

  it('ignores a malformed Last-Event-ID', async () => {
    const events = await readAll(stream({ lastEventId: 'nope' }));
    expect(events[0]?.id).toBe('0');
  });

  it('drops part-way on the first attempt only', async () => {
    const dropped = await readAll(stream({ drop: true }));
    expect(dropped.some((e) => e.event === 'done')).toBe(false);
    expect(dropped.length).toBeGreaterThan(0);
    expect(dropped.length).toBeLessThan(tokens.length);

    const resumed = await readAll(stream({ drop: true, lastEventId: dropped.at(-1)?.id ?? null }));
    expect(resumed.at(-1)?.event).toBe('done');
    expect([...dropped, ...resumed].filter((e) => e.event === 'token')).toHaveLength(tokens.length);
  });

  it('stops producing when the client aborts', async () => {
    const controller = new AbortController();
    let sleeps = 0;
    const body = stream({
      delayMs: 10,
      signal: controller.signal,
      sleep: () => {
        sleeps++;
        if (sleeps === 3) controller.abort();
        return Promise.resolve();
      },
    });
    const events = await readAll(body);
    expect(events.length).toBeLessThan(5);
    expect(events.some((e) => e.event === 'done')).toBe(false);
  });
});

describe('GET /api/stream', () => {
  it('responds with an SSE stream that honours Last-Event-ID', async () => {
    const response = GET(
      new Request('http://localhost/api/stream?prompt=haiku&speed=fast', {
        headers: { 'Last-Event-ID': '5' },
      }),
    );
    expect(response.headers.get('Content-Type')).toMatch(/^text\/event-stream/);
    expect(response.headers.get('Cache-Control')).toContain('no-cache');
    const events = parseSSE(await response.text());
    expect(events[0]?.id).toBe('6');
    expect(events.at(-1)?.event).toBe('done');
  });

  it('accepts the resume id as a query parameter for EventSource clients', async () => {
    const response = GET(
      new Request('http://localhost/api/stream?prompt=haiku&speed=fast&lastEventId=2'),
    );
    expect(parseSSE(await response.text())[0]?.id).toBe('3');
  });
});
