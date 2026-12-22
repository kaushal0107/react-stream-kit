import { afterEach, describe, expect, it, vi } from 'vitest';
import { computeBackoffDelay, DEFAULT_RETRY_OPTIONS } from '../../src/core/backoff';
import { createJsonDecoder, defaultDecoder } from '../../src/core/decoder';
import { Emitter } from '../../src/core/emitter';
import { isAbortError, StreamError, toStreamError } from '../../src/core/errors';
import { frameScheduler, microtaskScheduler, syncScheduler } from '../../src/core/scheduler';
import { isActiveStatus, type SSEMessage } from '../../src/core/types';

const msg = (event: string, data = ''): SSEMessage => ({
  event,
  data,
  id: undefined,
  retry: undefined,
});

describe('computeBackoffDelay', () => {
  const options = { ...DEFAULT_RETRY_OPTIONS, initialDelayMs: 100, maxDelayMs: 1000, jitter: 0 };

  it('grows exponentially and caps at maxDelayMs', () => {
    expect([1, 2, 3, 4, 5].map((n) => computeBackoffDelay(n, options))).toEqual([
      100, 200, 400, 800, 1000,
    ]);
  });

  it('applies jitter within [base * (1 - jitter), base]', () => {
    const jittered = { ...options, jitter: 0.5 };
    expect(computeBackoffDelay(1, jittered, () => 0)).toBe(50);
    expect(computeBackoffDelay(1, jittered, () => 1)).toBe(100);
  });

  it('clamps invalid jitter and attempt values', () => {
    expect(computeBackoffDelay(0, { ...options, jitter: 5 }, () => 0)).toBe(0);
    expect(computeBackoffDelay(1, { ...options, jitter: -1 })).toBe(100);
  });
});

describe('defaultDecoder', () => {
  it('maps standard events to actions', () => {
    expect(defaultDecoder(msg('message', 'a'))).toEqual({ type: 'token', text: 'a' });
    expect(defaultDecoder(msg('token', 'b'))).toEqual({ type: 'token', text: 'b' });
    expect(defaultDecoder(msg('done'))).toEqual({ type: 'done' });
    expect(defaultDecoder(msg('error', 'boom'))).toEqual({ type: 'error', message: 'boom' });
    expect(defaultDecoder(msg('error'))).toMatchObject({ type: 'error' });
    expect(defaultDecoder(msg('ping'))).toEqual({ type: 'ignore' });
    expect(defaultDecoder(msg('usage', '{"n":1}'))).toEqual({
      type: 'event',
      name: 'usage',
      data: '{"n":1}',
    });
  });
});

describe('createJsonDecoder', () => {
  const decode = createJsonDecoder((payload) => {
    const value = (payload as { text?: unknown }).text;
    return typeof value === 'string' ? value : null;
  });

  it('extracts text from JSON payloads', () => {
    expect(decode(msg('message', '{"text":"Hi"}'))).toEqual({ type: 'token', text: 'Hi' });
  });

  it('ignores payloads the picker rejects and reports malformed JSON', () => {
    expect(decode(msg('token', '{"other":1}'))).toEqual({ type: 'ignore' });
    expect(decode(msg('token', '{oops'))).toMatchObject({ type: 'error' });
  });

  it('falls back to the default decoder for control events', () => {
    expect(decode(msg('done'))).toEqual({ type: 'done' });
  });
});

describe('Emitter', () => {
  it('delivers typed payloads and supports unsubscribe and clear', () => {
    const emitter = new Emitter<{ ping: number }>();
    const listener = vi.fn();
    const off = emitter.on('ping', listener);
    emitter.emit('ping', 1);
    off();
    emitter.emit('ping', 2);
    emitter.on('ping', listener);
    emitter.clear();
    emitter.emit('ping', 3);
    expect(listener.mock.calls).toEqual([[1]]);
  });

  it('tolerates listeners that unsubscribe during emit', () => {
    const emitter = new Emitter<{ ping: null }>();
    const second = vi.fn();
    const off = emitter.on('ping', () => {
      off();
    });
    emitter.on('ping', second);
    emitter.emit('ping', null);
    expect(second).toHaveBeenCalledOnce();
  });
});

