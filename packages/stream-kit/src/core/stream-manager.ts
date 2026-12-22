import { computeBackoffDelay, DEFAULT_RETRY_OPTIONS, type RetryOptions } from './backoff';
import { defaultDecoder } from './decoder';
import { Emitter } from './emitter';
import { createAbortError, isAbortError, StreamError, toStreamError } from './errors';
import { frameScheduler, type Scheduler } from './scheduler';
import { createFetchTransport } from '../transports/fetch';
import type { Decoder, StreamRequest, StreamSnapshot, StreamStatus, Transport } from './types';

export interface StreamManagerOptions {
  /** How connections are opened. Defaults to `fetch` + SSE parsing. */
  transport?: Transport;
  /** Maps raw SSE events to actions. */
  decode?: Decoder;
  /** Reconnect policy, or `false` to fail on the first error. */
  retry?: Partial<RetryOptions> | false;
  /** Controls how often buffered tokens are flushed to subscribers. */
  scheduler?: Scheduler;
  /** Treat a connection as dropped after this long without any event. 0 disables. */
  idleTimeoutMs?: number;
  /** Maximum streams connected at once; extra streams wait as `queued`. */
  maxConcurrent?: number;
  /**
   * `sequence` (default): numeric event ids are treated as sequence numbers, so
   * events replayed after a resume are dropped and early arrivals are held
   * until the gap is filled. `arrival`: apply events in the order received.
   */
  ordering?: 'sequence' | 'arrival';
  /**
   * When true (default), a connection that closes without a `done` event is
   * treated as a drop and resumed. Set false for servers that just hang up.
   */
  requireDoneEvent?: boolean;
  /** Injected for deterministic tests. */
  now?: () => number;
  random?: () => number;
}

export interface StartOptions {
  /** Stored on the snapshot, e.g. the prompt, so the stream can be regenerated. */
  input?: unknown;
}

export interface StreamManagerEvents {
  token: { key: string; text: string; id: string | null };
  status: { key: string; status: StreamStatus; previous: StreamStatus };
  reconnect: { key: string; attempt: number; delayMs: number; error: StreamError };
  event: { key: string; name: string; data: string };
  done: { key: string; snapshot: StreamSnapshot };
  error: { key: string; error: StreamError; snapshot: StreamSnapshot };
  abort: { key: string; snapshot: StreamSnapshot };
}

interface Run {
  readonly id: number;
  readonly controller: AbortController;
  readonly settled: Promise<StreamSnapshot>;
  resolve: (snapshot: StreamSnapshot) => void;
  resume: boolean;
  serverRetryMs: number | undefined;
}

interface Entry {
  readonly key: string;
  snapshot: StreamSnapshot;
  readonly listeners: Set<() => void>;
  request: StreamRequest | null;
  run: Run | null;
  pendingText: string;
  pendingTokens: number;
  cancelFlush: (() => void) | null;
  lastEventId: string | null;
  lastSeq: number | null;
  readonly reorder: Map<number, string>;
}

const MAX_REORDER_BUFFER = 256;
/** Idle snapshots are cached (for referential stability) in a bounded LRU. */
const MAX_IDLE_SNAPSHOTS = 512;
const SEQUENCE_ID = /^\d+$/;

function idleSnapshot(key: string): StreamSnapshot {
  return Object.freeze({
    key,
    status: 'idle',
    text: '',
    tokenCount: 0,
    error: null,
    attempt: 0,
    reconnects: 0,
    lastEventId: null,
    input: undefined,
    runId: 0,
    startedAt: null,
    finishedAt: null,
  });
}

function noop(): void {
  // intentionally empty
}

/**
 * Owns every stream in the app, keyed by an id you choose (for example a
 * conversation id). Streams live outside React, so components can unmount,
 * remount or switch between keys without interrupting a stream or losing text.
 */
export class StreamManager {
  private readonly entries = new Map<string, Entry>();
  /** Bounded so server rendering of many keys cannot grow memory without limit. */
  private readonly idle = new Map<string, StreamSnapshot>();
  private readonly emitter = new Emitter<StreamManagerEvents>();
  private readonly queue: Entry[] = [];
  private readonly transport: Transport;
  private readonly decode: Decoder;
  private readonly retry: RetryOptions | null;
  private readonly scheduler: Scheduler;
  private readonly idleTimeoutMs: number;
  private readonly maxConcurrent: number;
  private readonly ordering: 'sequence' | 'arrival';
  private readonly requireDoneEvent: boolean;
  private readonly now: () => number;
  private readonly random: () => number;
  private running = 0;
  private runCounter = 0;

