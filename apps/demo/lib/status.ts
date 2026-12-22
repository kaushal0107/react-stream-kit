import type { StreamStatus } from 'react-stream-kit';

export type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

/** Every status carries a text label: colour is never the only signal. */
export const STATUS_META: Record<StreamStatus, { label: string; tone: Tone; live: boolean }> = {
  idle: { label: 'Idle', tone: 'neutral', live: false },
  queued: { label: 'Queued', tone: 'neutral', live: true },
  connecting: { label: 'Connecting', tone: 'neutral', live: true },
  streaming: { label: 'Streaming', tone: 'brand', live: true },
  reconnecting: { label: 'Reconnecting', tone: 'warning', live: true },
  done: { label: 'Done', tone: 'success', live: false },
  aborted: { label: 'Stopped', tone: 'neutral', live: false },
  error: { label: 'Failed', tone: 'danger', live: false },
};

export const TONE_CLASSES: Record<Tone, { dot: string; text: string; pill: string }> = {
  neutral: {
    dot: 'bg-slate-400 dark:bg-slate-500',
    text: 'text-slate-600 dark:text-slate-400',
    pill: 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300',
  },
  brand: {
    dot: 'bg-indigo-500 dark:bg-indigo-400',
    text: 'text-indigo-700 dark:text-indigo-300',
    pill: 'bg-indigo-50 text-indigo-800 dark:bg-indigo-950 dark:text-indigo-200',
  },
  success: {
    dot: 'bg-emerald-500',
    text: 'text-emerald-700 dark:text-emerald-400',
    pill: 'bg-emerald-50 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-300',
  },
  warning: {
    dot: 'bg-amber-500',
    text: 'text-amber-700 dark:text-amber-400',
    pill: 'bg-amber-50 text-amber-900 dark:bg-amber-950 dark:text-amber-200',
  },
  danger: {
    dot: 'bg-rose-500',
    text: 'text-rose-700 dark:text-rose-400',
    pill: 'bg-rose-50 text-rose-800 dark:bg-rose-950 dark:text-rose-200',
  },
};
