'use client';

import type { ReactNode } from 'react';
import { StreamProvider } from 'react-stream-kit/react';

/**
 * Mounted in the root layout so streams outlive every screen that shows them.
 * Retry settings are tuned for the demo: quick first retry, visible backoff.
 */
export function Providers({ children }: { children: ReactNode }) {
  return (
    <StreamProvider
      options={{
        retry: { maxRetries: 4, initialDelayMs: 600, maxDelayMs: 5_000 },
        idleTimeoutMs: 10_000,
        maxConcurrent: 4,
      }}
    >
      {children}
    </StreamProvider>
  );
}
