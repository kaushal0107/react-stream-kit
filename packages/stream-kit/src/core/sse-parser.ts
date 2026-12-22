import type { SSEMessage } from './types';

/**
 * Incremental parser for the `text/event-stream` format, following the WHATWG
 * HTML spec: handles CR, LF and CRLF line endings (including a CRLF split
 * across chunks), multi-line `data`, comments, `id` persistence and `retry`.
 */
export class SSEParser {
  private buffer = '';
  private data = '';
  private hasData = false;
  private eventType = '';
  private lastEventId = '';
  private retry: number | undefined;
  private started = false;

  /** Feed a decoded text chunk and receive any events it completed. */
  feed(chunk: string): SSEMessage[] {
    let input = chunk;
    if (!this.started && input.length > 0) {
      this.started = true;
      if (input.charCodeAt(0) === 0xfeff) input = input.slice(1);
    }
    this.buffer += input;

    const out: SSEMessage[] = [];
    const buf = this.buffer;
    let pos = 0;

    while (pos < buf.length) {
      let end = -1;
      let next = -1;
      for (let i = pos; i < buf.length; i++) {
        const ch = buf[i];
        if (ch === '\n') {
          end = i;
          next = i + 1;
          break;
        }
        if (ch === '\r') {
          // A trailing CR may be the first half of a CRLF split across chunks.
          if (i + 1 >= buf.length) break;
          end = i;
          next = buf[i + 1] === '\n' ? i + 2 : i + 1;
          break;
        }
      }
      if (end === -1) break;
      this.processLine(buf.slice(pos, end), out);
      pos = next;
    }

    this.buffer = buf.slice(pos);
    return out;
  }

  /**
   * Signal end of input. A lone trailing CR is treated as a line ending; an
   * event that never saw its terminating blank line is discarded, per spec.
   */
  end(): SSEMessage[] {
    const out: SSEMessage[] = [];
    if (this.buffer.endsWith('\r')) {
      this.processLine(this.buffer.slice(0, -1), out);
    }
    this.buffer = '';
    this.data = '';
    this.hasData = false;
    this.eventType = '';
    return out;
  }

  private processLine(line: string, out: SSEMessage[]): void {
    if (line === '') {
      this.dispatch(out);
      return;
    }
    if (line.startsWith(':')) return;

    const colon = line.indexOf(':');
    let field: string;
    let value: string;
    if (colon === -1) {
      field = line;
      value = '';
    } else {
      field = line.slice(0, colon);
      value = line.slice(colon + 1);
      if (value.startsWith(' ')) value = value.slice(1);
    }

    switch (field) {
      case 'event':
        this.eventType = value;
        break;
      case 'data':
        this.data = this.hasData ? `${this.data}\n${value}` : value;
        this.hasData = true;
        break;
      case 'id':
        if (!value.includes('\0')) this.lastEventId = value;
        break;
      case 'retry':
        if (/^\d+$/.test(value)) this.retry = Number(value);
        break;
      default:
        break;
    }
  }

  private dispatch(out: SSEMessage[]): void {
    if (this.hasData) {
      out.push({
        event: this.eventType || 'message',
        data: this.data,
        id: this.lastEventId === '' ? undefined : this.lastEventId,
        retry: this.retry,
      });
    }
    this.data = '';
    this.hasData = false;
    this.eventType = '';
  }
}

/** Parse a complete event-stream payload in one go. Handy for tests and fixtures. */
export function parseSSE(text: string): SSEMessage[] {
  const parser = new SSEParser();
  return [...parser.feed(text), ...parser.end()];
}
