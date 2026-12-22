import { createRandom, responseFor, tokenize } from './canned';
import { formatEvent } from './sse';

export interface MockStreamOptions {
  prompt: string;
  /** Resume after this token index (from Last-Event-ID). */
  lastEventId: string | null;
  /** Close the connection abruptly part-way through (first attempt only). */
  drop: boolean;
  /** Base delay between tokens in ms; 0 streams as fast as possible. */
  delayMs: number;
  signal: AbortSignal;
  sleep?: (ms: number) => Promise<void>;
}

const encoder = new TextEncoder();
const defaultSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/**
 * Produces an SSE body for a canned response. Event ids are token indexes,
 * so a reconnect with Last-Event-ID resumes exactly after the last token the
 * client applied.
 */
export function createMockStream(options: MockStreamOptions): ReadableStream<Uint8Array> {
  const { prompt, lastEventId, drop, delayMs, signal, sleep = defaultSleep } = options;
  const tokens = tokenize(responseFor(prompt));
  const parsed = lastEventId === null ? Number.NaN : Number.parseInt(lastEventId, 10);
  const start = Number.isInteger(parsed) && parsed >= 0 ? parsed + 1 : 0;
  // Only drop on the first attempt, so the reconnect can finish the response.
  const dropAt = drop && lastEventId === null ? Math.floor(tokens.length * 0.4) : -1;
  const random = createRandom(`${prompt}:${String(start)}`);

  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const send = (chunk: string) => {
        controller.enqueue(encoder.encode(chunk));
      };
      try {
        if (start === 0 && delayMs > 0) await sleep(250 + random() * 250); // time to first token
        for (let i = start; i < tokens.length; i++) {
          if (signal.aborted) return;
          if (i === dropAt) {
            // Hang up without a `done` event: to the client this is a dropped connection.
            controller.close();
            return;
          }
          send(formatEvent({ id: String(i), event: 'token', data: tokens[i] ?? '' }));
          if (delayMs > 0) await sleep(delayMs * (0.5 + random()));
        }
        if (!signal.aborted) send(formatEvent({ event: 'done', data: '' }));
        controller.close();
      } catch {
        // The client went away mid-write; nothing left to do.
      }
    },
  });
}
