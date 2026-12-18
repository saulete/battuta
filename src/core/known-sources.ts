import { join } from 'node:path';
import { createHmac, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { readJson, readTextFile, writeJsonAtomic, writeTextAtomic } from '../system/store.ts';
import { KNOWN_MAX, type KnownSources } from './sign-in-limit.ts';

/**
 * The addresses that signed in with the password lately, kept beside the token so that a restart or
 * an update does not forget them: the global cap would otherwise hold the owner's usual address
 * during an attack (spec 4, «Límites al entrar»). Only an HMAC of each address is written, keyed with
 * `sign-in-key` (0600, made once); 20 at most, each for 30 days. Neither file has a `.json` name, so
 * no backup or update copy takes them; a missing, broken or unreadable one is a list that starts
 * empty, never a refusal.
 */
export const KNOWN_FILE = 'sign-in-known';
export const KEY_FILE = 'sign-in-key';

const FileSchema = z.object({
  version: z.literal(1),
  known: z.array(z.object({ h: z.string().min(1).max(100), at: z.number() })).max(200),
});

export class StoredKnownSources implements KnownSources {
  private readonly home: string;
  private readonly knownMs: number;
  private readonly entries = new Map<string, number>();
  private key: Buffer = randomBytes(32);
  /** False when the key could not be read: the list then lives in memory only. */
  private keeps = true;
  private loading: Promise<void> | null = null;
  private saving: Promise<void> = Promise.resolve();

  constructor(opts: { home: string; knownMs: number }) {
    this.home = opts.home;
    this.knownMs = opts.knownMs;
  }

  /** Reads the key and the list once; later calls wait for the same read. */
  load(now: number): Promise<void> {
    this.loading ??= this.read(now);
    return this.loading;
  }

  has(source: string, now: number): boolean {
    const at = this.entries.get(this.hash(source));
    return at !== undefined && now - at <= this.knownMs;
  }

  add(source: string, now: number): void {
    const h = this.hash(source);
    this.entries.delete(h);
    this.entries.set(h, now);
    for (const [k, at] of this.entries) if (now - at > this.knownMs) this.entries.delete(k);
    while (this.entries.size > KNOWN_MAX) this.entries.delete(this.entries.keys().next().value!);
    if (!this.keeps) return;
    const known = [...this.entries].map(([k, at]) => ({ h: k, at }));
    this.saving = this.saving
      .then(() => writeJsonAtomic(join(this.home, KNOWN_FILE), { version: 1 as const, known }, { mode: 0o600 }))
      .catch((e: unknown) => console.error(`sign-in: known addresses not saved: ${(e as Error).message}`));
  }

  private hash(source: string): string {
    return createHmac('sha256', this.key).update(source).digest('base64url');
  }

  private async read(now: number): Promise<void> {
    let text: string | null;
    try {
      text = await readTextFile(join(this.home, KEY_FILE));
      if (text !== null && Buffer.from(text.trim(), 'base64url').length < 32) throw new Error('short key');
    } catch {
      console.error(`sign-in: ${KEY_FILE} unreadable, known addresses kept in memory only`);
      this.keeps = false;
      return;
    }
    if (text === null) {
      try {
        await writeTextAtomic(join(this.home, KEY_FILE), this.key.toString('base64url') + '\n', { mode: 0o600 });
      } catch {
        this.keeps = false;
      }
      return;
    }
    this.key = Buffer.from(text.trim(), 'base64url');
    try {
      const f = await readJson(join(this.home, KNOWN_FILE), FileSchema, () => ({ version: 1 as const, known: [] }), {
        onBroken: (copy) => console.error(`sign-in: ${KNOWN_FILE} unreadable, kept aside as ${copy}`),
      });
      for (const { h, at } of f.known.slice(-KNOWN_MAX)) if (now - at <= this.knownMs && at <= now) this.entries.set(h, at);
    } catch {
      // Unreadable now: the list starts empty and the next sign-in writes it again.
    }
  }
}
