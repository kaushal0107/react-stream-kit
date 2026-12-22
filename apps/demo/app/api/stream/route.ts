import { createMockStream } from '@/lib/mock-stream';

export const dynamic = 'force-dynamic';

const MAX_PROMPT_LENGTH = 500;

/**
 * Mock token stream: emits a canned answer as Server-Sent Events with jitter.
 *
 * Query parameters:
 * - `prompt`  text to "answer" (picks one of a few canned responses)
 * - `drop=1`  close the connection part-way through, once
 * - `speed`   `fast` | `normal` (default) | `slow`
 *
 * Honours the `Last-Event-ID` header so clients can resume after a drop.
 */
export function GET(request: Request): Response {
  const url = new URL(request.url);
  const prompt = (url.searchParams.get('prompt') ?? '').slice(0, MAX_PROMPT_LENGTH);
  const speed = url.searchParams.get('speed');
  const delayMs = speed === 'fast' ? 0 : speed === 'slow' ? 90 : 45;

  const body = createMockStream({
    prompt,
    lastEventId: request.headers.get('last-event-id') ?? url.searchParams.get('lastEventId'),
    drop: url.searchParams.get('drop') === '1',
    delayMs,
    signal: request.signal,
  });

  return new Response(body, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
