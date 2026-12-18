import type { SessionRecord } from '../sessions-file.ts';
import { eraseSessionFiles } from '../../system/session-files-erase.ts';

/** A session erased for good, beyond its record: what its assistant keeps and what Battuta keeps of it. */

const SESSION_ID = /^[A-Za-z0-9-]{1,80}$/;

/** An entry of Battuta's trash as erasing reads it. */
export interface TrashEntryLike { sessionId: string; root?: string | undefined; moved: { from: string }[]; record: unknown }

export interface SessionKeptWiring {
  battutaHome: string;
  /** Each assistant's own erase (by its entry in the register): what it could not, as `<assistant>:<place>`. */
  assistants: { eraseSession(assistant: string, s: { id: string; assistantSessionId: string | null; cwd: string }): Promise<string[]> };
  trash: { eraseWhere(match: (e: TrashEntryLike) => boolean): Promise<number> };
  linked: { forget(sessionId: string): Promise<number> };
  builders: { purgeSession(sessionId: string): Promise<unknown> };
  recipeFilesDir: (sessionId: string) => string;
}

/**
 * A session erased for good, beyond its record: what its assistant keeps (by its own entry), and what
 * Battuta keeps of it in its data folder (its attachments, what it uploaded at launch, the files it
 * wrote, its start note for OpenCode, its recipe files, its links in Automatizar, its copies and its
 * entries in the trash). What could not be erased, as codes.
 */
export function sessionKeptEraser(d: SessionKeptWiring) {
  return async (r: Pick<SessionRecord, 'id' | 'assistant' | 'assistantSessionId' | 'cwd' | 'readable'>): Promise<string[]> => {
    const left = await d.assistants.eraseSession(r.assistant, { id: r.id, assistantSessionId: r.assistantSessionId ?? null, cwd: r.cwd });
    if (!SESSION_ID.test(r.id)) return left;
    left.push(...await eraseSessionFiles(d.battutaHome, r, d.recipeFilesDir(r.id)));
    const gone = async (what: string, run: () => Promise<unknown>) => { try { await run(); } catch { left.push(`battuta:${what}`); } };
    await gone('automation', () => d.builders.purgeSession(r.id));
    // Its copies go to the trash first (one queue), then everything of it there goes for good.
    await gone('copies', () => d.linked.forget(r.id));
    await gone('trash', () => d.trash.eraseWhere((e) => e.sessionId === r.id));
    return left;
  };
}
