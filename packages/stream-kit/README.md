# react-stream-kit

Resilient token streaming for React. Streams are keyed by id and owned outside the
component tree. They survive remounts and conversation switches, resume after network
drops with `Last-Event-ID`, and batch updates to one render per animation frame.

```tsx
import { StreamProvider, useConversationStream } from 'react-stream-kit/react';

function Thread({ id }: { id: string }) {
  const { text, isActive, send, stop } = useConversationStream(id, {
    request: (prompt: string) => ({ url: `/api/chat?prompt=${encodeURIComponent(prompt)}` }),
  });
  // ...
}
```

- `react-stream-kit`: framework-agnostic `StreamManager`, SSE parser, and fetch and EventSource transports
- `react-stream-kit/react`: `StreamProvider`, `useStream`, `useConversationStream`,
  `useStreamSelector`, `useStreamEvent`

See the [full documentation](https://github.com/kaushal0107/react-stream-kit#readme).

MIT © 2026 Kaushal Mishra
