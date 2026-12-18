import { randomBytes, scrypt as scryptCallback, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import { promisify } from 'node:util';

/**
 * The password of a Battuta reached from outside (spec 4, server phase): one per installation, no
 * user name. What is kept is a scrypt hash with its salt and parameters, never the password.
 *
 * The parameters are the ones written here: N 2^15, r 8, p 1 (about 32 MB and a tenth of a second
 * on a small server). A hash read from disk is checked against the same bounds before it is used, so
 * a damaged or edited file cannot ask for unbounded memory or time.
 */
export const PASSWORD_MIN = 8;
export const PASSWORD_MAX = 200;

const N = 2 ** 15;
const R = 8;
const P = 1;
const KEY_LEN = 32;
const SALT_LEN = 16;
const MAX_MEM = 256 * 1024 * 1024;

const derive = promisify(scryptCallback) as (
  password: Buffer, salt: Buffer, keylen: number, options: ScryptOptions,
) => Promise<Buffer>;

/** Why a password cannot be kept, or null when it can. */
export function passwordProblem(password: string): 'short' | 'long' | null {
  if (password.length < PASSWORD_MIN) return 'short';
  if (password.length > PASSWORD_MAX) return 'long';
  return null;
}

/** A new hash for this password: `scrypt$N$r$p$salt$hash`, both base64url. */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(SALT_LEN);
  const hash = await derive(Buffer.from(password, 'utf8'), salt, KEY_LEN, { N, r: R, p: P, maxmem: MAX_MEM });
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64url')}$${hash.toString('base64url')}`;
}

/** Whether `password` is the one this hash was made for; false for any malformed or unsafe hash. */
export async function verifyPassword(stored: string, password: string): Promise<boolean> {
  const parts = stored.split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const [, nRaw, rRaw, pRaw, saltRaw, hashRaw] = parts as [string, string, string, string, string, string];
  const n = Number(nRaw);
  const r = Number(rRaw);
  const p = Number(pRaw);
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  // The bounds of what this file may ask for: the ones hashPassword writes, and no more.
  if (n < 2 ** 14 || n > 2 ** 17 || (n & (n - 1)) !== 0 || r < 1 || r > 16 || p < 1 || p > 4) return false;
  const salt = Buffer.from(saltRaw, 'base64url');
  const expected = Buffer.from(hashRaw, 'base64url');
  if (salt.length < SALT_LEN || salt.length > 64 || expected.length !== KEY_LEN) return false;
  try {
    const actual = await derive(Buffer.from(password, 'utf8'), salt, expected.length, { N: n, r, p, maxmem: MAX_MEM });
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}
