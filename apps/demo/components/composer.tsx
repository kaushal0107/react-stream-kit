'use client';

import { useEffect, useRef, useState, type KeyboardEvent, type SubmitEvent } from 'react';
import { ArrowUpIcon, StopIcon } from './icons';

interface ComposerProps {
  isActive: boolean;
  onSend: (prompt: string) => void;
  onStop: () => void;
}

/**
 * Enter sends, Shift+Enter adds a newline, Escape stops the current response,
 * and "/" anywhere on the page focuses the input.
 */
export function Composer({ isActive, onSend, onStop }: ComposerProps) {
  const [value, setValue] = useState('');
  const inputRef = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    const onGlobalKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      const typing = target?.closest('input, textarea, [contenteditable="true"]');
      if (event.key === '/' && !typing) {
        event.preventDefault();
        inputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onGlobalKey);
    return () => {
      window.removeEventListener('keydown', onGlobalKey);
    };
  }, []);

  const submit = (event?: SubmitEvent) => {
    event?.preventDefault();
    const prompt = value.trim();
    if (!prompt) return;
    onSend(prompt);
    setValue('');
  };

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
      event.preventDefault();
      submit();
    } else if (event.key === 'Escape' && isActive) {
      event.preventDefault();
      onStop();
    }
  };

  return (
    <form
      onSubmit={submit}
      className="flex items-end gap-2 rounded-xl border border-slate-300 bg-white p-2 shadow-raised focus-within:border-indigo-400 dark:border-slate-700 dark:bg-slate-900 dark:focus-within:border-indigo-500"
    >
      <label htmlFor="prompt" className="sr-only">
        Message
      </label>
      <textarea
        ref={inputRef}
        id="prompt"
        rows={1}
        value={value}
        onChange={(event) => {
          setValue(event.target.value);
        }}
        onKeyDown={onKeyDown}
        placeholder="Ask about streaming…"
        aria-describedby="composer-hint"
        className="field-sizing-content max-h-40 min-h-10 flex-1 resize-none bg-transparent px-2 py-2 text-base text-slate-900 placeholder:text-slate-400 focus:outline-none dark:text-slate-100 dark:placeholder:text-slate-500"
      />
      <span id="composer-hint" className="sr-only">
        Press Enter to send, Shift plus Enter for a new line, Escape to stop.
      </span>
      {isActive ? (
        <button
          type="button"
          onClick={onStop}
          className="inline-flex h-10 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-medium text-slate-800 hover:bg-slate-50 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100 dark:hover:bg-slate-700"
        >
          <StopIcon />
          Stop
          <kbd className="hidden rounded border border-slate-200 px-1 font-sans text-xs text-slate-500 sm:inline dark:border-slate-600 dark:text-slate-400">
            Esc
          </kbd>
        </button>
      ) : (
        <button
          type="submit"
          disabled={!value.trim()}
          aria-label="Send message"
          className="inline-flex size-10 items-center justify-center rounded-lg bg-indigo-600 text-white shadow-raised hover:bg-indigo-700 disabled:cursor-not-allowed disabled:bg-slate-200 disabled:text-slate-400 disabled:shadow-none dark:disabled:bg-slate-800 dark:disabled:text-slate-500"
        >
          <ArrowUpIcon />
        </button>
      )}
    </form>
  );
}