  constructor(options: StreamManagerOptions = {}) {
    this.transport = options.transport ?? createFetchTransport();
    this.decode = options.decode ?? defaultDecoder;
    this.retry = options.retry === false ? null : { ...DEFAULT_RETRY_OPTIONS, ...options.retry };
    this.scheduler = options.scheduler ?? frameScheduler;
    this.idleTimeoutMs = options.idleTimeoutMs ?? 0;
    this.maxConcurrent = Math.max(1, options.maxConcurrent ?? Number.POSITIVE_INFINITY);
    this.ordering = options.ordering ?? 'sequence';
    this.requireDoneEvent = options.requireDoneEvent ?? true;
    this.now = options.now ?? Date.now;
    this.random = options.random ?? Math.random;
  }

  // ---------------------------------------------------------------------------
  // Reading state
  // ---------------------------------------------------------------------------

  /** Current snapshot for `key`. Referentially stable until the stream changes. */
  getSnapshot(key: string): StreamSnapshot {
    return this.entries.get(key)?.snapshot ?? this.getIdle(key);
  }

  /**
   * Snapshot to use while server rendering: always idle, never live state.
   * Served from the bounded idle cache, so it never adds per-key entries.
   */
  getServerSnapshot(key: string): StreamSnapshot {
    return this.getIdle(key);
  }

  /** Subscribe to changes of one stream. Compatible with `useSyncExternalStore`. */
  subscribe(key: string, listener: () => void): () => void {
    const entry = this.ensure(key);
    entry.listeners.add(listener);
    return () => {
      entry.listeners.delete(listener);
    };
  }

  /** Subscribe to typed lifecycle events across all streams. */
  on<K extends keyof StreamManagerEvents>(
    type: K,
    listener: (payload: StreamManagerEvents[K]) => void,
  ): () => void {
    return this.emitter.on(type, listener);
  }

  /** Keys of every stream the manager knows about. */
  keys(): string[] {
    return [...this.entries.keys()];
  }

  /** Resolves with the final snapshot once the current run settles. */
  waitFor(key: string): Promise<StreamSnapshot> {
    const entry = this.entries.get(key);
    return entry?.run ? entry.run.settled : Promise.resolve(this.getSnapshot(key));
  }

  // ---------------------------------------------------------------------------
  // Controlling streams
  // ---------------------------------------------------------------------------

  /**
   * Start a fresh stream for `key`. Any stream already running under the same
   * key is aborted first and its late events are ignored, which makes
   * "regenerate" and rapid re-submits race-free.
   *
   * Resolves (never rejects) with the final snapshot.
   */
  start(key: string, request: StreamRequest, options: StartOptions = {}): Promise<StreamSnapshot> {
    const entry = this.ensure(key);
    if (entry.run) this.stop(key);

    entry.request = request;
    entry.pendingText = '';
    entry.pendingTokens = 0;
    entry.lastEventId = null;
    entry.lastSeq = null;
    entry.reorder.clear();

    const run = this.createRun(false);
    entry.run = run;
    this.commit(
      entry,
      {
        ...idleSnapshot(key),
        status: this.hasCapacity() ? 'connecting' : 'queued',
        input: options.input,
        runId: run.id,
        startedAt: this.now(),
      },
      true,
    );
    this.schedule(entry);
    return run.settled;
  }

  /**
   * Continue a stream that errored or was stopped, keeping its text and asking
   * the server to resume after the last applied event id.
   */
  resume(key: string): Promise<StreamSnapshot> {
    const entry = this.entries.get(key);
    const status = entry?.snapshot.status;
    if (!entry?.request || (status !== 'error' && status !== 'aborted')) {
      return Promise.resolve(this.getSnapshot(key));
    }
    const run = this.createRun(true);
    entry.run = run;
    this.commit(entry, {
      status: this.hasCapacity() ? 'reconnecting' : 'queued',
      error: null,
      attempt: 0,
      runId: run.id,
      finishedAt: null,
    });
    this.schedule(entry);
    return run.settled;
  }

  /** Abort the stream for `key`, keeping the text received so far. */
  stop(key: string): void {
    const entry = this.entries.get(key);
    if (!entry?.run) return;
    const run = entry.run;
    this.cancelRun(entry);
    this.commit(entry, { status: 'aborted', attempt: 0, finishedAt: this.now() });
    run.resolve(entry.snapshot);
    this.emitter.emit('abort', { key, snapshot: entry.snapshot });
  }

