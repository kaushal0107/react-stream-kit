import { useCallback, useEffect, useMemo, useRef } from 'react';
import type { StreamManager, StreamRequest, StreamSnapshot } from 'react-stream-kit';
import { useStreamManager } from './context';
import { useStream, type UseStreamResult } from './use-stream';

export interface UseConversationStreamOptions<TInput> {
  /** Builds the request for an input. Called on `send` and `regenerate`. */
  request: (input: TInput, conversationId: string) => StreamRequest;
  manager?: StreamManager;
  abortOnUnmount?: boolean;
}

export interface UseConversationStreamResult<TInput> extends Omit<
  UseStreamResult,
  'input' | 'start'
> {
  /** The input that produced the current response. */
  input: TInput | undefined;
  /** Start a new response for `input`, replacing any in-flight one. */
  send: (input: TInput) => Promise<StreamSnapshot>;
  /** Restart the current response from scratch with the same input. */
  regenerate: () => Promise<StreamSnapshot>;
}

/**
 * Chat-shaped wrapper around `useStream`: one live response per conversation
 * id. Switching `conversationId` simply points the hook at another stream,
 * so a response keeps streaming in the background while you look elsewhere.
 */
export function useConversationStream<TInput = string>(
  conversationId: string,
  options: UseConversationStreamOptions<TInput>,
): UseConversationStreamResult<TInput> {
  const { request, abortOnUnmount = false } = options;
  const contextManager = useStreamManager();
  const manager = options.manager ?? contextManager;
  const stream = useStream(conversationId, { manager, abortOnUnmount });
  const { start } = stream;
  const input = stream.input as TInput | undefined;

  // Always call the latest request builder without re-creating callbacks.
  const requestRef = useRef(request);
  useEffect(() => {
    requestRef.current = request;
  });

  const send = useCallback(
    (next: TInput) => start(requestRef.current(next, conversationId), { input: next }),
    [start, conversationId],
  );

  const regenerate = useCallback(() => {
    if (input === undefined) return Promise.resolve(manager.getSnapshot(conversationId));
    return send(input);
  }, [input, send, manager, conversationId]);

  return useMemo(
    () => ({ ...withoutStart(stream), input, send, regenerate }),
    [stream, input, send, regenerate],
  );
}

function withoutStart(stream: UseStreamResult): Omit<UseStreamResult, 'start'> {
  const copy: Partial<UseStreamResult> = { ...stream };
  delete copy.start;
  return copy as Omit<UseStreamResult, 'start'>;
}
