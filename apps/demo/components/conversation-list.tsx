'use client';

import { useRef, type KeyboardEvent } from 'react';
import { useStreamSelector } from 'react-stream-kit/react';
import type { Conversation } from '@/lib/conversations';
import { StatusBadge } from './status-badge';

interface ConversationListProps {
  conversations: readonly Conversation[];
  activeId: string;
  onSelect: (id: string) => void;
}

function TokenCount({ streamKey }: { streamKey: string }) {
  const tokens = useStreamSelector(streamKey, (s) => s.tokenCount);
  if (tokens === 0) return null;
  return (
    <span className="text-xs text-slate-500 tabular-nums dark:text-slate-400">{tokens} tokens</span>
  );
}

/**
 * Conversation switcher. Arrow keys move between conversations (roving
 * tabindex), Home/End jump to the ends. Each row shows live stream status.
 */
export function ConversationList({ conversations, activeId, onSelect }: ConversationListProps) {
  const refs = useRef(new Map<string, HTMLButtonElement>());

  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const last = conversations.length - 1;
    const target =
      event.key === 'ArrowDown' || event.key === 'ArrowRight'
        ? index === last
          ? 0
          : index + 1
        : event.key === 'ArrowUp' || event.key === 'ArrowLeft'
          ? index === 0
            ? last
            : index - 1
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? last
              : -1;
    if (target === -1) return;
    event.preventDefault();
    const conversation = conversations[target];
    if (!conversation) return;
    onSelect(conversation.id);
    refs.current.get(conversation.id)?.focus();
  };

  return (
    <nav aria-label="Conversations">
      <ul className="flex gap-2 overflow-x-auto pb-1 md:flex-col md:gap-1 md:overflow-visible md:pb-0">
        {conversations.map((conversation, index) => {
          const active = conversation.id === activeId;
          return (
            <li key={conversation.id} className="shrink-0 md:shrink">
              <button
                ref={(node) => {
                  if (node) refs.current.set(conversation.id, node);
                  else refs.current.delete(conversation.id);
                }}
                type="button"
                tabIndex={active ? 0 : -1}
                aria-current={active ? 'page' : undefined}
                onClick={() => {
                  onSelect(conversation.id);
                }}
                onKeyDown={(event) => {
                  onKeyDown(event, index);
                }}
                className={`group flex w-full min-w-44 flex-col items-start gap-1 rounded-lg px-3 py-2.5 text-left transition-colors md:min-w-0 ${
                  active
                    ? 'bg-white shadow-raised dark:bg-slate-800'
                    : 'hover:bg-slate-200/60 dark:hover:bg-slate-800/60'
                }`}
              >
                <span
                  className={`text-sm ${
                    active
                      ? 'font-semibold text-slate-900 dark:text-white'
                      : 'font-medium text-slate-700 dark:text-slate-300'
                  }`}
                >
                  {conversation.title}
                </span>
                <span className="flex min-h-4 items-center gap-3">
                  <StatusBadge streamKey={conversation.id} idleLabel="Not started" />
                  <TokenCount streamKey={conversation.id} />
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}
