import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncScheduler } from '../../src/core/scheduler';
import { StreamManager, type StreamManagerOptions } from '../../src/core/stream-manager';
import { createMockTransport, type MockTransport } from '../helpers';

const request = { url: '/stream' };

describe('retry budget hardening', () => {
  let mock: MockTransport;

  const create = (options: StreamManagerOptions = {}) =>
    new StreamManager({
      transport: mock.transport,
      scheduler: syncScheduler,
      random: () => 1,
      ...options,
    });

  beforeEach(() => {
    vi.useFakeTimers();
    mock = createMockTransport();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('does not reset the attempt counter when a reconnect only replays old events', async () => {
    const manager = create({ retry: { maxRetries: 2, initialDelayMs: 10, jitter: 0 } });
    void manager.start('a', request);
    await vi.advanceTimersByTimeAsync(0);
    mock.last.token('one', '1');
    mock.last.token('two', '2');
    mock.last.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.getSnapshot('a').attempt).toBe(1);

    // Each reconnect replays already-applied events, then drops again.
    for (let i = 0; i < 2; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      mock.last.token('one', '1');
      mock.last.token('two', '2');
      mock.last.fail();
      await vi.advanceTimersByTimeAsync(0);
    }

    const snapshot = manager.getSnapshot('a');
    expect(snapshot.status).toBe('error');
    expect(snapshot.text).toBe('onetwo');
    expect(mock.connections).toHaveLength(3);
  });

  it('does not count a duplicate early (buffered) event as progress', async () => {
    const manager = create({ retry: { maxRetries: 1, initialDelayMs: 10, jitter: 0 } });
    void manager.start('a', request);
    await vi.advanceTimersByTimeAsync(0);
    mock.last.token('a', '1');
    mock.last.token('c', '3'); // buffered, waiting for 2
    mock.last.fail();
    await vi.advanceTimersByTimeAsync(1000);
    mock.last.token('c', '3'); // same early event again: not progress
    mock.last.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(manager.getSnapshot('a').status).toBe('error');
  });

  it('never lets a server retry hint shorten the configured delay', async () => {
    const manager = create({ retry: { initialDelayMs: 500, maxDelayMs: 2000, jitter: 0 } });
    const delays: number[] = [];
    manager.on('reconnect', ({ delayMs }) => delays.push(delayMs));
    void manager.start('a', request);
    await vi.advanceTimersByTimeAsync(0);
    mock.last.send({ event: 'token', data: 'x', id: '1', retry: 1 });
    mock.last.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(delays).toEqual([500]);
  });

  it('lets a server retry hint lengthen the delay, capped at maxDelayMs', async () => {
    const manager = create({ retry: { initialDelayMs: 100, maxDelayMs: 2000, jitter: 0 } });
    const delays: number[] = [];
    manager.on('reconnect', ({ delayMs }) => delays.push(delayMs));
    void manager.start('a', request);
    await vi.advanceTimersByTimeAsync(0);
    mock.last.send({ event: 'token', data: 'x', id: '1', retry: 750 });
    mock.last.fail();
    await vi.advanceTimersByTimeAsync(750);
    mock.last.send({ event: 'token', data: 'y', id: '2', retry: 60_000 });
    mock.last.fail();
    await vi.advanceTimersByTimeAsync(0);
    expect(delays).toEqual([750, 2000]);
  });

  it('enforces an absolute reconnect cap per run even when progress is made', async () => {
    const manager = create({
      retry: { maxRetries: 5, maxReconnects: 3, initialDelayMs: 10, jitter: 0 },
    });
    void manager.start('a', request);
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 1; i <= 4; i++) {
      mock.last.token(`t${String(i)}`, String(i)); // genuine progress every time
      mock.last.fail();
      await vi.advanceTimersByTimeAsync(1000);
    }
    const snapshot = manager.getSnapshot('a');
    expect(snapshot.status).toBe('error');
    expect(snapshot.reconnects).toBe(3);
    expect(mock.connections).toHaveLength(4);
  });
});
