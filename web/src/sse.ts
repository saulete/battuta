/** A tiny server-sent events parser (the stream is read with fetch to carry the session header). */
export interface SseMessage { id?: string; event: string; data: string }

/** Splits an SSE byte stream into messages. Returns the parsed messages and the unfinished rest. */
export function parseSse(buffer: string): { messages: SseMessage[]; rest: string } {
  const messages: SseMessage[] = [];
  const blocks = buffer.split('\n\n');
  const rest = blocks.pop() ?? '';
  for (const block of blocks) {
    const m: SseMessage = { event: 'message', data: '' };
    const data: string[] = [];
    for (const line of block.split('\n')) {
      if (line.startsWith(':')) continue;
      const i = line.indexOf(':');
      const field = i < 0 ? line : line.slice(0, i);
      const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
      if (field === 'event') m.event = value;
      else if (field === 'data') data.push(value);
      else if (field === 'id') m.id = value;
    }
    m.data = data.join('\n');
    if (m.data || m.event !== 'message') messages.push(m);
  }
  return { messages, rest };
}
