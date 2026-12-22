'use client';

import { useState } from 'react';
import { useStreamEvent } from 'react-stream-kit/react';

/**
 * Screen-reader announcements for lifecycle changes, including streams that
 * finish or fail in background conversations.
 */
export function Announcer({ titles }: { titles: Record<string, string> }) {
  const [message, setMessage] = useState('');
  const name = (key: string) => titles[key] ?? key;

  useStreamEvent('done', ({ key }) => {
    setMessage(`${name(key)}: response complete.`);
  });
  useStreamEvent('reconnect', ({ key, attempt }) => {
    setMessage(`${name(key)}: connection lost, reconnecting (attempt ${String(attempt)}).`);
  });
  useStreamEvent('error', ({ key, error }) => {
    setMessage(`${name(key)}: response failed. ${error.message}`);
  });

  return (
    <div role="status" className="sr-only">
      {message}
    </div>
  );
}
