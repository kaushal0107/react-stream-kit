import { createContext, useContext, useState, type ReactNode } from 'react';
import { StreamManager, type StreamManagerOptions } from 'react-stream-kit';

const StreamManagerContext = createContext<StreamManager | null>(null);

let defaultManager: StreamManager | null = null;

/**
 * Lazily created manager used when no `StreamProvider` is mounted. Only
 * created on first use, and never during server rendering of snapshots.
 */
export function getDefaultStreamManager(): StreamManager {
  defaultManager ??= new StreamManager();
  return defaultManager;
}

export interface StreamProviderProps {
  /** Bring your own manager (e.g. to share it with non-React code). */
  manager?: StreamManager;
  /** Options for the manager the provider creates when `manager` is omitted. */
  options?: StreamManagerOptions;
  children: ReactNode;
}

/**
 * Scopes a StreamManager to a subtree. Mount it high (e.g. the root layout)
 * so streams outlive the screens that display them.
 */
export function StreamProvider({ manager, options, children }: StreamProviderProps) {
  const [ownManager] = useState(() => manager ?? new StreamManager(options));
  return (
    <StreamManagerContext.Provider value={manager ?? ownManager}>
      {children}
    </StreamManagerContext.Provider>
  );
}

/** The nearest provider's manager, or the shared default manager. */
export function useStreamManager(): StreamManager {
  return useContext(StreamManagerContext) ?? getDefaultStreamManager();
}
