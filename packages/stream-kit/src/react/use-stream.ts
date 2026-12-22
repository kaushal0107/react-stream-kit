import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  isActiveStatus,
  type StartOptions,
  type StreamManager,
  type StreamRequest,
  type StreamSnapshot,
} from 'react-stream-kit';
import { useStreamManager } from './context';

export interface UseStreamOptions {
  /** Use a specific manager instead of the one from context. */
  manager?: StreamManager;
  /**
   * Abort the stream when the component unmounts. Off by default: the whole
   * point is that streams keep going while nobody is looking.
   */
  abortOnUnmount?: boolean;
}

export interface UseStreamResult extends StreamSnapshot {
  /** True while queued, connecting, streaming or reconnecting. */
  isActive: boolean;
  start: (request: StreamRequest, options?: StartOptions) => Promise<StreamSnapshot>;
  stop: () => void;
  resume: () => Promise<StreamSnapshot>;
  reset: () => void;
}

/**
 * Subscribe to the stream stored under `key`. Re-renders at most once per
 * animation frame while tokens arrive, and immediately on status changes.
 */
export function useStream(key: string, options: UseStreamOptions = {}): UseStreamResult {
  const contextManager = useStreamManager();
  const manager = options.manager ?? contextManager;
  const { abortOnUnmount = false } = options;

  const subscribe = useCallback(
    (onChange: () => void) => manager.subscribe(key, onChange),
    [manager, key],
  );
  const getSnapshot = useCallback(() => manager.getSnapshot(key), [manager, key]);
  const getServerSnapshot = useCallback(() => manager.getServerSnapshot(key), [manager, key]);
  const snapshot = useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);

  const start = useCallback(
    (request: StreamRequest, startOptions?: StartOptions) =>
      manager.start(key, request, startOptions),
    [manager, key],
  );
  const stop = useCallback(() => {
    manager.stop(key);
  }, [manager, key]);
  const resume = useCallback(() => manager.resume(key), [manager, key]);
  const reset = useCallback(() => {
    manager.reset(key);
  }, [manager, key]);

  useEffect(() => {
    if (!abortOnUnmount) return undefined;
    return () => {
      manager.stop(key);
    };
  }, [abortOnUnmount, manager, key]);

  return useMemo(
    () => ({ ...snapshot, isActive: isActiveStatus(snapshot.status), start, stop, resume, reset }),
    [snapshot, start, stop, resume, reset],
  );
}