  /** Abort every active stream. */
  stopAll(): void {
    for (const key of this.entries.keys()) this.stop(key);
  }

  /** Abort and forget a stream. Subscribers receive an idle snapshot. */
  reset(key: string): void {
    const entry = this.entries.get(key);
    if (!entry) return;
    this.stop(key);
    if (entry.listeners.size === 0) {
      this.entries.delete(key);
      return;
    }
    entry.request = null;
    entry.lastEventId = null;
    entry.lastSeq = null;
    entry.reorder.clear();
    this.commit(entry, idleSnapshot(key), true);
  }

  /** Abort everything and drop all state and listeners. */
  dispose(): void {
    for (const entry of this.entries.values()) {
      const run = entry.run;
      this.cancelRun(entry);
      run?.resolve(entry.snapshot);
      entry.listeners.clear();
    }
    this.entries.clear();
    this.idle.clear();
    this.queue.length = 0;
    this.emitter.clear();
  }

  // ---------------------------------------------------------------------------
  // Internals: run lifecycle
  // ---------------------------------------------------------------------------

  private ensure(key: string): Entry {
    let entry = this.entries.get(key);
    if (!entry) {
      entry = {
        key,
        snapshot: this.getIdle(key),
        listeners: new Set(),
        request: null,
        run: null,
        pendingText: '',
        pendingTokens: 0,
        cancelFlush: null,
        lastEventId: null,
        lastSeq: null,
        reorder: new Map(),
      };
      this.entries.set(key, entry);
    }
    return entry;
  }

  private getIdle(key: string): StreamSnapshot {
    let snapshot = this.idle.get(key);
    if (snapshot) {
      // Refresh recency.
      this.idle.delete(key);
    } else {
      snapshot = idleSnapshot(key);
    }
    this.idle.set(key, snapshot);
    if (this.idle.size > MAX_IDLE_SNAPSHOTS) {
      const oldest = this.idle.keys().next().value;
      if (oldest !== undefined) this.idle.delete(oldest);
    }
    return snapshot;
  }

  private createRun(resume: boolean): Run {
    let resolve: (snapshot: StreamSnapshot) => void = noop;
    const settled = new Promise<StreamSnapshot>((r) => {
      resolve = r;
    });
    return {
      id: ++this.runCounter,
      controller: new AbortController(),
      settled,
      resolve,
      resume,
      serverRetryMs: undefined,
    };
  }

  private isCurrent(entry: Entry, run: Run): boolean {
    return entry.run === run && !run.controller.signal.aborted;
  }

  /** Abort the entry's run without touching its status. */
  private cancelRun(entry: Entry): void {
    const run = entry.run;
    if (!run) return;
    entry.run = null;
    run.controller.abort();
    const queued = this.queue.indexOf(entry);
    if (queued !== -1) this.queue.splice(queued, 1);
  }

  private hasCapacity(): boolean {
    return this.running < this.maxConcurrent;
  }

  private schedule(entry: Entry): void {
    if (this.hasCapacity()) {
      this.launch(entry);
    } else {
      this.queue.push(entry);
    }
  }

  private launch(entry: Entry): void {
    const run = entry.run;
    if (!run) return;
    this.running++;
    void this.execute(entry, run).finally(() => {
      this.running--;
      this.drainQueue();
    });
  }

  private drainQueue(): void {
    while (this.running < this.maxConcurrent && this.queue.length > 0) {
      const next = this.queue.shift();
      if (next) this.launch(next);
    }
  }

