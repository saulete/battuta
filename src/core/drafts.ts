import { join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';

/**
 * What the page may send for one box: a sanity limit, far above any message (200 000).
 * Never applied to what Battuta joins itself (the queue on closing, what a session had when it was
 * let go): that is kept whole, and the file loads it whatever its length.
 */
export const MAX_DRAFT = 2 * 1024 * 1024;

/** Validated one by one on load: one bad value is skipped, never the whole file. */
const File = z.object({ version: z.literal(1), drafts: z.record(z.string(), z.unknown()) });

/** What was being written in each session's box (spec 6): kept in ~/.battuta/drafts.json, so it survives a reload or another tab. */
export class Drafts {
  private drafts: Record<string, string> = {};
  private readonly file: string;
  private saving: Promise<void> = Promise.resolve();

  constructor(home: string) {
    this.file = join(home, 'drafts.json');
  }

  async load(): Promise<void> {
    const raw = (await readJson(this.file, File, () => ({ version: 1 as const, drafts: {} }))).drafts;
    this.drafts = {};
    for (const [id, text] of Object.entries(raw)) {
      if (typeof text === 'string') this.drafts[id] = text;
      else console.error('drafts.json: skipped a draft that is not text');
    }
  }

  all(): Record<string, string> {
    return { ...this.drafts };
  }

  set(id: string, text: string): Promise<void> {
    if (text.trim()) this.drafts[id] = text;
    else delete this.drafts[id];
    const data = { version: 1, drafts: this.drafts };
    // The chain keeps going after a failure; the caller still hears about it.
    const write = this.saving.then(() => writeJsonAtomic(this.file, data));
    this.saving = write.catch((e: unknown) => console.error('drafts.json:', e));
    return write;
  }

  /** Adds `text` after what the box already has (a blank line between): nothing written is lost. */
  append(id: string, text: string): Promise<void> {
    const before = this.drafts[id];
    return this.set(id, before?.trim() ? `${before}\n\n${text}` : text);
  }

  flush(): Promise<void> {
    return this.saving;
  }
}
