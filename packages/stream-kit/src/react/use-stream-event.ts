import { useEffect, useRef } from 'react';
import type { StreamManager, StreamManagerEvents } from 'react-stream-kit';
import { useStreamManager } from './context';

/**
 * Listen to a typed manager event for the lifetime of the component. The
 * latest handler is always called, so inline functions are fine.
 *
 *   useStreamEvent('done', ({ key }) => announce(`${key} finished`));
 */
export function useStreamEvent<K extends keyof StreamManagerEvents>(
  type: K,
  handler: (payload: StreamManagerEvents[K]) => void,
  manager?: StreamManager,
): void {
  const contextManager = useStreamManager();
  const store = manager ?? contextManager;
  const handlerRef = useRef(handler);

  useEffect(() => {
    handlerRef.current = handler;
  });

  useEffect(
    () =>
      store.on(type, (payload) => {
        handlerRef.current(payload);
      }),
    [store, type],
  );
}
