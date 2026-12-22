import type { StreamStatus } from 'react-stream-kit';
import { STATUS_META, TONE_CLASSES } from '@/lib/status';
import { WifiOffIcon } from './icons';

interface StreamMetaProps {
  status: StreamStatus;
  tokenCount: number;
  attempt: number;
  reconnects: number;
  errorMessage: string | undefined;
  elapsedMs: number | null;
}

function plural(count: number, word: string) {
  return `${String(count)} ${word}${count === 1 ? '' : 's'}`;
}

/** One quiet line of facts about the live response; loud only when something is wrong. */
export function StreamMeta(props: StreamMetaProps) {
  const { status, tokenCount, attempt, reconnects, errorMessage, elapsedMs } = props;
  const meta = STATUS_META[status];
  const tone = TONE_CLASSES[meta.tone];

  if (status === 'reconnecting') {
    return (
      <p
        className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-xs font-medium ${tone.pill}`}
        data-testid="stream-meta"
      >
        <WifiOffIcon />
        Connection lost. Reconnecting{attempt > 0 ? ` (attempt ${String(attempt)})` : ''}…
      </p>
    );
  }

  if (status === 'error') {
    return (
      <p
        className={`inline-flex items-center gap-2 rounded-md px-2.5 py-1 text-xs font-medium ${tone.pill}`}
        data-testid="stream-meta"
      >
        {meta.label}: {errorMessage ?? 'the stream could not be completed'}
      </p>
    );
  }

  const facts: string[] = [];
  if (tokenCount > 0) facts.push(plural(tokenCount, 'token'));
  if (status === 'done' && elapsedMs !== null) facts.push(`${(elapsedMs / 1000).toFixed(1)}s`);
  if (reconnects > 0) facts.push(`recovered from ${plural(reconnects, 'drop')}`);

  return (
    <p
      className="flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400"
      data-testid="stream-meta"
    >
      <span className={`inline-flex items-center gap-1.5 font-medium ${tone.text}`}>
        <span
          aria-hidden
          className={`size-1.5 rounded-full ${tone.dot} ${meta.live ? 'animate-pulse-dot' : ''}`}
        />
        {meta.label}
      </span>
      {facts.length > 0 && <span className="tabular-nums">{facts.join(' · ')}</span>}
    </p>
  );
}
