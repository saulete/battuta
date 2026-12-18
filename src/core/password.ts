import { join } from 'node:path';
import { z } from 'zod';
import { ensureDir, readJson, writeJsonAtomic } from '../system/store.ts';
import { hashPassword, passwordProblem, verifyPassword } from '../system/password.ts';
import { AttemptLimit } from './sign-in-limit.ts';
import { StoredKnownSources } from './known-sources.ts';

/** The hash of the installation's password, in the server's own folder; never the password. */
export const PASSWORD_FILE = 'password.json';

const FileSchema = z.object({ version: z.literal(1), hash: z.string().min(1).max(500) });
type File = z.infer<typeof FileSchema>;
const EMPTY: File = { version: 1, hash: '' };

/** Failed sign-ins allowed per window before answering «too many» (spec 4): per address, and in all. */
const MAX_FAILURES = 5;
const MAX_FAILURES_ALL = 30;
const FAILURE_WINDOW_MS = 10 * 60_000;
/** How long an address that signed in stays out of the global cap. */
const KNOWN_MS = 30 * 24 * 60 * 60_000;

export type PasswordCheck = 'ok' | 'wrong' | 'too-many' | 'not-configured';

/**
 * The installation's password: one secret, no user name (Battuta in one-person mode has one data
 * folder and one page session). It lives beside the token and the passkeys, read for each attempt
 * so `set-password` takes effect without a restart. A missing or unreadable file means the lock
 * screen does not offer it; a broken one is set aside by `readJson`, never used.
 */
export class PasswordLogin {
  private readonly file: string;
  private readonly limit: AttemptLimit;
  /** The hash last seen: a new password is a new key, so it starts with no failures against it. */
  private lastHash = '';
  /**
   * One hash checked at a time: scrypt runs in Node's small thread pool, and a burst of attempts
   * would hold it from the file reads every other request needs.
   */
  private turn: Promise<unknown> = Promise.resolve();

  private readonly known: StoredKnownSources;
  private readonly now: () => number;

  constructor(opts: { home: string; now?: () => number }) {
    this.file = join(opts.home, PASSWORD_FILE);
    this.now = opts.now ?? Date.now;
    this.known = new StoredKnownSources({ home: opts.home, knownMs: KNOWN_MS });
    this.limit = new AttemptLimit({ perSource: MAX_FAILURES, global: MAX_FAILURES_ALL, windowMs: FAILURE_WINDOW_MS, knownMs: KNOWN_MS, known: this.known, now: this.now });
  }

  /** The hash; '' when there is none (missing or broken file); null when it cannot be read now. */
  private async stored(): Promise<string | null> {
    try {
      const f = await readJson(this.file, FileSchema, () => EMPTY, {
        onBroken: (copy) => console.error(`password: unreadable, kept aside as ${copy}`),
      });
      return f.hash;
    } catch (e) {
      console.error(`password: cannot be read now: ${(e as Error).message}`);
      return null;
    }
  }

  async configured(): Promise<boolean> {
    return !!(await this.stored());
  }

  /** One attempt from `source` (the address it came from): the password, or why it cannot be used now. */
  async check(password: string, source: string): Promise<PasswordCheck> {
    const stored = await this.stored();
    // A passing read error says nothing about the password: the failures counted so far stay.
    if (stored === null) throw new Error('password: cannot be read now');
    if (stored) await this.known.load(this.now());
    if (stored !== this.lastHash) {
      this.lastHash = stored;
      this.limit.reset();
    }
    const attempt = this.limit.begin(source);
    if (!attempt) return 'too-many';
    if (!stored) { attempt.free(); return 'not-configured'; }
    let right: boolean;
    try {
      const verified = this.turn.then(() => verifyPassword(stored, password));
      this.turn = verified.catch(() => {});
      right = await verified;
    } catch (e) {
      attempt.free();
      throw e;
    }
    if (!right) { attempt.count(); return 'wrong'; }
    attempt.clear();
    return 'ok';
  }
}

/** Writes a new password hash, 0600, in the installation's own folder. */
export async function setPassword(home: string, password: string): Promise<void> {
  const problem = passwordProblem(password);
  if (problem) throw new Error(`password: ${problem}`);
  await ensureDir(home);
  await writeJsonAtomic(join(home, PASSWORD_FILE), { version: 1 as const, hash: await hashPassword(password) }, { mode: 0o600 });
}