describe('StreamError', () => {
  it('derives retryability from kind and status', () => {
    expect(new StreamError('network', 'x').retryable).toBe(true);
    expect(new StreamError('timeout', 'x').retryable).toBe(true);
    expect(new StreamError('server', 'x').retryable).toBe(false);
    expect(new StreamError('protocol', 'x').retryable).toBe(false);
    expect(StreamError.http(503).retryable).toBe(true);
    expect(StreamError.http(429).retryable).toBe(true);
    expect(StreamError.http(408).retryable).toBe(true);
    expect(StreamError.http(404, 'Not Found')).toMatchObject({
      retryable: false,
      status: 404,
      message: 'Request failed with HTTP 404 Not Found',
    });
    expect(new StreamError('http', 'x').retryable).toBe(false);
    expect(new StreamError('server', 'x', { retryable: true }).retryable).toBe(true);
  });

  it('normalises unknown errors', () => {
    const cause = new TypeError('fetch failed');
    const error = toStreamError(cause);
    expect(error).toMatchObject({ kind: 'network', message: 'fetch failed', cause });
    expect(toStreamError(error)).toBe(error);
    expect(toStreamError('').message).toBe('Stream connection failed');
  });

  it('detects abort errors', () => {
    expect(isAbortError(new DOMException('x', 'AbortError'))).toBe(true);
    expect(isAbortError(new Error('x'))).toBe(false);
    expect(isAbortError(null)).toBe(false);
  });
});

describe('isActiveStatus', () => {
  it('is true only for in-flight statuses', () => {
    expect(
      ['queued', 'connecting', 'streaming', 'reconnecting'].every((s) =>
        isActiveStatus(s as never),
      ),
    ).toBe(true);
    expect(['idle', 'done', 'error', 'aborted'].some((s) => isActiveStatus(s as never))).toBe(
      false,
    );
  });
});

describe('schedulers', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('frameScheduler uses requestAnimationFrame when visible', () => {
    const raf = vi.fn<(cb: FrameRequestCallback) => number>(() => 42);
    const caf = vi.fn();
    vi.stubGlobal('requestAnimationFrame', raf);
    vi.stubGlobal('cancelAnimationFrame', caf);
    vi.stubGlobal('document', { visibilityState: 'visible' });
    const callback = vi.fn();
    const cancel = frameScheduler.schedule(callback);
    raf.mock.calls[0]?.[0](0);
    expect(callback).toHaveBeenCalledOnce();
    cancel();
    expect(caf).toHaveBeenCalledWith(42);
  });

  it('frameScheduler falls back to a slow timer in hidden tabs', () => {
    vi.useFakeTimers();
    vi.stubGlobal('requestAnimationFrame', vi.fn());
    vi.stubGlobal('document', { visibilityState: 'hidden' });
    const callback = vi.fn();
    frameScheduler.schedule(callback);
    vi.advanceTimersByTime(99);
    expect(callback).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(callback).toHaveBeenCalledOnce();
  });

  it('frameScheduler uses a frame-length timer without rAF and can be cancelled', () => {
    vi.useFakeTimers();
    const callback = vi.fn();
    frameScheduler.schedule(callback);
    vi.advanceTimersByTime(16);
    expect(callback).toHaveBeenCalledOnce();
    const cancelled = vi.fn();
    frameScheduler.schedule(cancelled)();
    vi.advanceTimersByTime(100);
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('microtaskScheduler runs after the current task unless cancelled', async () => {
    const callback = vi.fn();
    microtaskScheduler.schedule(callback);
    const cancelled = vi.fn();
    microtaskScheduler.schedule(cancelled)();
    expect(callback).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(callback).toHaveBeenCalledOnce();
    expect(cancelled).not.toHaveBeenCalled();
  });

  it('syncScheduler runs immediately', () => {
    const callback = vi.fn();
    syncScheduler.schedule(callback)();
    expect(callback).toHaveBeenCalledOnce();
  });
});
