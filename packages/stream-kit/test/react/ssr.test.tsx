// Runs in the default `node` environment: no window, like a server render.
import { renderToString } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { StreamManager } from '../../src/core/stream-manager';
import { getDefaultStreamManager, StreamProvider } from '../../src/react/context';
import { useStream } from '../../src/react/use-stream';
import { useStreamSelector } from '../../src/react/use-stream-selector';

function Status({ id }: { id: string }) {
  const { status, text } = useStream(id);
  const tokens = useStreamSelector(id, (s) => s.tokenCount);
  return <p>{`${status}:${text}:${String(tokens)}`}</p>;
}

describe('server rendering', () => {
  it('renders the idle snapshot without touching live state', () => {
    const manager = new StreamManager();
    const html = renderToString(
      <StreamProvider manager={manager}>
        <Status id="chat-1" />
      </StreamProvider>,
    );
    expect(html).toContain('idle::0');
    expect(manager.keys()).toEqual([]);
  });

  it('never shares a module-level manager between server requests', () => {
    expect(typeof window).toBe('undefined');
    expect(getDefaultStreamManager()).not.toBe(getDefaultStreamManager());
    expect(renderToString(<Status id="x" />)).toContain('idle::0');
  });

  it('serves stable server snapshots from a bounded cache', () => {
    const manager = new StreamManager();
    expect(manager.getServerSnapshot('a')).toBe(manager.getServerSnapshot('a'));
    for (let i = 0; i < 5_000; i++) manager.getServerSnapshot(`key-${String(i)}`);
    for (let i = 0; i < 5_000; i++) manager.getSnapshot(`other-${String(i)}`);
    expect(manager['idle'].size).toBeLessThanOrEqual(512);
    expect(manager.keys()).toEqual([]);
  });

  it('keeps a recently used idle snapshot stable while others are evicted', () => {
    const manager = new StreamManager();
    const first = manager.getSnapshot('hot');
    for (let i = 0; i < 1_000; i++) {
      manager.getSnapshot(`cold-${String(i)}`);
      expect(manager.getSnapshot('hot')).toBe(first);
    }
  });
});
