import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * The bytes of the versions a routine replaced (core/flows/kept.ts), in Battuta's data folder and
 * never in the person's: one folder per routine (named by a hash of its id, so an id is never a
 * path) and one file per sha256, so the same bytes kept twice take the space once. Written under a
 * temporary name and then put in place in one step; private to the person (0600 and 0700).
 */

const SHA = /^[0-9a-f]{64}$/;
const routineDir = (home: string, routine: string) => join(home, createHash('sha256').update(routine).digest('hex').slice(0, 32));

export class KeptBytesFolder {
  readonly #home: string;
  constructor(home: string) { this.#home = home; }

  async put(routine: string, sha256: string, bytes: Buffer): Promise<void> {
    if (!SHA.test(sha256)) throw new Error('not a sha256');
    const dir = routineDir(this.#home, routine);
    const dest = join(dir, sha256);
    if (await this.get(routine, sha256)) return;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const temp = join(dir, `.${randomBytes(6).toString('hex')}.part`);
    await writeFile(temp, bytes, { flag: 'wx', mode: 0o600 });
    try { await rename(temp, dest); } finally { await rm(temp, { force: true }); }
  }

  /** The bytes kept under this sha256, or null when they are not there or are not what the name says. */
  async get(routine: string, sha256: string): Promise<Buffer | null> {
    if (!SHA.test(sha256)) return null;
    const bytes = await readFile(join(routineDir(this.#home, routine), sha256)).catch(() => null);
    return bytes && createHash('sha256').update(bytes).digest('hex') === sha256 ? bytes : null;
  }

  /** Every sha256 kept for a routine, and the parts left by a write that was cut. */
  async list(routine: string): Promise<{ kept: string[]; parts: string[] }> {
    const names = await readdir(routineDir(this.#home, routine)).catch(() => [] as string[]);
    return { kept: names.filter((n) => SHA.test(n)), parts: names.filter((n) => n.endsWith('.part')) };
  }

  async drop(routine: string, name: string): Promise<void> {
    if (!SHA.test(name) && !/^\.[0-9a-f]{12}\.part$/.test(name)) return;
    await rm(join(routineDir(this.#home, routine), name), { force: true });
  }
}