  private async execute(entry: Entry, run: Run): Promise<void> {
    let attempt = 0;
    if (entry.snapshot.status === 'queued') {
      this.commit(entry, { status: run.resume ? 'reconnecting' : 'connecting' });
    }

    for (;;) {
      const progress = { made: false };
      try {
        const outcome = await this.connect(entry, run, () => {
          progress.made = true;
        });
        if (!this.isCurrent(entry, run)) return;
        if (outcome === 'done' || !this.requireDoneEvent) {
          this.complete(entry, run);
          return;
        }
        throw new StreamError('network', 'The stream closed before it completed');
      } catch (caught) {
        if (!this.isCurrent(entry, run)) return;
        const error = toStreamError(caught);
        if (progress.made) attempt = 0;
        if (
          !this.retry ||
          !error.retryable ||
          attempt >= this.retry.maxRetries ||
          entry.snapshot.reconnects >= this.retry.maxReconnects
        ) {
          this.fail(entry, run, error);
          return;
        }
        attempt++;
        // A server `retry:` hint may slow reconnects down, never speed them up.
        const policy =
          run.serverRetryMs === undefined
            ? this.retry
            : {
                ...this.retry,
                initialDelayMs: Math.min(
                  this.retry.maxDelayMs,
                  Math.max(this.retry.initialDelayMs, run.serverRetryMs),
                ),
              };
        const delayMs = computeBackoffDelay(attempt, policy, this.random);
        this.commit(entry, {
          status: 'reconnecting',
          attempt,
          reconnects: entry.snapshot.reconnects + 1,
          error,
        });
        this.emitter.emit('reconnect', { key: entry.key, attempt, delayMs, error });
        await this.sleep(delayMs, run.controller.signal);
        if (!this.isCurrent(entry, run)) return;
      }
    }
  }

  /**
   * Open one connection and pump events until it ends. Resolves with `done`
   * when the server signalled completion, `eof` when it simply closed.
   */
  private async connect(entry: Entry, run: Run, onProgress: () => void): Promise<'done' | 'eof'> {
    const request = entry.request;
    if (!request) throw new StreamError('protocol', 'No request to stream');

    const connection = new AbortController();
    const forwardAbort = () => {
      connection.abort();
    };
    run.controller.signal.addEventListener('abort', forwardAbort, { once: true });

    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const armIdleTimer = () => {
      if (this.idleTimeoutMs <= 0) return;
      clearTimeout(idleTimer);
      idleTimer = setTimeout(() => {
        connection.abort(new StreamError('timeout', 'The stream stalled with no data'));
      }, this.idleTimeoutMs);
    };
    /** The timeout error, if the idle watchdog is what aborted the connection. */
    const timeoutReason = (): StreamError | null => {
      const reason: unknown = connection.signal.reason;
      return reason instanceof StreamError ? reason : null;
    };

    // Racing every read against this promise means a transport that ignores
    // its AbortSignal can never wedge a stream.
    const aborted = new Promise<never>((_, reject) => {
      connection.signal.addEventListener(
        'abort',
        () => {
          reject(timeoutReason() ?? createAbortError());
        },
        { once: true },
      );
    });
    aborted.catch(noop);

    const iterator = this.transport({
      request,
      lastEventId: entry.lastEventId,
      signal: connection.signal,
    })[Symbol.asyncIterator]();

    try {
      armIdleTimer();
      for (;;) {
        const result = await Promise.race([iterator.next(), aborted]);
        if (result.done) return 'eof';
        if (!this.isCurrent(entry, run)) throw createAbortError();
        armIdleTimer();

        const message = result.value;
        if (message.retry !== undefined) run.serverRetryMs = message.retry;
        const action = this.decode(message);

        switch (action.type) {
          case 'token':
            // Replayed duplicates do not count as progress, so a server that
            // keeps resending old events cannot reset the retry budget.
            if (this.receiveToken(entry, action.text, message.id ?? null)) {
              onProgress();
              this.markStreaming(entry);
            }
            break;
          case 'done':
            return 'done';
          case 'error':
            throw new StreamError('server', action.message, {
              retryable: action.retryable ?? false,
            });
          case 'event':
            this.markStreaming(entry);
            this.emitter.emit('event', { key: entry.key, name: action.name, data: action.data });
            break;
          case 'ignore':
            break;
        }
      }
    } catch (error) {
      const timeout = timeoutReason();
      if (timeout && isAbortError(error)) throw timeout;
      throw error;
    } finally {
      clearTimeout(idleTimer);
      run.controller.signal.removeEventListener('abort', forwardAbort);
      connection.abort();
      try {
        Promise.resolve(iterator.return?.()).catch(noop);
      } catch {
        // A misbehaving iterator must not break cleanup.
      }
    }
  }

  private markStreaming(entry: Entry): void {
    if (entry.snapshot.status === 'streaming') return;
    this.commit(entry, { status: 'streaming', attempt: 0, error: null });
  }

  private complete(entry: Entry, run: Run): void {
    this.flushReorderBuffer(entry);
    entry.run = null;
    this.commit(entry, { status: 'done', attempt: 0, error: null, finishedAt: this.now() });
    this.emitter.emit('done', { key: entry.key, snapshot: entry.snapshot });
    run.resolve(entry.snapshot);
  }

