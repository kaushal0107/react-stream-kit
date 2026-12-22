'use client';

import { useStreamSelector } from 'react-stream-kit/react';
import { STATUS_META, TONE_CLASSES } from '@/lib/status';

/**
 * Live status for one conversation. Uses a selector, so it re-renders on
 * status changes only, not on every token.
 */
export function StatusBadge({ streamKey, idleLabel }: { streamKey: string; idleLabel?: string }) {
  const status = useStreamSelector(streamKey, (s) => s.status);
  if (status === 'idle') {
    return idleLabel ? (
      <span className="text-xs text-slate-500 dark:text-slate-400">{idleLabel}</span>
    ) : null;
  }
  const meta = STATUS_META[status];
  const tone = TONE_CLASSES[meta.tone];
  return (
    <span
      className={`inline-flex items-center gap-1.5 text-xs font-medium ${tone.text}`}
      data-status={status}
    >
      <span
        aria-hidden
        className={`size-1.5 rounded-full ${tone.dot} ${meta.live ? 'animate-pulse-dot' : ''}`}
      />
      {meta.label}
    </span>
  );
}
