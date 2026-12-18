import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { join } from 'node:path';
import { z } from 'zod';
import { readJson, removeFileQueued, writeJsonAtomic } from './store.ts';

/**
 * The read-only token that feeds the routine calendar to other calendars (spec 6). The
 * address a client pastes cannot carry a page session, so it carries its own token: 32 random bytes
 * in base64url, shown once to the person and kept here as its SHA-256 only. A leak of the file does
 * not hand out the link; revoking it deletes the file.
 *
 * One link at a time: issuing another replaces the hash, so the old address stops working. The file
 * is `<battutaHome>/calendar-token.json`, `{ version, createdAt, hash }`, written 0600. A broken file
 * is set aside by `readJson` and the link is then «none».
 */

const TokenFileSchema = z.object({
  version: z.literal(1),
  createdAt: z.number(),
  hash: z.string().regex(/^[0-9a-f]{64}$/),
});
type TokenFile = z.infer<typeof TokenFileSchema>;

const hashOf = (token: string): string => createHash('sha256').update(token).digest('hex');

/** Two SHA-256 hex digests, compared in constant time (both are 32 bytes once decoded). */
function sameHash(a: string, b: string): boolean {
  const x = Buffer.from(a, 'hex');
  const y = Buffer.from(b, 'hex');
  return x.length === y.length && timingSafeEqual(x, y);
}

export class CalendarTokenStore {
  private readonly file: string;
  /**
   * The token of this run, kept in memory only (the file keeps its hash): while Battuta lives, the
   * page can show the address again. After a restart the link still works, but only its hash is
   * left, so the address cannot be rebuilt: it has to be revoked and made again to see it.
   */
  private current: { token: string; createdAt: number } | null = null;
  /**
   * Bumped by every issue and revoke: an issue only keeps its token in memory if nothing else ran
   * after it, so a revoke that overlaps an issue cannot leave the token behind in memory.
   */
  private generation = 0;
  /**
   * The hash on disk, kept after the first look: `undefined` not read yet, `null` no link,
   * `{ hash, createdAt }` a link. The route that checks a token is public, so a wrong token must not
   * cost a disk read, and a calendar refreshing the feed must not either: one read per run of Battuta.
   */
  private loaded: { hash: string; createdAt: number } | null | undefined = undefined;

  constructor(home: string) {
    this.file = join(home, 'calendar-token.json');
  }

  private load(): Promise<TokenFile | null> {
    // A broken file is renamed aside by readJson and the link is «none» until one is made again.
    return readJson(this.file, TokenFileSchema.nullable(), () => null, { onBroken: () => {} });
  }

  /** The hash and when it was made, read once. A look that races an issue or a revoke reads again. */
  private async loadedOrRead(): Promise<{ hash: string; createdAt: number } | null> {
    if (this.loaded !== undefined) return this.loaded;
    const generation = this.generation;
    const data = await this.load();
    // An issue or a revoke that ran while reading owns the state now (it set it itself).
    if (this.generation === generation && this.loaded === undefined) {
      this.loaded = data === null ? null : { hash: data.hash, createdAt: data.createdAt };
    }
    return this.loaded ?? null;
  }

  /** What there is now: when it was made and, if this run made it, its address. Null without a link. */
  async view(): Promise<{ token: string | null; createdAt: number } | null> {
    const data = await this.loadedOrRead();
    if (!data) return null;
    return { token: this.current?.token ?? null, createdAt: data.createdAt };
  }

  /** Makes a new token (replacing the old one) and returns it; only now is the raw value known. */
  async issue(now = Date.now()): Promise<{ token: string; createdAt: number }> {
    const generation = ++this.generation;
    const token = randomBytes(32).toString('base64url');
    const hash = hashOf(token);
    await writeJsonAtomic(this.file, { version: 1, createdAt: now, hash }, { mode: 0o600 });
    // A revoke (or another issue) that overlapped this one owns the state now.
    if (this.generation === generation) {
      this.current = { token, createdAt: now };
      this.loaded = { hash, createdAt: now };
    }
    return { token, createdAt: now };
  }

  /** Whether `token` is the link's. Wrong or malformed: false, in the same time either way. */
  async verify(token: string): Promise<boolean> {
    const data = await this.loadedOrRead();
    return data !== null && sameHash(hashOf(token), data.hash);
  }

  /** Revokes the link: the address stops working now, even if an issue was still being written. */
  async revoke(): Promise<void> {
    this.generation += 1;
    this.current = null;
    this.loaded = null;
    await removeFileQueued(this.file);
  }
}
