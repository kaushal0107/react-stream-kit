import type { Decoder } from './types';

const IGNORED_EVENTS = new Set(['ping', 'heartbeat', 'keepalive']);

/**
 * Default mapping from SSE events to stream actions:
 * - `message` / `token` -> append `data` as text
 * - `done`              -> complete the stream
 * - `error`             -> fail the stream (not retried)
 * - `ping` / `heartbeat` / `keepalive` -> ignored (still resets the idle timer)
 * - anything else       -> surfaced as a typed custom `event`
 */
export const defaultDecoder: Decoder = (message) => {
  switch (message.event) {
    case 'message':
    case 'token':
      return { type: 'token', text: message.data };
    case 'done':
      return { type: 'done' };
    case 'error':
      return { type: 'error', message: message.data || 'The server reported an error' };
    default:
      if (IGNORED_EVENTS.has(message.event)) return { type: 'ignore' };
      return { type: 'event', name: message.event, data: message.data };
  }
};

/**
 * Decoder for servers that send JSON payloads such as `{"text":"Hel"}`.
 * `pick` extracts the token text; returning `null` ignores the event.
 */
export function createJsonDecoder(pick: (payload: unknown) => string | null): Decoder {
  return (message) => {
    if (message.event !== 'message' && message.event !== 'token') {
      return defaultDecoder(message);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(message.data);
    } catch {
      return { type: 'error', message: 'Received malformed JSON from the stream' };
    }
    const text = pick(payload);
    return text === null ? { type: 'ignore' } : { type: 'token', text };
  };
}