  private fail(entry: Entry, run: Run, error: StreamError): void {
    entry.run = null;
    this.commit(entry, { status: 'error', error, finishedAt: this.now() });
    this.emitter.emit('error', { key: entry.key, error, snapshot: entry.snapshot });
    run.resolve(entry.snapshot);
  }

  private sleep(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      if (signal.aborted) {
        resolve();
        return;
      }
      const onAbort = () => {
        clearTimeout(timer);
        resolve();
      };
      const timer = setTimeout(() => {
        signal.removeEventListener('abort', onAbort);
        resolve();
      }, ms);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  }

  // ---------------------------------------------------------------------------
  // Internals: tokens, ordering and batching
  // ---------------------------------------------------------------------------

  /** Returns true when the token was applied or newly buffered (i.e. real progress). */
  private receiveToken(entry: Entry, text: string, id: string | null): boolean {
    const seq =
      this.ordering === 'sequence' && id !== null && SEQUENCE_ID.test(id) ? Number(id) : null;

    if (seq === null) {
      if (id !== null) entry.lastEventId = id;
      this.append(entry, text, id);
      return true;
    }

    if (entry.lastSeq !== null && seq <= entry.lastSeq) return false; // replayed duplicate

    if (entry.lastSeq === null || seq === entry.lastSeq + 1) {
      entry.lastSeq = seq;
      entry.lastEventId = id;
      this.append(entry, text, id);
      this.drainReorderBuffer(entry);
      return true;
    }

    // Arrived early: hold it until the gap before it is filled.
    if (entry.reorder.has(seq)) return false;
    entry.reorder.set(seq, text);
    if (entry.reorder.size > MAX_REORDER_BUFFER) this.flushReorderBuffer(entry);
    return true;
  }

  private drainReorderBuffer(entry: Entry): void {
    while (entry.lastSeq !== null) {
      const nextSeq = entry.lastSeq + 1;
      const text = entry.reorder.get(nextSeq);
      if (text === undefined) return;
      entry.reorder.delete(nextSeq);
      entry.lastSeq = nextSeq;
      entry.lastEventId = String(nextSeq);
      this.append(entry, text, entry.lastEventId);
    }
  }

  /** Give up waiting for missing events and apply what we have, in order. */
  private flushReorderBuffer(entry: Entry): void {
    if (entry.reorder.size === 0) return;
    const ordered = [...entry.reorder.entries()].sort(([a], [b]) => a - b);
    entry.reorder.clear();
    for (const [seq, text] of ordered) {
      entry.lastSeq = seq;
      entry.lastEventId = String(seq);
      this.append(entry, text, entry.lastEventId);
    }
  }

  private append(entry: Entry, text: string, id: string | null): void {
    entry.pendingText += text;
    entry.pendingTokens++;
    this.emitter.emit('token', { key: entry.key, text, id });
    if (entry.cancelFlush) return;
    const flush = { done: false };
    const cancel = this.scheduler.schedule(() => {
      flush.done = true;
      entry.cancelFlush = null;
      this.commit(entry, {});
    });
    // A synchronous scheduler has already flushed; don't keep a stale handle.
    if (!flush.done) entry.cancelFlush = cancel;
  }

  // ---------------------------------------------------------------------------
  // Internals: publishing snapshots
  // ---------------------------------------------------------------------------

  /**
   * Produce a new snapshot, folding in any buffered tokens, and notify
   * subscribers synchronously. Status changes therefore never lag behind text.
   * `reset` starts from empty text instead of appending to the previous run.
   */
  private commit(entry: Entry, patch: Partial<StreamSnapshot>, reset = false): void {
    if (entry.cancelFlush) {
      entry.cancelFlush();
      entry.cancelFlush = null;
    }
    const base = entry.snapshot;
    const text = (reset ? '' : base.text) + entry.pendingText;
    const tokenCount = (reset ? 0 : base.tokenCount) + entry.pendingTokens;
    entry.pendingText = '';
    entry.pendingTokens = 0;

    entry.snapshot = Object.freeze({
      ...base,
      ...patch,
      text,
      tokenCount,
      lastEventId: entry.lastEventId,
    });
    for (const listener of [...entry.listeners]) listener();

    const { status } = entry.snapshot;
    if (status !== base.status) {
      this.emitter.emit('status', { key: entry.key, status, previous: base.status });
    }
  }
}
