'use client';

import { useId } from 'react';
import { BoltIcon, WifiOffIcon } from './icons';

interface LabControlsProps {
  simulateDrop: boolean;
  onSimulateDropChange: (value: boolean) => void;
  onRunAll: () => void;
}

/** Controls for the failure modes the demo exists to show off. */
export function LabControls({ simulateDrop, onSimulateDropChange, onRunAll }: LabControlsProps) {
  const id = useId();
  return (
    <section aria-labelledby={`${id}-heading`} className="space-y-3">
      <h2
        id={`${id}-heading`}
        className="text-xs font-semibold tracking-wider text-slate-500 uppercase dark:text-slate-400"
      >
        Lab
      </h2>

      <div className="flex items-start justify-between gap-3">
        <div className="space-y-0.5">
          <span
            id={`${id}-label`}
            className="flex items-center gap-1.5 text-sm font-medium text-slate-800 dark:text-slate-200"
          >
            <WifiOffIcon className="text-slate-500 dark:text-slate-400" />
            Simulate network drop
          </span>
          <p
            id={`${id}-help`}
            className="hidden text-xs leading-5 text-slate-500 sm:block dark:text-slate-400"
          >
            The server hangs up part-way. Watch it reconnect and resume.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={simulateDrop}
          aria-labelledby={`${id}-label`}
          aria-describedby={`${id}-help`}
          onClick={() => {
            onSimulateDropChange(!simulateDrop);
          }}
          className={`relative mt-0.5 inline-flex h-6 w-10 shrink-0 items-center rounded-full transition-colors ${
            simulateDrop ? 'bg-indigo-600' : 'bg-slate-300 dark:bg-slate-700'
          }`}
        >
          <span
            aria-hidden
            className={`inline-block size-5 rounded-full bg-white shadow-raised transition-transform ${
              simulateDrop ? 'translate-x-4.5' : 'translate-x-0.5'
            }`}
          />
        </button>
      </div>

      <button
        type="button"
        onClick={onRunAll}
        className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm font-medium text-slate-800 shadow-raised hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
      >
        <BoltIcon className="text-indigo-600 dark:text-indigo-400" />
        Stream all four at once
      </button>
    </section>
  );
}
