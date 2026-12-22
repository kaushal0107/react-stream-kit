import { useCallback, useRef, useSyncExternalStore } from 'react';
import type { StreamManager, StreamSnapshot } from 'react-stream-kit';
import { useStreamManager } from './context';

interface Cache<T> {
  snapshot: StreamSnapshot;
  selection: T;
}

/**
 * Subscribe to a derived slice of a stream, re-rendering only when the slice
 * changes. Ideal for sidebars and badges that show status but not text:
 *
 *   const status = useStreamSelector(id, (s) => s.status);
 */
export function useStreamSelector<T>(
  key: string,
  selector: (snapshot: StreamSnapshot) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
  manager?: StreamManager,
): T {
  const contextManager = useStreamManager();
  const store = manager ?? contextManager;

  const selectorRef = useRef(selector);
  const isEqualRef = useRef(isEqual);
  selectorRef.current = selector;
  isEqualRef.current = isEqual;
  const cacheRef = useRef<Cache<T> | null>(null);

  const subscribe = useCallback(
    (onChange: () => void) => store.subscribe(key, onChange),
    [store, key],
  );

  const select = useCallback(
    (snapshot: StreamSnapshot): T => {
      const cache = cacheRef.current;
      if (cache?.snapshot === snapshot) return cache.selection;
      const next = selectorRef.current(snapshot);
      if (cache && cache.snapshot.key === key && isEqualRef.current(cache.selection, next)) {
        cacheRef.current = { snapshot, selection: cache.selection };
        return cache.selection;
      }
      cacheRef.current = { snapshot, selection: next };
      return next;
    },
    [key],
  );

  const getSnapshot = useCallback(() => select(store.getSnapshot(key)), [select, store, key]);
  const getServerSnapshot = useCallback(
    () => selectorRef.current(store.getServerSnapshot(key)),
    [store, key],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
