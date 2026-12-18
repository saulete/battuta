import { join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';

/**
 * The sessions whose person turned on «read and search without asking inside this folder».
 * It is a switch of that session and of that person, kept apart from the engine's rules; a session
 * that is gone leaves nothing here that can answer. A file of its own: an older Battuta never
 * applies it, and a newer one keeps its ids that are not known now. The manager of sessions says
 * which ids are still there; this file never reads its index (a damaged one is its business).
 */
const FileSchema = z.looseObject({ version: z.literal(1), sessions: z.array(z.unknown()).max(10_000).default([]) });
const ID = /^[A-Za-z0-9-]{1,100}$/;

export class SessionReads {
  private ids = new Set<string>();
  private readonly file: string;
  private saving: Promise<void> = Promise.resolve();

  constructor(home: string) {
    this.file = join(home, 'session-reads.json');
  }

  async load(): Promise<void> {
    const data = await readJson(this.file, FileSchema, () => ({ version: 1 as const, sessions: [] }));
    const ids = new Set(data.sessions.filter((x): x is string => typeof x === 'string' && ID.test(x)));
    const changed = ids.size !== data.sessions.length || data.sessions.some((x) => typeof x !== 'string');
    this.ids = ids;
    if (changed) await this.save();
  }

  has(id: string): boolean {
    return this.ids.has(id);
  }

  /** The manager's sessions: an id that is not one of them is no switch any more. Only after a complete load. */
  async prune(live: Iterable<string>): Promise<void> {
    const known = new Set(live);
    let changed = false;
    for (const id of [...this.ids]) {
      if (known.has(id)) continue;
      this.ids.delete(id);
      changed = true;
    }
    if (changed) await this.save();
  }

  async set(id: string, on: boolean): Promise<void> {
    if (on) this.ids.add(id);
    else this.ids.delete(id);
    await this.save();
  }

  flush(): Promise<void> {
    return this.saving;
  }

  private save(): Promise<void> {
    const data = { version: 1, sessions: [...this.ids] };
    this.saving = this.saving.then(() => writeJsonAtomic(this.file, data)).catch((e: unknown) => console.error('session-reads.json:', e));
    return this.saving;
  }
}
