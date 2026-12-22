// @vitest-environment jsdom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react';
import { StrictMode, Suspense, use, useState, type ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncScheduler } from '../../src/core/scheduler';
import { StreamManager } from '../../src/core/stream-manager';
import type { StreamSnapshot } from '../../src/core/types';
import { getDefaultStreamManager, StreamProvider, useStreamManager } from '../../src/react/context';
import { useConversationStream } from '../../src/react/use-conversation-stream';
import { useStream } from '../../src/react/use-stream';
import { useStreamEvent } from '../../src/react/use-stream-event';
import { useStreamSelector } from '../../src/react/use-stream-selector';
import { createMockTransport, settle, type MockTransport } from '../helpers';

let mock: MockTransport;
let manager: StreamManager;

const wrapper = ({ children }: { children: ReactNode }) => (
  <StreamProvider manager={manager}>{children}</StreamProvider>
);

/** Flush transport promises and React updates. */
const flush = () =>
  act(async () => {
    await settle(30);
  });

beforeEach(() => {
  mock = createMockTransport();
  manager = new StreamManager({ transport: mock.transport, scheduler: syncScheduler });
});

afterEach(() => {
  cleanup();
  manager.dispose();
});

function Message({ id }: { id: string }) {
  const { text, status } = useStream(id);
  return (
    <p data-testid={`msg-${id}`} data-status={status}>
      {text}
    </p>
  );
}

describe('StreamProvider / useStreamManager', () => {
  it('provides the given manager', () => {
    const { result } = renderHook(() => useStreamManager(), { wrapper });
    expect(result.current).toBe(manager);
  });

  it('creates one manager per provider when none is given', () => {
    const { result, rerender } = renderHook(() => useStreamManager(), {
      wrapper: ({ children }) => (
        <StreamProvider options={{ maxConcurrent: 1 }}>{children}</StreamProvider>
      ),
    });
    const first = result.current;
    rerender();
    expect(result.current).toBe(first);
    expect(first).not.toBe(manager);
  });

  it('falls back to a browser-wide default manager', () => {
    const { result } = renderHook(() => useStreamManager());
    expect(result.current).toBe(getDefaultStreamManager());
  });
});

