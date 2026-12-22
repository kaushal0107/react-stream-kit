/**
 * Canned responses for the mock stream. The demo never calls a real model or
 * any external API: answers are picked deterministically from the prompt.
 */
const RESPONSES = [
  `Back-pressure is what happens when a consumer cannot keep up with a producer. In a streaming UI the producer is the network and the consumer is React. If every token triggers a render, a fast stream can queue hundreds of renders per second and the main thread falls behind.

The fix is to buffer tokens and flush them at most once per animation frame. The user still sees text appear smoothly, but React renders sixty times a second instead of six hundred.`,
  `Naive streaming code usually keeps the stream inside a component: a useEffect opens a connection and appends tokens to local state. That works until the component unmounts. Switch conversations, and the effect cleanup either aborts the request or leaves a callback writing into state that no longer exists.

Moving the stream out of React fixes it. A manager keyed by conversation id owns the connection, and components merely subscribe. Unmounting stops the subscription, not the stream.`,
  `Reconnecting quietly,
the stream picks up mid-sentence,
no word said twice.

Each event carries an id. When the connection drops, the client waits a moment with exponential backoff, then reconnects and sends the last id it applied. The server resumes from there, and anything replayed twice is dropped on arrival.`,
  `Last-Event-ID is a header defined by the Server-Sent Events spec. Every event can carry an id field, and a client that reconnects sends the most recent id back so the server knows where to resume.

EventSource does this automatically, but only with its own retry policy. A fetch based client can send the same header, which keeps resume behaviour consistent with retries, timeouts and stop controls.`,
  `Concurrent streams are mostly a bookkeeping problem. Each stream needs its own buffer, status and abort controller, and none of them should block the others. Keying everything by id makes this straightforward: starting a stream for one conversation never touches another.

A concurrency limit is still useful. Browsers cap connections per origin, so extra streams can wait in a queue and start as soon as a slot frees up.`,
];

export const SUGGESTED_PROMPTS = [
  'Why do streaming UIs break when I switch conversations?',
  'Explain back-pressure in one minute',
  'Write a haiku about reconnecting',
  'What is Last-Event-ID for?',
  'How do concurrent streams stay independent?',
] as const;

function hash(text: string): number {
  let h = 2166136261;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

/** Pick a response for a prompt. Same prompt, same answer. */
export function responseFor(prompt: string): string {
  const normalized = prompt.trim().toLowerCase();
  const keywordMatches: Array<[RegExp, number]> = [
    [/back.?pressure|batch|render/, 0],
    [/switch|remount|unmount|break/, 1],
    [/haiku|reconnect|poem/, 2],
    [/last.?event|resume|header/, 3],
    [/concurren|parallel|multiple|independent/, 4],
  ];
  for (const [pattern, index] of keywordMatches) {
    if (pattern.test(normalized)) return RESPONSES[index] ?? '';
  }
  return RESPONSES[hash(normalized) % RESPONSES.length] ?? '';
}

/** Split text into word-sized tokens, keeping whitespace attached. */
export function tokenize(text: string): string[] {
  return text.match(/\s*\S+/g) ?? [];
}

/** Small deterministic PRNG (mulberry32) for repeatable jitter. */
export function createRandom(seed: string): () => number {
  let state = hash(seed);
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
