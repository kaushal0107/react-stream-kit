import { describe, expect, it } from 'vitest';
import { parseSSE, SSEParser } from '../../src/core/sse-parser';

describe('SSEParser', () => {
  it('parses a simple event with default type', () => {
    expect(parseSSE('data: hello\n\n')).toEqual([
      { event: 'message', data: 'hello', id: undefined, retry: undefined },
    ]);
  });

  it('parses named events, ids and retry hints', () => {
    const [message] = parseSSE('retry: 1500\nid: 7\nevent: token\ndata: Hi\n\n');
    expect(message).toEqual({ event: 'token', data: 'Hi', id: '7', retry: 1500 });
  });

  it('joins multi-line data with newlines', () => {
    expect(parseSSE('data: line one\ndata: line two\ndata:\n\n')[0]?.data).toBe(
      'line one\nline two\n',
    );
  });

  it('strips exactly one leading space from values', () => {
    expect(parseSSE('data:  two spaces\n\n')[0]?.data).toBe(' two spaces');
    expect(parseSSE('data:none\n\n')[0]?.data).toBe('none');
  });

  it('supports CRLF, CR and LF line endings', () => {
    expect(parseSSE('data: a\r\n\r\ndata: b\r\rdata: c\n\n').map((m) => m.data)).toEqual([
      'a',
      'b',
      'c',
    ]);
  });

  it('handles a CRLF split across chunks without emitting a phantom blank line', () => {
    const parser = new SSEParser();
    expect(parser.feed('data: a\r')).toEqual([]);
    expect(parser.feed('\ndata: b\r\n\r\n').map((m) => m.data)).toEqual(['a\nb']);
  });

  it('buffers partial lines across arbitrary chunk boundaries', () => {
    const payload = 'id: 1\nevent: token\ndata: Hello\n\nid: 2\ndata: World\n\n';
    const parser = new SSEParser();
    const out = Array.from(payload, (char) => parser.feed(char)).flat();
    expect(out.map((m) => [m.id, m.data])).toEqual([
      ['1', 'Hello'],
      ['2', 'World'],
    ]);
  });

  it('ignores comments and unknown fields', () => {
    expect(parseSSE(': keep-alive\nfoo: bar\ndata: x\n\n')).toHaveLength(1);
  });

  it('treats a line without a colon as a field with an empty value', () => {
    expect(parseSSE('data\n\n')[0]?.data).toBe('');
  });

  it('does not dispatch events without data, and resets the event type', () => {
    expect(parseSSE('event: token\n\ndata: x\n\n')).toEqual([
      { event: 'message', data: 'x', id: undefined, retry: undefined },
    ]);
  });

  it('persists the last event id across events and allows clearing it', () => {
    const ids = parseSSE('id: 5\ndata: a\n\ndata: b\n\nid\ndata: c\n\n').map((m) => m.id);
    expect(ids).toEqual(['5', '5', undefined]);
  });

  it('ignores ids containing NUL and non-numeric retry values', () => {
    const [message] = parseSSE('id: 1\nid: bad\0id\nretry: soon\ndata: x\n\n');
    expect(message?.id).toBe('1');
    expect(message?.retry).toBeUndefined();
  });

  it('strips a leading byte order mark only at the start of the stream', () => {
    const parser = new SSEParser();
    expect(parser.feed('﻿data: a\n\n')[0]?.data).toBe('a');
    expect(parser.feed('data: ﻿b\n\n')[0]?.data).toBe('﻿b');
  });

  it('discards an unterminated event at end of input', () => {
    const parser = new SSEParser();
    expect(parser.feed('data: complete\n\ndata: partial')).toHaveLength(1);
    expect(parser.end()).toEqual([]);
  });

  it('treats a trailing CR at end of input as a line ending', () => {
    const parser = new SSEParser();
    expect(parser.feed('data: a\n\r')).toEqual([]);
    expect(parser.end().map((m) => m.data)).toEqual(['a']);
  });

  it('can be reused after end()', () => {
    const parser = new SSEParser();
    parser.feed('data: stale');
    parser.end();
    expect(parser.feed('data: fresh\n\n')[0]?.data).toBe('fresh');
  });
});
