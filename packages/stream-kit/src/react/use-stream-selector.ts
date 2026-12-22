import { useCallback, useMemo, useSyncExternalStore } from 'react';
import type { StreamManager, StreamSnapshot } from 'react-stream-kit';
import { useStreamManager } from './context';

/**
 * Build memoised snapshot readers: the previous selection is returned while the
 * snapshot is unchanged, or while `isEqual` says the new selection is the same.
 */
function createSelectionReaders<T>(
  store: StreamManager,
  key: string,
  selector: (snapshot: StreamSnapshot) => T,
  isEqual: (a: T, b: T) => boolean,
): readonly [() => T, () => T] {
  let memo: { snapshot: StreamSnapshot; selection: T } | null = null;
  const select = (snapshot: StreamSnapshot): T => {
    if (memo?.snapshot === snapshot) return memo.selection;
    const next = selector(snapshot);
    if (memo && isEqual(memo.selection, next)) {
      memo = { snapshot, selection: memo.selection };
      return memo.selection;
    }
    memo = { snapshot, selection: next };
    return next;
  };
  return [() => select(store.getSnapshot(key)), () => select(store.getServerSnapshot(key))];
}

/**
 * Subscribe to a derived slice of a stream, re-rendering only when the slice
 * changes. Ideal for sidebars and badges that show status but not text:
 *
 *   const status = useStreamSelector(id, (s) => s.status);
 *
 * Return primitives, or pass `isEqual` when the selector builds objects.
 */
export function useStreamSelector<T>(
  key: string,
  selector: (snapshot: StreamSnapshot) => T,
  isEqual: (a: T, b: T) => boolean = Object.is,
  manager?: StreamManager,
): T {
  const contextManager = useStreamManager();
  const store = manager ?? contextManager;

  const subscribe = useCallback(
    (onChange: () => void) => store.subscribe(key, onChange),
    [store, key],
  );
  const [getSelection, getServerSelection] = useMemo(
    () => createSelectionReaders(store, key, selector, isEqual),
    [store, key, selector, isEqual],
  );

  return useSyncExternalStore(subscribe, getSelection, getServerSelection);
}
