import type { StreamStatus } from 'react-stream-kit';

export interface Conversation {
  id: string;
  title: string;
  /** Prompt used by "Run all" and offered in the empty state. */
  starter: string;
}

export interface Turn {
  id: string;
  prompt: string;
  text: string;
  status: StreamStatus;
  reconnects: number;
}

export const CONVERSATIONS: readonly Conversation[] = [
  {
    id: 'remount',
    title: 'Surviving remounts',
    starter: 'Why do streaming UIs break when I switch conversations?',
  },
  { id: 'backpressure', title: 'Back-pressure', starter: 'Explain back-pressure in one minute' },
  { id: 'haiku', title: 'Reconnect haiku', starter: 'Write a haiku about reconnecting' },
  { id: 'resume', title: 'Last-Event-ID', starter: 'What is Last-Event-ID for?' },
];
