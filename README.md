# react-stream-kit

[![CI](https://github.com/kaushal0107/react-stream-kit/actions/workflows/ci.yml/badge.svg)](https://github.com/kaushal0107/react-stream-kit/actions/workflows/ci.yml)

**Resilient real-time token streaming for React.** Streams are keyed by id and live outside
the component tree. They keep going when a component unmounts or the user switches
conversations, and they resume where they left off after a network drop.

It works with Server-Sent Events over `fetch` or `EventSource`, has no runtime dependencies
(React is an optional peer), and fits any UI that renders text as it arrives: chat and
assistant-style interfaces, log tails, live transcripts or build output.

![Demo: switching conversations mid-stream, then recovering from a dropped connection](docs/demo.gif)

---

## Contents

- [Why naive streaming UIs break](#why-naive-streaming-uis-break)
- [Features](#features)
- [Quick start](#quick-start)
- [API reference](#api-reference)
- [Server contract](#server-contract)
- [Server rendering](#server-rendering)
- [Architecture](#architecture)
- [The demo app](#the-demo-app)
- [Development and tests](#development-and-tests)
- [Roadmap](#roadmap)

## Why naive streaming UIs break

The usual first version keeps the stream inside a component:

```tsx
useEffect(() => {
  const source = new EventSource(`/api/chat/${id}`);
  source.onmessage = (e) => setText((t) => t + e.data);
  return () => source.close();
}, [id]);
```

It works in the happy path and breaks in production:

| Situation                         | What goes wrong                                                                                                                                 |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------- |
| **User switches conversation**    | The effect cleanup closes the connection, so the half-written answer is lost. Without cleanup, tokens land in the wrong conversation.           |
| **Component remounts**            | Route changes, Suspense, StrictMode or a `key` change reset local state. The text so far disappears.                                            |
| **Network drops mid-response**    | `EventSource` retries with its own fixed policy. `fetch` streams just stop. Nobody sends the resume position, so text is duplicated or missing. |
| **Fast streams**                  | A `setState` for every token means hundreds of renders a second, and the main thread falls behind.                                              |
| **Stop, then regenerate quickly** | Tokens from the old request arrive after the new one starts and get mixed in.                                                                   |
| **Several streams at once**       | Shared state, racing callbacks and the browser's per-origin connection limit.                                                                   |

`react-stream-kit` moves stream ownership into a small `StreamManager`. Components only
_subscribe_ to a stream by key, so unmounting removes a subscription and leaves the stream
running.

## Features

- **Keyed streams that outlive components.** Unmount, remount or switch keys mid-stream
  without losing a token.
- **Stop, regenerate and resume.** `stop()` keeps partial text. `start()` on a running key
  aborts the old run, and its late events are ignored. `resume()` continues from the last
  applied event.
- **Reconnect with backoff.** Exponential backoff with jitter. Drops, stalls (idle
  timeout), 5xx, 408 and 429 are retried. 4xx and server-sent `error` events are not. The
  `Last-Event-ID` header is sent on every reconnect.
- **Exactly-once text.** Numeric event ids act as sequence numbers: replayed duplicates are
  dropped, and early arrivals wait until the gap is filled.
- **Hardened retry budget.** Replays don't count as progress, a server `retry:` hint can
  only lengthen the backoff, and `maxReconnects` caps the reconnects for one run.
- **Back-pressure friendly.** Tokens are buffered and flushed at most once per animation
  frame, with a slow timer in hidden tabs. Status changes flush immediately, so text never
  lags behind status.
- **Concurrent streams.** Fully independent per key, with an optional `maxConcurrent` queue.
- **Typed throughout.** Typed snapshots, typed lifecycle events (`token`, `status`,
  `reconnect`, `done`, `error`, `abort`, custom `event`) and typed errors (`StreamError.kind`).
- **React 19 ready.** Built on `useSyncExternalStore`, with no side effects during render.
  Safe under StrictMode, Suspense and server rendering.
- **Small and tree-shakeable.** ESM-only, `sideEffects: false`, zero runtime
  dependencies. The full core is about 5.3 kB and the React bindings about 1.0 kB,
  minified and gzipped (measured with esbuild + `gzip -9`).

## Quick start

> The package isn't published to npm yet. Until it is, use it from this repository: the
> demo app consumes it as a workspace package.

**1. Mount a provider** high in the tree so streams outlive the screens that show them.

```tsx
// app/providers.tsx
'use client';
import { StreamProvider } from 'react-stream-kit/react';

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <StreamProvider options={{ retry: { maxRetries: 4 }, idleTimeoutMs: 10_000 }}>
      {children}
    </StreamProvider>
  );
}
```

**2. Use a conversation stream** anywhere below it.

```tsx
'use client';
import { useConversationStream } from 'react-stream-kit/react';

export function Thread({ conversationId }: { conversationId: string }) {
  const { text, status, isActive, send, stop, regenerate, resume } = useConversationStream(
    conversationId,
    { request: (prompt: string) => ({ url: `/api/chat?prompt=${encodeURIComponent(prompt)}` }) },
  );

  return (
    <>
      <div aria-live="polite" aria-busy={isActive}>
        {text}
      </div>
      {status === 'reconnecting' && <p>Connection lost, reconnecting…</p>}
      {isActive ? (
        <button onClick={stop}>Stop</button>
      ) : (
        <button onClick={() => void regenerate()}>Regenerate</button>
      )}
      {status === 'error' && <button onClick={() => void resume()}>Retry</button>}
      <button onClick={() => void send('Hello')}>Send</button>
    </>
  );
}
```

Render `<Thread key={id} conversationId={id} />` and switch `id` freely. Each conversation
keeps streaming in the background, and switching back shows everything received so far.

## API reference

### `new StreamManager(options?)`

Framework-agnostic. Import it from `react-stream-kit`.

| Option             | Default                  | Description                                                                                         |
| ------------------ | ------------------------ | --------------------------------------------------------------------------------------------------- |
| `transport`        | `createFetchTransport()` | How connections are opened. See [Transports](#transports).                                          |
| `decode`           | `defaultDecoder`         | Maps SSE events to actions (`token`, `done`, `error`, custom `event`, `ignore`).                    |
| `retry`            | see below                | `Partial<RetryOptions>`, or `false` to fail on the first error.                                     |
| `scheduler`        | `frameScheduler`         | Controls when buffered tokens are flushed: `frameScheduler`, `microtaskScheduler`, `syncScheduler`. |
| `idleTimeoutMs`    | `0` (off)                | Treat a connection as dropped after this long with no events (heartbeats count).                    |
| `maxConcurrent`    | `Infinity`               | Streams beyond this wait with status `queued`.                                                      |
| `ordering`         | `'sequence'`             | `'sequence'` dedupes and reorders by numeric ids. `'arrival'` applies events as received.           |
| `requireDoneEvent` | `true`                   | When `true`, a connection that closes without `done` counts as a drop and is resumed.               |

`RetryOptions` defaults: `{ maxRetries: 5, initialDelayMs: 500, maxDelayMs: 10_000, factor: 2, jitter: 0.5, maxReconnects: 50 }`.
`maxRetries` counts consecutive failures in one outage. `maxReconnects` caps reconnects
for the whole run.

| Method                           | Description                                                                                           |
| -------------------------------- | ----------------------------------------------------------------------------------------------------- |
| `start(key, request, { input })` | Start a fresh stream, aborting any run under `key`. Resolves (never rejects) with the final snapshot. |
| `stop(key)` / `stopAll()`        | Abort and keep the text (`status: 'aborted'`).                                                        |
| `resume(key)`                    | Continue an `error`ed or `aborted` stream from its last event id.                                     |
| `reset(key)`                     | Abort and forget. Subscribers see an idle snapshot.                                                   |
| `getSnapshot(key)`               | Immutable snapshot. The reference stays stable until something changes.                               |
| `subscribe(key, listener)`       | Change notifications, compatible with `useSyncExternalStore`.                                         |
| `on(event, listener)`            | Typed events: `token`, `status`, `reconnect`, `event`, `done`, `error`, `abort`.                      |
| `waitFor(key)`                   | Promise for the current run's final snapshot.                                                         |
| `keys()` / `dispose()`           | List known keys, or tear everything down.                                                             |

`StreamRequest` is `{ url, method?, headers?, body? }`. `body` is a string because it is
sent again on every reconnect.

### `StreamSnapshot`

```ts
interface StreamSnapshot {
  key: string;
  status:
    'idle' | 'queued' | 'connecting' | 'streaming' | 'reconnecting' | 'done' | 'error' | 'aborted';
  text: string; // everything received, in order
  tokenCount: number;
  error: StreamError | null; // kind: 'network' | 'timeout' | 'http' | 'server' | 'protocol'
  attempt: number; // consecutive failed attempts in the current outage
  reconnects: number; // total reconnects in this run
  lastEventId: string | null;
  input: unknown; // what you passed to start(), e.g. the prompt
  runId: number; // increments on every start()
  startedAt: number | null;
  finishedAt: number | null;
}
```

### React hooks (`react-stream-kit/react`)

| Hook                                         | Use it for                                                                                                                |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------- |
| `useStream(key, { abortOnUnmount? })`        | Snapshot plus `isActive`, `start`, `stop`, `resume`, `reset`. Re-renders at most once per frame while tokens arrive.      |
| `useConversationStream(id, { request })`     | Chat-shaped wrapper: `send(input)`, `regenerate()` (replays the stored input), `stop()`, `resume()`, typed `input`.       |
| `useStreamSelector(key, selector, isEqual?)` | Subscribe to a slice, for example `s => s.status` for a sidebar badge, without re-rendering on every token.               |
| `useStreamEvent(type, handler)`              | Typed manager events for the component's lifetime, such as screen-reader announcements when a background stream finishes. |
| `StreamProvider` / `useStreamManager()`      | Scope a manager to a subtree. Without a provider, a lazily created browser-wide default is used.                          |

`abortOnUnmount` is off by default on purpose. Keeping streams alive across unmounts is
the main reason this library exists.

### Transports

```ts
import { createEventSourceTransport, createFetchTransport, StreamManager } from 'react-stream-kit';

// fetch + ReadableStream (default): supports POST bodies and headers, sends Last-Event-ID.
new StreamManager({ transport: createFetchTransport({ init: { credentials: 'include' } }) });

// Native EventSource: GET only. The resume id goes in a query parameter, and the
// built-in reconnect is disabled so one retry policy applies to every transport.
new StreamManager({ transport: createEventSourceTransport({ lastEventIdParam: 'lastEventId' }) });
```

A transport is a function `({ request, lastEventId, signal }) => AsyncIterable<SSEMessage>`,
so WebSockets or test doubles are a few lines each. The manager races every read against
cancellation, so even a transport that ignores its `AbortSignal` cannot hang a stream.

### Decoders

```ts
import { createJsonDecoder } from 'react-stream-kit';

// Server sends `data: {"delta":"Hel"}`
const decode = createJsonDecoder((payload) => (payload as { delta?: string }).delta ?? null);
```

### Lifecycle events

```ts
manager.on('reconnect', ({ key, attempt, delayMs, error }) =>
  log(key, attempt, delayMs, error.kind),
);
manager.on('done', ({ key, snapshot }) => persist(key, snapshot.text));
manager.on('event', ({ name, data }) => name === 'usage' && track(JSON.parse(data)));
```

## Server contract

Any SSE endpoint works. To get exactly-once resume, the server should:

1. Give each token an increasing numeric `id:` (for example, its index).
2. Use `event: token` (or plain `message`) for text, and finish with `event: done`.
3. On reconnect, read the `Last-Event-ID` header (or the query parameter for
   `EventSource`) and continue from the next id.

```text
id: 0
event: token
data: Hello

id: 1
event: token
data:  world

event: done
data:
```

The demo's [route handler](apps/demo/app/api/stream/route.ts) and
[mock stream](apps/demo/lib/mock-stream.ts) are a complete working example.

## Server rendering

Hooks read `getServerSnapshot()` during server rendering, which always returns an idle
snapshot, so live state never leaks into HTML. Two safeguards keep this safe at scale:

- **No cross-request state.** On the server, `getDefaultStreamManager()` returns a new
  throwaway manager on every call instead of a module-level singleton, so nothing can be
  shared between requests. Mount a `StreamProvider` (in a `'use client'` file) for real use.
- **Bounded memory.** Idle snapshots, including those served to server renders, are
  cached in an LRU capped at 512 keys. Rendering many distinct keys can't grow memory
  without limit.

The React entry ships with a `'use client'` directive, so it can be imported from Next.js
App Router layouts.

## Architecture

```mermaid
flowchart LR
  subgraph Server
    API["SSE endpoint<br/>(honours Last-Event-ID)"]
  end

  subgraph Core["react-stream-kit (framework-agnostic)"]
    T["Transport<br/>fetch | EventSource"] --> P["SSEParser<br/>(incremental, spec-compliant)"]
    P --> D["Decoder<br/>token / done / error / event"]
    D --> M["StreamManager<br/>keyed entries · retry/backoff<br/>dedupe + reorder · idle watchdog"]
    M --> B["Token buffer"]
    B -- "once per frame" --> S[("Immutable snapshots<br/>per key")]
    M -- "status change: flush now" --> S
    M --> E(["Typed events"])
  end

  subgraph React["react-stream-kit/react"]
    H["useStream · useConversationStream<br/>useStreamSelector · useStreamEvent"]
  end

  API <-- "HTTP stream<br/>reconnect + Last-Event-ID" --> T
  S -- "useSyncExternalStore" --> H
  E --> H
  H -- "start · stop · resume" --> M
```

Design decisions:

- **Ownership outside React.** Components subscribe; they never own a connection. That
  one decision fixes remounts, conversation switching and StrictMode double effects.
- **Runs, not requests.** Every `start()` creates a run with its own `AbortController`.
  Late events from an old run fail an identity check and are dropped, which makes
  regenerate race-free.
- **Batching without lag.** Text is buffered per frame, but each status change flushes
  first, so the UI never shows `done` with text missing.
- **One retry policy.** Reconnecting belongs to the manager, not the transport.
  `EventSource`'s own reconnect is disabled to avoid two competing policies.

```text
packages/stream-kit/
  src/core/         StreamManager, SSE parser, backoff, scheduler, decoder, errors, types
  src/transports/   fetch and EventSource transports
  src/react/        provider and hooks
  test/             Vitest suites (node + jsdom)
apps/demo/          Next.js 16 App Router demo, mock SSE route, Playwright e2e
docs/               screenshots and GIF, captured from the running demo
```

## The demo app

A chat-style UI backed by a local mock route handler. It streams canned text with jitter
and uses **no external APIs or keys**. Use it to:

- switch conversations mid-stream (the thread component is keyed and fully unmounts)
- stop with <kbd>Esc</kbd>, then **Continue** (resume) or **Regenerate**
- turn on **Simulate network drop** and watch the client reconnect and resume with no
  duplicated words
- **Stream all four at once** to run concurrent streams, with live status in the sidebar

| Concurrent streams (light)                                       | Recovering from a drop (dark)                                    |
| ---------------------------------------------------------------- | ---------------------------------------------------------------- |
| ![Four concurrent streams](docs/screenshot-concurrent-light.png) | ![Reconnecting after a drop](docs/screenshot-reconnect-dark.png) |

<img src="docs/screenshot-mobile.png" alt="Mobile layout after recovering from a drop" width="300" />

Accessibility: streamed text sits in an `aria-live="polite"` region marked `aria-busy`
while streaming. Background completions and failures are announced through a status
region. Conversations support arrow-key and Home/End navigation, <kbd>/</kbd> focuses the
composer, and every status has a text label as well as a colour. The demo also has dark
mode, a responsive layout and support for reduced motion.

```bash
pnpm install
pnpm dev            # builds the library, then starts http://localhost:3000
```

The mock endpoint is `GET /api/stream?prompt=…&drop=1&speed=fast|normal|slow`.

## Development and tests

Requirements: Node 22.12+ (CI uses the version in `.nvmrc`) and pnpm 11.

```bash
pnpm install
pnpm build:lib        # build the library first; the demo consumes its dist output
pnpm lint             # ESLint (type-aware typescript-eslint, React Hooks, Next.js rules)
pnpm typecheck        # tsc across the workspace
pnpm test             # Vitest: library + demo unit tests
pnpm test:coverage    # library tests with enforced coverage thresholds
pnpm build            # library + production demo build
pnpm e2e              # Playwright against `next start` (run `pnpm build` first)
pnpm media            # re-capture docs/ screenshots and GIF (needs ffmpeg for the GIF)
```

What the tests cover:

- **Core (Vitest, fake timers, mocked `ReadableStream`, `fetch` and `EventSource`).** SSE
  parsing edge cases (CRLF split across chunks, BOM, multi-line data, id persistence),
  remount and resubscribe, abort with a transport that ignores its signal, regenerate
  races, reconnect with backoff and `Last-Event-ID`, retry budgets, idle timeouts,
  out-of-order and duplicate events, concurrency limits and queueing, and an end-to-end
  resume against an in-memory SSE server.
- **React (Testing Library, jsdom).** Every hook, including remount, key switching,
  StrictMode, Suspense, selector re-render counts and server rendering.
- **Demo.** Unit tests for the mock server, and Playwright e2e for switching mid-stream,
  stop/continue/regenerate, drop recovery without duplicated text, concurrency and
  keyboard/ARIA behaviour.

CI (`.github/workflows/ci.yml`) runs format check, lint, typecheck, tests with coverage
thresholds and the production build, then runs Playwright in Chromium against the built
app.

## Roadmap

- [ ] Publish `react-stream-kit` to npm with provenance via Changesets
- [ ] Persist and rehydrate snapshots (e.g. `sessionStorage`) across full page reloads
- [ ] WebSocket transport
- [ ] Optional structured message parts (tool calls, citations) alongside plain text
- [ ] Devtools panel showing live streams, reconnects and timings
- [ ] Bundle-size check in CI

## Contributing

Issues and pull requests are welcome. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

[MIT](LICENSE) © 2026 Kaushal Mishra
