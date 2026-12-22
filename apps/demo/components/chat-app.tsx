'use client';

import { useCallback, useMemo, useReducer, useState } from 'react';
import { isActiveStatus } from 'react-stream-kit';
import { useStreamManager } from 'react-stream-kit/react';
import { CONVERSATIONS, type Turn } from '@/lib/conversations';
import { buildStreamRequest } from '@/lib/request';
import { Announcer } from './announcer';
import { ConversationList } from './conversation-list';
import { LabControls } from './lab-controls';
import { StatusBadge } from './status-badge';
import { ThemeToggle } from './theme-toggle';
import { Thread } from './thread';

type History = Record<string, Turn[]>;
interface Action {
  type: 'archive';
  conversationId: string;
  turn: Turn;
}

function historyReducer(state: History, action: Action): History {
  return {
    ...state,
    [action.conversationId]: [...(state[action.conversationId] ?? []), action.turn],
  };
}

const TITLES = Object.fromEntries(CONVERSATIONS.map((c) => [c.id, c.title]));

export function ChatApp() {
  const manager = useStreamManager();
  const [activeId, setActiveId] = useState(CONVERSATIONS[0]?.id ?? '');
  const [simulateDrop, setSimulateDrop] = useState(false);
  const [history, dispatch] = useReducer(historyReducer, {});
  const active = useMemo(() => CONVERSATIONS.find((c) => c.id === activeId), [activeId]);

  /** Move the live response (if any) into the transcript before it is replaced. */
  const archive = useCallback(
    (conversationId: string) => {
      const snapshot = manager.getSnapshot(conversationId);
      if (typeof snapshot.input !== 'string') return;
      dispatch({
        type: 'archive',
        conversationId,
        turn: {
          id: `${conversationId}-${String(snapshot.runId)}`,
          prompt: snapshot.input,
          text: snapshot.text,
          status: isActiveStatus(snapshot.status) ? 'aborted' : snapshot.status,
          reconnects: snapshot.reconnects,
        },
      });
    },
    [manager],
  );

  const runAll = () => {
    for (const conversation of CONVERSATIONS) {
      archive(conversation.id);
      void manager.start(
        conversation.id,
        buildStreamRequest(conversation.starter, { drop: simulateDrop }),
        { input: conversation.starter },
      );
    }
  };

  if (!active) return null;

  return (
    <div className="flex h-dvh flex-col md:flex-row">
      <aside className="flex shrink-0 flex-col gap-4 border-b border-slate-200 bg-slate-100 px-4 py-4 md:w-72 md:gap-8 md:border-r md:border-b-0 md:px-3 md:py-6 dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center justify-between px-1 md:px-2">
          <div>
            <p className="font-mono text-sm font-semibold text-slate-900 dark:text-white">
              react-stream-kit
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">Resilient streaming demo</p>
          </div>
          <div className="md:hidden">
            <ThemeToggle />
          </div>
        </div>

        <div className="space-y-2">
          <h2 className="hidden px-2 text-xs font-semibold tracking-wider text-slate-500 uppercase md:block dark:text-slate-400">
            Conversations
          </h2>
          <ConversationList
            conversations={CONVERSATIONS}
            activeId={activeId}
            onSelect={setActiveId}
          />
        </div>

        <div className="px-1 md:mt-auto md:px-2">
          <LabControls
            simulateDrop={simulateDrop}
            onSimulateDropChange={setSimulateDrop}
            onRunAll={runAll}
          />
        </div>
      </aside>

      <main className="flex min-h-0 flex-1 flex-col">
        <header className="flex items-center justify-between gap-4 border-b border-slate-200 px-4 py-3 sm:px-6 dark:border-slate-800">
          <div className="flex min-w-0 items-center gap-3">
            <h1 className="truncate text-base font-semibold text-slate-900 dark:text-white">
              {active.title}
            </h1>
            <StatusBadge streamKey={active.id} />
          </div>
          <div className="hidden md:block">
            <ThemeToggle />
          </div>
        </header>

        {/* Keyed by conversation: switching fully unmounts the thread, and the stream doesn't care. */}
        <Thread
          key={active.id}
          conversation={active}
          history={history[active.id] ?? []}
          simulateDrop={simulateDrop}
          onBeforeSend={archive}
        />
      </main>

      <Announcer titles={TITLES} />
    </div>
  );
}