describe('useStream', () => {
  it('renders streamed text and status', async () => {
    const { result } = renderHook(() => useStream('a'), { wrapper });
    expect(result.current).toMatchObject({ status: 'idle', text: '', isActive: false });

    act(() => {
      void result.current.start({ url: '/s' }, { input: 'hi' });
    });
    expect(result.current).toMatchObject({ status: 'connecting', isActive: true, input: 'hi' });

    await flush();
    act(() => {
      mock.last.token('Hello', '1');
    });
    await flush();
    expect(result.current).toMatchObject({ status: 'streaming', text: 'Hello' });

    act(() => {
      mock.last.done();
    });
    await flush();
    expect(result.current).toMatchObject({ status: 'done', isActive: false });
  });

  it('exposes stop, resume and reset', async () => {
    const { result } = renderHook(() => useStream('a'), { wrapper });
    act(() => {
      void result.current.start({ url: '/s' });
    });
    await flush();
    act(() => {
      mock.last.token('x', '1');
    });
    await flush();
    act(() => {
      result.current.stop();
    });
    expect(result.current.status).toBe('aborted');

    act(() => {
      void result.current.resume();
    });
    await flush();
    expect(mock.last.context.lastEventId).toBe('1');

    act(() => {
      result.current.reset();
    });
    expect(result.current).toMatchObject({ status: 'idle', text: '' });
  });

  it('keeps streaming across unmount and shows accumulated text on remount', async () => {
    void manager.start('a', { url: '/s' });
    await flush();
    const first = render(<Message id="a" />, { wrapper });
    act(() => {
      mock.last.token('Hel', '1');
    });
    await flush();
    first.unmount();

    act(() => {
      mock.last.token('lo', '2');
    });
    await flush();

    render(<Message id="a" />, { wrapper });
    expect(screen.getByTestId('msg-a').textContent).toBe('Hello');
    expect(mock.last.context.signal.aborted).toBe(false);
  });

  it('follows the key when switching conversations mid-stream', async () => {
    void manager.start('a', { url: '/a' });
    void manager.start('b', { url: '/b' });
    await flush();
    const [connA, connB] = mock.connections;

    function Switcher() {
      const [id, setId] = useState('a');
      return (
        <>
          <button
            type="button"
            onClick={() => {
              setId((current) => (current === 'a' ? 'b' : 'a'));
            }}
          >
            switch
          </button>
          <Message id={id} key={id} />
        </>
      );
    }

    render(<Switcher />, { wrapper });
    act(() => {
      connA?.token('A1', '1');
      connB?.token('B1', '1');
    });
    await flush();
    expect(screen.getByTestId('msg-a').textContent).toBe('A1');

    act(() => {
      screen.getByRole('button').click();
    });
    expect(screen.getByTestId('msg-b').textContent).toBe('B1');

    act(() => {
      connA?.token('A2', '2'); // keeps going while hidden
    });
    await flush();
    act(() => {
      screen.getByRole('button').click();
    });
    expect(screen.getByTestId('msg-a').textContent).toBe('A1A2');
  });

  it('aborts on unmount only when asked to', async () => {
    void manager.start('a', { url: '/s' });
    void manager.start('b', { url: '/s' });
    const keep = renderHook(() => useStream('a'), { wrapper });
    const abort = renderHook(() => useStream('b', { abortOnUnmount: true }), { wrapper });
    keep.unmount();
    abort.unmount();
    expect(manager.getSnapshot('a').status).toBe('connecting');
    expect(manager.getSnapshot('b').status).toBe('aborted');
  });

  it('accepts an explicit manager over the context one', () => {
    const other = new StreamManager({ transport: mock.transport });
    const { result } = renderHook(() => useStream('a', { manager: other }), { wrapper });
    act(() => {
      void result.current.start({ url: '/s' });
    });
    expect(other.getSnapshot('a').status).toBe('connecting');
    expect(manager.getSnapshot('a').status).toBe('idle');
    other.dispose();
  });

  it('is StrictMode-safe: double effects neither start nor stop streams', async () => {
    void manager.start('a', { url: '/s' });
    render(
      <StrictMode>
        <StreamProvider manager={manager}>
          <Message id="a" />
        </StreamProvider>
      </StrictMode>,
    );
    act(() => {
      mock.last.token('ok', '1');
    });
    await flush();
    expect(mock.connections).toHaveLength(1);
    expect(screen.getByTestId('msg-a').textContent).toBe('ok');
  });

  it('is Suspense-safe: a suspended sibling does not disturb the stream', async () => {
    let resolveData: (value: string) => void = () => undefined;
    const data = new Promise<string>((resolve) => {
      resolveData = resolve;
    });
    function Slow() {
      return <span data-testid="slow">{use(data)}</span>;
    }

    void manager.start('a', { url: '/s' });
    await flush();
    // Suspending on the initial mount requires an async act in React 19.
    await act(async () => {
      render(
        <Suspense fallback={<span data-testid="fallback" />}>
          <Message id="a" />
          <Slow />
        </Suspense>,
        { wrapper },
      );
      await settle();
    });
    expect(screen.getByTestId('fallback')).toBeTruthy();

    act(() => {
      mock.last.token('while suspended', '1');
    });
    await act(async () => {
      resolveData('loaded');
      await data;
    });

    expect((await screen.findByTestId('slow')).textContent).toBe('loaded');
    expect(screen.getByTestId('msg-a').textContent).toBe('while suspended');
    expect(mock.connections).toHaveLength(1);
  });
});

