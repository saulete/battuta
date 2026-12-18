import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { writeTextAtomic } from './store.ts';

const FILE = 'token';

/** Reads the token, or null when there is none yet. */
export async function readToken(home: string): Promise<string | null> {
  try {
    const t = (await readFile(join(home, FILE), 'utf8')).trim();
    return t.length > 0 ? t : null;
  } catch {
    return null;
  }
}

/** The token lasts until rotated (spec 4). It lives in a 0600 file inside Battuta's folder. */
export async function loadOrCreateToken(home: string): Promise<string> {
  return (await readToken(home)) ?? rotateToken(home);
}

export async function rotateToken(home: string): Promise<string> {
  const token = randomBytes(32).toString('base64url');
  await writeTextAtomic(join(home, FILE), token + '\n', { mode: 0o600 });
  return token;
}

const SINCE_FILE = 'sessions-since';

/**
 * When every page session was last closed («Cerrar sesión en todos los dispositivos»), in ms; 0
 * only when the file is missing (never). An unreadable or damaged file fails closed: every session
 * issued until now is refused, since the time it held cannot be known. A time in the future (a clock
 * moved back) is taken as now, so new sign-ins are not refused until the clock catches up.
 */
export async function readSessionsSince(home: string, now = Date.now()): Promise<number> {
  let text: string;
  try {
    text = await readFile(join(home, SINCE_FILE), 'utf8');
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 0;
    console.error(`${SINCE_FILE}: unreadable (${(e as Error).message}); every page session issued until now is refused`);
    return now;
  }
  const n = Number(text.trim());
  if (!Number.isSafeInteger(n) || n <= 0) {
    console.error(`${SINCE_FILE}: damaged; every page session issued until now is refused`);
    return now;
  }
  return Math.min(n, now);
}

export async function writeSessionsSince(home: string, ms: number): Promise<void> {
  await writeTextAtomic(join(home, SINCE_FILE), `${ms}\n`, { mode: 0o600 });
}
