import { createHash } from 'node:crypto';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { realSpelling } from '../system/fsinfo.ts';

/**
 * The files `export_file` wrote (spec 6), in the person's data folder (`exported-files.json`,
 * under `Paths`, so each person has their own list): where, and the SHA-256 of what was written.
 * `replace: true` is only taken for a file on this list that is still exactly what the tool wrote:
 * one the person or a session changed since, or any other file, is never written over. The newest
 * `max` are kept; a file that falls off the list is simply not replaced any more.
 */
const Entry = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), at: z.number() });
const File = z.object({ version: z.literal(1), files: z.record(z.string(), Entry) });
type Data = z.infer<typeof File>;

export const sha256 = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');

export class ExportedFiles {
  private files = new Map<string, z.infer<typeof Entry>>();
  private saving: Promise<void> = Promise.resolve();
  private readonly file: string;
  private readonly max: number;
  private readonly now: () => number;

  constructor(o: { file: string; max?: number; now?: () => number }) {
    this.file = o.file;
    this.max = o.max ?? 5000;
    this.now = o.now ?? Date.now;
  }

  async load(): Promise<void> {
    try {
      const data = await readJson<Data>(this.file, File, () => ({ version: 1, files: {} }));
      this.files = new Map(Object.entries(data.files));
    } catch (e) {
      // Unreadable: nothing is taken as the tool's, so nothing is replaced.
      console.error('exported-files.json:', e);
      this.files = new Map();
    }
  }

  /** Whether `abs` is a file the tool wrote and holds, still, what it wrote. */
  owns(abs: string, current: Uint8Array): boolean {
    return this.files.get(realSpelling(abs))?.sha256 === sha256(current);
  }

  /** A file the tool just wrote. */
  async record(abs: string, data: Uint8Array): Promise<void> {
    const key = realSpelling(abs);
    this.files.delete(key);
    this.files.set(key, { sha256: sha256(data), at: this.now() });
    while (this.files.size > this.max) this.files.delete(this.files.keys().next().value!);
    const snapshot: Data = { version: 1, files: Object.fromEntries(this.files) };
    this.saving = this.saving.catch(() => {}).then(() => writeJsonAtomic(this.file, snapshot));
    await this.saving;
  }
}