describe('useConversationStream', () => {
  const request = vi.fn((input: string, id: string) => ({
    url: `/chat/${id}?q=${encodeURIComponent(input)}`,
  }));

  beforeEach(() => {
    request.mockClear();
  });

  it('sends an input and remembers it for regenerate', async () => {
    const { result } = renderHook(() => useConversationStream('c1', { request }), { wrapper });
    expect(result.current.input).toBeUndefined();

    act(() => {
      void result.current.send('hello');
    });
    expect(request).toHaveBeenCalledWith('hello', 'c1');
    expect(result.current.input).toBe('hello');
    await flush();
    act(() => {
      mock.last.token('first');
    });
    await flush();

    act(() => {
      void result.current.regenerate();
    });
    expect(result.current).toMatchObject({ text: '', status: 'connecting', input: 'hello' });
    expect(mock.connections).toHaveLength(2);
    expect(mock.connections[0]?.context.signal.aborted).toBe(true);
    expect('start' in result.current).toBe(false);
  });

  it('regenerate is a no-op before anything was sent', async () => {
    const { result } = renderHook(() => useConversationStream('c1', { request }), { wrapper });
    let snapshot: StreamSnapshot | undefined;
    await act(async () => {
      snapshot = await result.current.regenerate();
    });
    expect(snapshot?.status).toBe('idle');
    expect(request).not.toHaveBeenCalled();
  });

  it('always uses the latest request builder', async () => {
    const { result, rerender } = renderHook(
      ({ base }: { base: string }) =>
        useConversationStream('c1', { request: (q: string) => ({ url: `${base}?q=${q}` }) }),
      { wrapper, initialProps: { base: '/v1' } },
    );
    rerender({ base: '/v2' });
    act(() => {
      void result.current.send('x');
    });
    expect(manager.getSnapshot('c1').status).toBe('connecting');
    await flush();
    expect(mock.last.context.request.url).toBe('/v2?q=x');
  });

  it('supports typed structured inputs and abortOnUnmount', () => {
    interface Prompt {
      text: string;
      temperature: number;
    }
    const hook = renderHook(() =>
      useConversationStream<Prompt>('c2', {
        request: (p) => ({ url: '/s', body: JSON.stringify(p) }),
        abortOnUnmount: true,
        manager,
      }),
    );
    act(() => {
      void hook.result.current.send({ text: 'hi', temperature: 0 });
    });
    expect(hook.result.current.input?.text).toBe('hi');
    hook.unmount();
    expect(manager.getSnapshot('c2').status).toBe('aborted');
  });
});

describe('useStreamSelector', () => {
  it('re-renders only when the selected slice changes', async () => {
    let renders = 0;
    const { result } = renderHook(
      () => {
        renders++;
        return useStreamSelector('a', (s) => s.status);
      },
      { wrapper },
    );
    expect(result.current).toBe('idle');

    act(() => {
      void manager.start('a', { url: '/s' });
    });
    await flush();
    act(() => {
      mock.last.token('1');
    });
    await flush();
    const rendersWhileStreaming = renders;
    act(() => {
      mock.last.token('2');
      mock.last.token('3');
    });
    await flush();
    expect(result.current).toBe('streaming');
    expect(renders).toBe(rendersWhileStreaming);
  });

  it('supports custom equality for derived objects', async () => {
    const { result } = renderHook(
      () =>
        useStreamSelector(
          'a',
          (s) => ({ busy: s.status === 'streaming' }),
          (x, y) => x.busy === y.busy,
        ),
      { wrapper },
    );
    act(() => {
      void manager.start('a', { url: '/s' });
    });
    await flush();
    act(() => {
      mock.last.token('1');
    });
    await flush();
    const first = result.current;
    act(() => {
      mock.last.token('2');
    });
    await flush();
    expect(result.current).toBe(first);
    expect(first.busy).toBe(true);
  });

  it('switches cleanly between keys and accepts an explicit manager', () => {
    void manager.start('b', { url: '/s' });
    const { result, rerender } = renderHook(
      ({ id }: { id: string }) => useStreamSelector(id, (s) => s.status, Object.is, manager),
      { initialProps: { id: 'a' } },
    );
    expect(result.current).toBe('idle');
    rerender({ id: 'b' });
    expect(result.current).toBe('connecting');
  });
});

describe('useStreamEvent', () => {
  it('calls the latest handler and unsubscribes on unmount', async () => {
    const first = vi.fn();
    const second = vi.fn();
    const { rerender, unmount } = renderHook(
      ({ handler }: { handler: (p: { key: string }) => void }) => {
        useStreamEvent('done', handler);
      },
      { wrapper, initialProps: { handler: first } },
    );
    rerender({ handler: second });

    void manager.start('a', { url: '/s' });
    await flush();
    act(() => {
      mock.last.done();
    });
    await flush();
    expect(first).not.toHaveBeenCalled();
    expect(second).toHaveBeenCalledWith(expect.objectContaining({ key: 'a' }));

    unmount();
    void manager.start('a', { url: '/s' });
    await flush();
    act(() => {
      mock.last.done();
    });
    await flush();
    expect(second).toHaveBeenCalledOnce();
  });

  it('can listen on an explicit manager', async () => {
    const handler = vi.fn();
    renderHook(() => {
      useStreamEvent('status', handler, manager);
    });
    void manager.start('a', { url: '/s' });
    await flush();
    expect(handler).toHaveBeenCalledWith({ key: 'a', status: 'connecting', previous: 'idle' });
  });
});
