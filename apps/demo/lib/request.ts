import type { StreamRequest } from 'react-stream-kit';

export interface RequestOptions {
  /** Ask the mock server to drop this connection part-way through. */
  drop?: boolean;
}

export function buildStreamRequest(prompt: string, options: RequestOptions = {}): StreamRequest {
  const params = new URLSearchParams({ prompt });
  if (options.drop) params.set('drop', '1');
  return { url: `/api/stream?${params.toString()}` };
}
