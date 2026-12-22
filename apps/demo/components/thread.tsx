'use client';

import { useEffect, useRef } from 'react';
import { useConversationStream } from 'react-stream-kit/react';
import { SUGGESTED_PROMPTS } from '@/lib/canned';
import type { Conversation, Turn } from '@/lib/conversations';
import { buildStreamRequest } from '@/lib/request';
import { Composer } from './composer';
import { ChatIcon, PlayIcon, RefreshIcon } from './icons';
import { StreamMeta } from './stream-meta';

interface ThreadProps {
  conversation: Conversation;
  history: readonly Turn[];
  simulateDrop: boolean;
  /** Called before a new prompt replaces the live response, so it can be archived. */
  onBeforeSend: (conversationId: string) => void;
}

function UserMessage({ text }: { text: string }) {
  return (
    <div className="flex justify-end">
      <p className="max-w-[85%] rounded-2xl rounded-br-md bg-indigo-50 px-4 py-2.5 text-base leading-7 whitespace-pre-wrap text-indigo-950 dark:bg-indigo-950/60 dark:text-indigo-50">
        {text}
      </p>
    </div>
  );
}

function AssistantText({ text, caret }: { text: string; caret: boolean }) {
  return (
    <div className="max-w-[65ch] text-base leading-7 whitespace-pre-wrap text-slate-800 dark:text-slate-200">
      {text}
      {caret && (
        <span
          aria-hidden
          className="ml-0.5 inline-block h-5 w-2 translate-y-1 animate-caret rounded-sm bg-indigo-500 dark:bg-indigo-400"
        />
      )}
    </div>
  );
}

const tertiaryButton =
  'inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800 dark:hover:text-slate-100';

export function Thread({ conversation, history, simulateDrop, onBeforeSend }: ThreadProps) {
  const stream = useConversationStream(conversation.id, {
    request: (prompt: string) => buildStreamRequest(prompt, { drop: simulateDrop }),
  });
  const { text, status, input, isActive, send, stop, regenerate, resume } = stream;
  const scrollRef = useRef<HTMLDivElement>(null);
  const pinnedRef = useRef(true);

  // Follow the stream while the reader is at the bottom; don't yank them back if they scrolled up.
  useEffect(() => {
    const node = scrollRef.current;
    if (node && pinnedRef.current) node.scrollTop = node.scrollHeight;
  }, [text, history.length, input]);

  const handleSend = (prompt: string) => {
    onBeforeSend(conversation.id);
    pinnedRef.current = true;
    void send(prompt);
  };

  const hasContent = history.length > 0 || input !== undefined;
  const elapsedMs =
    stream.finishedAt !== null && stream.startedAt !== null
      ? stream.finishedAt - stream.startedAt
      : null;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div
        ref={scrollRef}
        onScroll={(event) => {
          const node = event.currentTarget;
          pinnedRef.current = node.scrollHeight - node.scrollTop - node.clientHeight < 48;
        }}
        className="min-h-0 flex-1 overflow-y-auto"
      >
        <div className="mx-auto flex w-full max-w-3xl flex-col gap-8 px-4 py-8 sm:px-6">
          {!hasContent && (
            <div className="mx-auto flex max-w-md flex-col items-center py-12 text-center sm:py-20">
              <span className="flex size-12 items-center justify-center rounded-full bg-indigo-100 text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                <ChatIcon width={24} height={24} />
              </span>
              <h2 className="mt-4 text-lg font-semibold text-slate-900 dark:text-white">
                Start a stream
              </h2>
              <p className="mt-1 text-sm leading-6 text-slate-600 dark:text-slate-400">
                Send a prompt, then switch conversations, stop it, or drop the network. The response
                keeps its place.
              </p>
              <button
                type="button"
                onClick={() => {
                  handleSend(conversation.starter);
                }}
                className="mt-6 inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2.5 text-sm font-semibold text-white shadow-raised hover:bg-indigo-700"
              >
                <PlayIcon />
                {conversation.starter}
              </button>
              <ul className="mt-4 flex flex-wrap justify-center gap-2" aria-label="Other prompts">
                {SUGGESTED_PROMPTS.filter((p) => p !== conversation.starter)
                  .slice(0, 3)
                  .map((prompt) => (
                    <li key={prompt}>
                      <button
                        type="button"
                        onClick={() => {
                          handleSend(prompt);
                        }}
                        className="rounded-full bg-white px-3 py-1.5 text-xs font-medium text-slate-700 shadow-raised hover:bg-slate-50 hover:text-slate-900 dark:bg-slate-800 dark:text-slate-300 dark:hover:bg-slate-700"
                      >
                        {prompt}
                      </button>
                    </li>
                  ))}
              </ul>
            </div>
          )}

          {history.map((turn) => (
            <article key={turn.id} className="flex flex-col gap-4" aria-label="Earlier exchange">
              <UserMessage text={turn.prompt} />
              <div className="flex flex-col gap-2">
                <AssistantText text={turn.text} caret={false} />
                {turn.status !== 'done' && (
                  <p className="text-xs text-slate-500 dark:text-slate-400">
                    {turn.status === 'error' ? 'Failed' : 'Stopped'} before completion
                  </p>
                )}
              </div>
            </article>
          ))}

          {typeof input === 'string' && (
            <article className="flex flex-col gap-4" aria-label="Current exchange">
              <UserMessage text={input} />
              <div className="flex flex-col gap-3">
                <div
                  aria-live="polite"
                  aria-busy={isActive}
                  aria-label="Response"
                  data-testid="live-response"
                  data-status={status}
                >
                  {text === '' && isActive ? (
                    <span className="text-base text-slate-400 dark:text-slate-500">Thinking…</span>
                  ) : (
                    <AssistantText text={text} caret={isActive} />
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                  <StreamMeta
                    status={status}
                    tokenCount={stream.tokenCount}
                    attempt={stream.attempt}
                    reconnects={stream.reconnects}
                    errorMessage={stream.error?.message}
                    elapsedMs={elapsedMs}
                  />
                  {!isActive && (
                    <div className="flex items-center gap-1">
                      {(status === 'aborted' || status === 'error') && (
                        <button
                          type="button"
                          className={tertiaryButton}
                          onClick={() => void resume()}
                        >
                          <PlayIcon />
                          Continue
                        </button>
                      )}
                      <button
                        type="button"
                        className={tertiaryButton}
                        onClick={() => void regenerate()}
                      >
                        <RefreshIcon />
                        Regenerate
                      </button>
                    </div>
                  )}
                </div>
              </div>
            </article>
          )}
        </div>
      </div>

      <div className="border-t border-slate-200 bg-slate-50/80 backdrop-blur dark:border-slate-800 dark:bg-slate-950/80">
        <div className="mx-auto w-full max-w-3xl px-4 py-4 sm:px-6">
          <Composer isActive={isActive} onSend={handleSend} onStop={stop} />
        </div>
      </div>
    </div>
  );
}
