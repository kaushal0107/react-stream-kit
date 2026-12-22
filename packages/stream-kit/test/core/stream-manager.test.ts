import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamError } from '../../src/core/errors';
import { syncScheduler } from '../../src/core/scheduler';
import { StreamManager, type StreamManagerOptions } from '../../src/core/stream-manager';
import type { Transport } from '../../src/core/types';
import { createManualScheduler, createMockTransport, settle, type MockTransport } from '../helpers';

const request = { url: '/stream' };

describe('StreamManager', () => {
  let mock: MockTransport;
  let clock: number;

  const create = (options: StreamManagerOptions = {}) =>
    new StreamManager({
      transport: mock.transport,
      scheduler: syncScheduler,
      random: () => 1,
      now: () => clock,
      ...options,
    });

  /** Let the manager react to whatever the mock connection just emitted. */
  const tick = async (ms = 0) => {
    await vi.advanceTimersByTimeAsync(ms);
    await settle(50);
  };

  beforeEach(() => {
    vi.useFakeTimers();
    mock = createMockTransport();
    clock = 1_000;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('basic streaming', () => {
    it('accumulates tokens and completes on a done event', async () => {
      const manager = create();
      const settled = manager.start('a', request, { input: 'hello' });
      expect(manager.getSnapshot('a')).toMatchObject({
        status: 'connecting',
        input: 'hello',
        startedAt: 1_000,
      });

      await tick();
      mock.last.token('Hel', '1');
      mock.last.token('lo', '2');
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({
        status: 'streaming',
        text: 'Hello',
        tokenCount: 2,
        lastEventId: '2',
      });

      clock = 2_000;
      mock.last.done();
      const final = await settled;
      expect(final).toMatchObject({ status: 'done', text: 'Hello', finishedAt: 2_000 });
      expect(final).toBe(manager.getSnapshot('a'));
      expect(mock.last.released).toBe(true);
    });

    it('emits typed lifecycle events in order', async () => {
      const manager = create();
      const log: string[] = [];
      manager.on('status', ({ key, status, previous }) => log.push(`${key}:${previous}>${status}`));
      manager.on('token', ({ text, id }) => log.push(`token:${text}:${String(id)}`));
      manager.on('done', ({ snapshot }) => log.push(`done:${snapshot.text}`));

      void manager.start('a', request);
      await tick();
      mock.last.token('x', '1');
      mock.last.done();
      await tick();

      expect(log).toEqual([
        'a:idle>connecting',
        'token:x:1',
        'a:connecting>streaming',
        'a:streaming>done',
        'done:x',
      ]);
    });

    it('passes the request, a signal and a null resume id to the transport', async () => {
      const manager = create();
      void manager.start('a', { url: '/x', method: 'POST', body: '{}' });
      await tick();
      expect(mock.last.context.request).toEqual({ url: '/x', method: 'POST', body: '{}' });
      expect(mock.last.context.lastEventId).toBeNull();
      expect(mock.last.context.signal.aborted).toBe(false);
    });

    it('surfaces custom events and ignores heartbeats', async () => {
      const manager = create();
      const events = vi.fn();
      manager.on('event', events);
      void manager.start('a', request);
      await tick();
      mock.last.send({ event: 'ping' });
      expect(manager.getSnapshot('a').status).toBe('connecting');
      mock.last.send({ event: 'usage', data: '{"tokens":3}' });
      await tick();
      expect(events).toHaveBeenCalledWith({ key: 'a', name: 'usage', data: '{"tokens":3}' });
      expect(manager.getSnapshot('a').status).toBe('streaming');
    });

    it('treats a transport that throws synchronously as a failed connection', async () => {
      const transport: Transport = () => {
        throw new TypeError('boom');
      };
      const manager = create({ transport, retry: false });
      const final = await manager.start('a', request);
      expect(final.status).toBe('error');
      expect(final.error?.kind).toBe('network');
    });
  });

  describe('snapshots and subscriptions', () => {
    it('returns a stable idle snapshot for unknown keys', () => {
      const manager = create();
      const idle = manager.getSnapshot('nope');
      expect(idle).toBe(manager.getSnapshot('nope'));
      expect(idle).toMatchObject({ key: 'nope', status: 'idle', text: '', runId: 0 });
      expect(Object.isFrozen(idle)).toBe(true);
    });

    it('keeps snapshots referentially stable until something changes', async () => {
      const manager = create();
      void manager.start('a', request);
      await tick();
      const before = manager.getSnapshot('a');
      expect(manager.getSnapshot('a')).toBe(before);
      mock.last.token('x');
      await tick();
      expect(manager.getSnapshot('a')).not.toBe(before);
    });

    it('notifies only the subscribers of the changed key', async () => {
      const manager = create();
      const a = vi.fn();
      const b = vi.fn();
      manager.subscribe('a', a);
      manager.subscribe('b', b);
      void manager.start('a', request);
      await tick();
      mock.last.token('x');
      await tick();
      expect(a).toHaveBeenCalled();
      expect(b).not.toHaveBeenCalled();
    });

    it('keeps streaming with no subscribers and catches up on resubscribe (remount)', async () => {
      const manager = create();
      const unsubscribe = manager.subscribe('a', vi.fn());
      void manager.start('a', request);
      await tick();
      mock.last.token('Hel', '1');
      unsubscribe(); // component unmounts mid-stream

      mock.last.token('lo', '2');
      await tick();

      const listener = vi.fn();
      manager.subscribe('a', listener); // component remounts
      expect(manager.getSnapshot('a').text).toBe('Hello');
      mock.last.token('!', '3');
      mock.last.done();
      await tick();
      expect(listener).toHaveBeenCalled();
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'done', text: 'Hello!' });
    });

    it('lists known keys and resolves waitFor', async () => {
      const manager = create();
      expect(await manager.waitFor('missing')).toMatchObject({ status: 'idle' });
      void manager.start('a', request);
      void manager.start('b', request);
      expect(manager.keys()).toEqual(['a', 'b']);
      const waiting = manager.waitFor('a');
      await tick();
      mock.connections[0]?.done();
      expect(await waiting).toMatchObject({ key: 'a', status: 'done' });
      expect(await manager.waitFor('a')).toMatchObject({ status: 'done' });
    });
  });

  describe('batching', () => {
    it('coalesces a burst of tokens into a single notification', async () => {
      const scheduler = createManualScheduler();
      const manager = create({ scheduler });
      const listener = vi.fn();
      manager.subscribe('a', listener);
      void manager.start('a', request);
      await tick();
      mock.last.token('a');
      mock.last.token('b');
      await tick();
      listener.mockClear();
      mock.last.token('c');
      await tick();

      expect(listener).not.toHaveBeenCalled();
      expect(manager.getSnapshot('a').text).toBe('a'); // first token flushed with status change
      expect(scheduler.pending).toBe(1);
      scheduler.flush();
      expect(listener).toHaveBeenCalledOnce();
      expect(manager.getSnapshot('a')).toMatchObject({ text: 'abc', tokenCount: 3 });
    });

    it('flushes buffered text synchronously with a status change', async () => {
      const scheduler = createManualScheduler();
      const manager = create({ scheduler });
      void manager.start('a', request);
      await tick();
      mock.last.token('a');
      mock.last.token('b');
      mock.last.done();
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'done', text: 'ab' });
      expect(scheduler.pending).toBe(0);
    });
  });

  describe('stop and restart', () => {
    it('stop() aborts, keeps the text, and ignores late events', async () => {
      const manager = create();
      const onAbort = vi.fn();
      manager.on('abort', onAbort);
      const settled = manager.start('a', request);
      await tick();
      mock.last.token('partial', '1');
      await tick();
      const connection = mock.last;

      clock = 5_000;
      manager.stop('a');
      expect(connection.context.signal.aborted).toBe(true);
      expect(await settled).toMatchObject({
        status: 'aborted',
        text: 'partial',
        finishedAt: 5_000,
      });
      expect(onAbort).toHaveBeenCalledOnce();

      // The mock transport ignores the signal and keeps talking.
      connection.token(' late', '2');
      connection.done();
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'aborted', text: 'partial' });
    });

    it('stop() is a no-op for idle or finished streams', async () => {
      const manager = create();
      const listener = vi.fn();
      manager.subscribe('a', listener);
      manager.stop('a');
      manager.stop('unknown');
      void manager.start('a', request);
      await tick();
      mock.last.done();
      await tick();
      listener.mockClear();
      manager.stop('a');
      expect(listener).not.toHaveBeenCalled();
      expect(manager.getSnapshot('a').status).toBe('done');
    });

    it('start() on a running key replaces it without mixing in stale tokens (regenerate)', async () => {
      const manager = create();
      const first = manager.start('a', request, { input: 'one' });
      await tick();
      const oldConnection = mock.last;
      oldConnection.token('old ', '1');
      await tick();

      const second = manager.start('a', request, { input: 'two' });
      expect(await first).toMatchObject({ status: 'aborted', text: 'old ' });
      expect(manager.getSnapshot('a')).toMatchObject({
        status: 'connecting',
        text: '',
        input: 'two',
      });
      await tick();
      const newConnection = mock.last;
      expect(newConnection).not.toBe(oldConnection);

      oldConnection.token('stale', '2'); // arrives after the restart
      newConnection.token('fresh', '1');
      newConnection.done();
      expect(await second).toMatchObject({ status: 'done', text: 'fresh', tokenCount: 1 });
      expect(manager.getSnapshot('a').runId).toBeGreaterThan((await first).runId);
    });

    it('stopAll() aborts every active stream', async () => {
      const manager = create();
      void manager.start('a', request);
      void manager.start('b', request);
      await tick();
      manager.stopAll();
      expect(manager.getSnapshot('a').status).toBe('aborted');
      expect(manager.getSnapshot('b').status).toBe('aborted');
    });
  });

  describe('reconnect and resume', () => {
    it('reconnects after a drop, resuming from the last event id', async () => {
      const manager = create({ retry: { initialDelayMs: 100, jitter: 0 } });
      const reconnects = vi.fn();
      manager.on('reconnect', reconnects);
      void manager.start('a', request);
      await tick();
      mock.last.token('Hel', '1');
      mock.last.fail(new TypeError('socket hang up'));
      await tick();

      expect(manager.getSnapshot('a')).toMatchObject({
        status: 'reconnecting',
        attempt: 1,
        reconnects: 1,
        text: 'Hel',
      });
      expect(manager.getSnapshot('a').error?.message).toBe('socket hang up');
      expect(reconnects).toHaveBeenCalledWith(
        expect.objectContaining({ key: 'a', attempt: 1, delayMs: 100 }),
      );

      await tick(99);
      expect(mock.connections).toHaveLength(1);
      await tick(1);
      expect(mock.connections).toHaveLength(2);
      expect(mock.last.context.lastEventId).toBe('1');

      mock.last.token('Hel', '1'); // server replays from the resume point
      mock.last.token('lo', '2');
      mock.last.done();
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({
        status: 'done',
        text: 'Hello',
        attempt: 0,
        reconnects: 1,
        error: null,
      });
    });

    it('treats a close without a done event as a drop', async () => {
      const manager = create({ retry: { initialDelayMs: 10, jitter: 0 } });
      void manager.start('a', request);
      await tick();
      mock.last.token('x', '1');
      mock.last.end();
      await tick();
      expect(manager.getSnapshot('a').status).toBe('reconnecting');
      expect(manager.getSnapshot('a').error?.message).toMatch(/closed before/);
    });

    it('completes on close when requireDoneEvent is false', async () => {
      const manager = create({ requireDoneEvent: false });
      const settled = manager.start('a', request);
      await tick();
      mock.last.token('x');
      mock.last.end();
      expect(await settled).toMatchObject({ status: 'done', text: 'x' });
    });

    it('backs off exponentially and gives up after maxRetries', async () => {
      const manager = create({ retry: { maxRetries: 2, initialDelayMs: 100, jitter: 0 } });
      const delays: number[] = [];
      const onError = vi.fn();
      manager.on('reconnect', ({ delayMs }) => delays.push(delayMs));
      manager.on('error', onError);
      const settled = manager.start('a', request);
      await tick();
      mock.last.fail();
      await tick(100);
      mock.last.fail();
      await tick(200);
      mock.last.fail();

      const final = await settled;
      expect(delays).toEqual([100, 200]);
      expect(final).toMatchObject({ status: 'error', attempt: 2 });
      expect(final.error).toBeInstanceOf(StreamError);
      expect(onError).toHaveBeenCalledWith(expect.objectContaining({ key: 'a' }));
    });

    it('resets the attempt counter once a reconnect makes progress', async () => {
      const manager = create({ retry: { maxRetries: 1, initialDelayMs: 10, jitter: 0 } });
      void manager.start('a', request);
      await tick();
      mock.last.fail();
      await tick(10);
      mock.last.token('a', '1');
      mock.last.fail();
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'reconnecting', attempt: 1 });
      await tick(10);
      mock.last.token('b', '2');
      mock.last.done();
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'done', text: 'ab', reconnects: 2 });
    });

    it('does not retry non-retryable HTTP errors', async () => {
      const manager = create();
      const settled = manager.start('a', request);
      await tick();
      mock.last.fail(StreamError.http(404));
      const final = await settled;
      expect(final.status).toBe('error');
      expect(final.error).toMatchObject({ kind: 'http', status: 404 });
      expect(mock.connections).toHaveLength(1);
    });

    it('retries 5xx responses', async () => {
      const manager = create({ retry: { initialDelayMs: 10, jitter: 0 } });
      void manager.start('a', request);
      await tick();
      mock.last.fail(StreamError.http(503));
      await tick(10);
      expect(mock.connections).toHaveLength(2);
    });

    it('does not retry a server-sent error event', async () => {
      const manager = create();
      const settled = manager.start('a', request);
      await tick();
      mock.last.send({ event: 'error', data: 'quota exceeded' });
      expect(await settled).toMatchObject({ status: 'error' });
      expect(manager.getSnapshot('a').error).toMatchObject({
        kind: 'server',
        message: 'quota exceeded',
        retryable: false,
      });
    });

    it('can retry a server error event when the decoder marks it retryable', async () => {
      const manager = create({
        retry: { initialDelayMs: 10, jitter: 0 },
        decode: (m) =>
          m.event === 'overloaded'
            ? { type: 'error', message: 'busy', retryable: true }
            : { type: 'token', text: m.data },
      });
      void manager.start('a', request);
      await tick();
      mock.last.send({ event: 'overloaded' });
      await tick();
      expect(manager.getSnapshot('a').status).toBe('reconnecting');
    });

    it('fails immediately when retries are disabled', async () => {
      const manager = create({ retry: false });
      const settled = manager.start('a', request);
      await tick();
      mock.last.fail();
      expect((await settled).status).toBe('error');
    });

    it('stop() during backoff cancels the pending reconnect', async () => {
      const manager = create({ retry: { initialDelayMs: 1_000, jitter: 0 } });
      void manager.start('a', request);
      await tick();
      mock.last.fail();
      await tick(500);
      manager.stop('a');
      await tick(5_000);
      expect(mock.connections).toHaveLength(1);
      expect(manager.getSnapshot('a').status).toBe('aborted');
    });

    it('resume() continues an errored stream from where it stopped', async () => {
      const manager = create({ retry: false });
      void manager.start('a', request);
      await tick();
      mock.last.token('Hel', '1');
      mock.last.fail();
      await tick();
      expect(manager.getSnapshot('a').status).toBe('error');

      const resumed = manager.resume('a');
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'reconnecting', error: null });
      await tick();
      expect(mock.last.context.lastEventId).toBe('1');
      mock.last.token('lo', '2');
      mock.last.done();
      expect(await resumed).toMatchObject({ status: 'done', text: 'Hello' });
    });

    it('resume() works after stop() and is a no-op otherwise', async () => {
      const manager = create();
      expect(await manager.resume('missing')).toMatchObject({ status: 'idle' });
      void manager.start('a', request);
      await tick();
      expect((await manager.resume('a')).status).toBe('connecting'); // active: no-op
      mock.last.token('x', '1');
      manager.stop('a');
      void manager.resume('a');
      await tick();
      expect(mock.connections).toHaveLength(2);
      mock.last.done();
      await tick();
      expect(await manager.resume('a')).toMatchObject({ status: 'done' }); // done: no-op
      expect(mock.connections).toHaveLength(2);
    });
  });

  describe('idle timeout', () => {
    it('treats a stalled connection as a drop', async () => {
      const manager = create({ idleTimeoutMs: 1_000, retry: { initialDelayMs: 10, jitter: 0 } });
      void manager.start('a', request);
      await tick();
      mock.last.token('x', '1');
      await tick(999);
      expect(manager.getSnapshot('a').status).toBe('streaming');
      await tick(1);
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'reconnecting' });
      expect(manager.getSnapshot('a').error?.kind).toBe('timeout');
      expect(mock.connections[0]?.context.signal.aborted).toBe(true);
    });

    it('is kept alive by heartbeat events', async () => {
      const manager = create({ idleTimeoutMs: 1_000 });
      void manager.start('a', request);
      await tick();
      for (let i = 0; i < 5; i++) {
        await tick(800);
        mock.last.send({ event: 'ping' });
      }
      await tick();
      expect(manager.getSnapshot('a').status).toBe('connecting');
      expect(mock.connections).toHaveLength(1);
    });

    it('reports a timeout even when the transport rejects with its own abort error', async () => {
      const transport: Transport = ({ signal }) => ({
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise((_, reject) => {
              signal.addEventListener('abort', () => {
                reject(new DOMException('aborted', 'AbortError'));
              });
            }),
        }),
      });
      const manager = create({ transport, idleTimeoutMs: 100, retry: false });
      const settled = manager.start('a', request);
      await tick(100);
      expect((await settled).error?.kind).toBe('timeout');
    });
  });

  describe('ordering', () => {
    const run = async (ids: string[], options: StreamManagerOptions = {}) => {
      const manager = create(options);
      void manager.start('a', request);
      await tick();
      for (const id of ids) mock.last.token(`[${id}]`, id);
      return manager;
    };

    it('reorders early events by sequence id', async () => {
      const manager = await run(['1', '3', '4', '2', '5']);
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ text: '[1][2][3][4][5]', lastEventId: '5' });
    });

    it('drops duplicate sequence ids', async () => {
      const manager = await run(['1', '2', '2', '1', '3']);
      await tick();
      expect(manager.getSnapshot('a').text).toBe('[1][2][3]');
    });

    it('applies events in arrival order when ordering is "arrival"', async () => {
      const manager = await run(['1', '3', '2'], { ordering: 'arrival' });
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ text: '[1][3][2]', lastEventId: '2' });
    });

    it('passes through non-numeric ids and tokens without ids', async () => {
      const manager = create();
      void manager.start('a', request);
      await tick();
      mock.last.token('a', 'evt-a');
      mock.last.token('b');
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ text: 'ab', lastEventId: 'evt-a' });
    });

    it('flushes held events in order when the stream completes with a gap', async () => {
      const manager = await run(['1', '4', '3']);
      mock.last.done();
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({
        status: 'done',
        text: '[1][3][4]',
        lastEventId: '4',
      });
    });

    it('fills a gap from the replay after a resume', async () => {
      const manager = await run(['1', '3'], { retry: { initialDelayMs: 10, jitter: 0 } });
      mock.last.fail();
      await tick(10);
      expect(mock.last.context.lastEventId).toBe('1'); // last contiguous id
      mock.last.token('[2]', '2');
      mock.last.token('[3]', '3');
      mock.last.done();
      await tick();
      expect(manager.getSnapshot('a').text).toBe('[1][2][3]');
    });

    it('gives up waiting when the reorder buffer overflows', async () => {
      const ids = ['1', ...Array.from({ length: 257 }, (_, i) => String(i + 3))];
      const manager = await run(ids);
      await tick();
      const { text } = manager.getSnapshot('a');
      expect(text.startsWith('[1][3][4]')).toBe(true);
      expect(text.endsWith('[259]')).toBe(true);
    });
  });

  describe('concurrency', () => {
    it('runs independent streams side by side', async () => {
      const manager = create();
      void manager.start('a', request);
      void manager.start('b', request);
      await tick();
      const [a, b] = mock.connections;
      a?.token('A1', '1');
      b?.token('B1', '1');
      a?.token('A2', '2');
      b?.done();
      await tick();
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'streaming', text: 'A1A2' });
      expect(manager.getSnapshot('b')).toMatchObject({ status: 'done', text: 'B1' });
    });

    it('queues streams beyond maxConcurrent and starts them as slots free up', async () => {
      const manager = create({ maxConcurrent: 2 });
      void manager.start('a', request);
      void manager.start('b', request);
      void manager.start('c', request);
      await tick();
      expect(manager.getSnapshot('c').status).toBe('queued');
      expect(mock.connections).toHaveLength(2);

      mock.connections[0]?.done();
      await tick();
      expect(mock.connections).toHaveLength(3);
      expect(manager.getSnapshot('c').status).toBe('connecting');
    });

    it('removes a queued stream from the queue when it is stopped or restarted', async () => {
      const manager = create({ maxConcurrent: 1 });
      void manager.start('a', request);
      void manager.start('b', request);
      void manager.start('c', request);
      manager.stop('b');
      void manager.start('c', { url: '/again' });
      expect(manager.getSnapshot('b').status).toBe('aborted');
      manager.stop('a');
      await tick();
      expect(mock.connections.map((c) => c.context.request.url)).toEqual(['/stream', '/again']);
    });

    it('resumes into the queue when no slot is free', async () => {
      const manager = create({ maxConcurrent: 1, retry: false });
      void manager.start('a', request);
      await tick();
      mock.last.fail();
      await tick();
      void manager.start('b', request);
      void manager.resume('a');
      expect(manager.getSnapshot('a').status).toBe('queued');
      await tick();
      mock.last.done();
      await tick();
      expect(manager.getSnapshot('a').status).toBe('reconnecting');
    });
  });

  describe('reset and dispose', () => {
    it('reset() returns a watched stream to idle and forgets an unwatched one', async () => {
      const manager = create();
      const listener = vi.fn();
      manager.subscribe('a', listener);
      void manager.start('a', request);
      void manager.start('b', request);
      await tick();
      mock.connections[0]?.token('x');
      await tick();

      manager.reset('a');
      expect(manager.getSnapshot('a')).toMatchObject({ status: 'idle', text: '', runId: 0 });
      expect(await manager.resume('a')).toMatchObject({ status: 'idle' });

      manager.reset('b');
      expect(manager.keys()).toEqual(['a']);
      manager.reset('missing');
    });

    it('dispose() aborts everything and drops state', async () => {
      const manager = create();
      const listener = vi.fn();
      manager.on('done', listener);
      const settled = manager.start('a', request);
      await tick();
      const connection = mock.last;
      manager.dispose();
      expect(connection.context.signal.aborted).toBe(true);
      expect(manager.keys()).toEqual([]);
      await expect(settled).resolves.toMatchObject({ key: 'a' });
      connection.done();
      await tick();
      expect(listener).not.toHaveBeenCalled();
    });
  });
});
