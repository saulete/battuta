import type { ConversationReader, ConversationRef } from './conversation-reader.ts';
import { appendedToEvents } from '../engine/transcript.ts';
import type { EngineEvent } from '../shared/events.ts';

const CAP = 4 * 1024 * 1024;

/**
 * «Abierta también fuera»: what another process appends to a session's transcript.
 * The first read keeps the lines written since that process registered (from the last 4 MB); then
 * only the bytes after the last read, and nothing is read while the file has not grown (a fstat
 * every 2 s). Transcripts reach hundreds of MB, so a window that slides would lose lines; a byte
 * offset does not, and a branch the other process goes back to is just more appended lines. A file
 * that shrank or was replaced starts again at its end.
 */
export function transcriptFollower(reader: ConversationReader, cap = CAP) {
  const known = new Map<string, { at: ConversationRef; id: string }>();
  return async (sessionId: string, from: { offset: number } | { sinceMs: number }): Promise<{ offset: number; events: EngineEvent[] } | null> => {
    const k = 'offset' in from ? known.get(sessionId) : undefined;
    const found = k ? null : await reader.find(sessionId);
    const at = k?.at ?? found;
    if (!at) return null;
    const start = 'offset' in from ? from.offset : Math.max(0, (found?.size ?? 0) - cap);
    const r = await reader.readFrom(at, start, cap);
    known.set(sessionId, { at, id: r.id });
    if ((k && k.id !== r.id) || r.size < start) return { offset: r.size, events: [] };
    // A first read from the middle of the file starts on a cut line: it does not parse and is left out.
    return { offset: r.end, events: appendedToEvents(r.lines, 'sinceMs' in from ? from.sinceMs : undefined) };
  };
}
