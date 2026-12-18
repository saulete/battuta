import type { MailTagColor } from '../../../shared/mail.ts';

/**
 * A tag's name and the account's word for it. The name is the person's; the keyword is built from
 * it once and never changes, so a rename never writes a second label. IMAP keywords are
 * case-insensitive, so the encoding is base32 in lower case and nothing else: two names that only
 * differ in capitals get different digits, and no server sees one as the other.
 */
export const TAG_NAME_MAX = 40;
export const TAG_KEYWORD_MAX = 120;
export const TAG_COLORS: readonly MailTagColor[] = ['neutral', 'accent', 'green'];

const PREFIX = '$Battuta_';
const ALPHABET = 'abcdefghijklmnopqrstuvwxyz234567';
const KEYWORD_RE = /^\$battuta_[a-z2-7]+$/;

/** Why a name cannot be a tag: the routes and the screen word the code. */
export type MailTagNameProblem = 'empty' | 'long' | 'slash' | 'control' | 'keyword-long' | 'color';

/** The name as the person typed it, trimmed, or the reason it cannot be one. */
export function tagNameOf(raw: unknown): string | MailTagNameProblem {
  if (typeof raw !== 'string') return 'empty';
  const name = raw.trim().replace(/\s+/g, ' ');
  if (!name) return 'empty';
  if ([...name].length > TAG_NAME_MAX) return 'long';
  // A Gmail label with a slash would be another folder level, and the name no longer its own.
  if (name.includes('/')) return 'slash';
  if (/[\u0000-\u001f\u007f]/.test(name)) return 'control';
  if (keywordOf(name).length > TAG_KEYWORD_MAX) return 'keyword-long';
  return name;
}

export function colorOf(raw: unknown): MailTagColor | null {
  return TAG_COLORS.find((color) => color === raw) ?? null;
}

/** RFC 4648 base32, lower case and without padding: 5 bits of each UTF-8 byte, nothing else. */
function base32(text: string): string {
  const bytes = Buffer.from(text, 'utf8');
  let out = '';
  let bits = 0;
  let value = 0;
  for (const byte of bytes) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      out += ALPHABET[(value >>> (bits - 5)) & 31];
      bits -= 5;
    }
  }
  if (bits > 0) out += ALPHABET[(value << (5 - bits)) & 31];
  return out;
}

function unbase32(text: string): string | null {
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of text) {
    const at = ALPHABET.indexOf(ch);
    if (at < 0) return null;
    value = (value << 5) | at;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 255);
      bits -= 8;
    }
  }
  // The leftover bits of a well-formed encoding are zero; anything else is not one of ours.
  if (bits >= 5 || (value & ((1 << bits) - 1)) !== 0) return null;
  const decoded = Buffer.from(bytes).toString('utf8');
  // A round trip is the only proof: malformed UTF-8 and a wrong tail encode to something else.
  return base32(decoded) === text ? decoded : null;
}

/** `$Battuta_` and the name in base32: what the account keeps, fixed when the tag is made. */
export function keywordOf(name: string): string {
  return `${PREFIX}${base32(name)}`;
}

/** The name behind a keyword of Battuta's, or null for any other flag (seen, starred, another app's). */
export function nameOfKeyword(flag: string): string | null {
  const lower = flag.toLowerCase();
  if (!KEYWORD_RE.test(lower) || flag.length > TAG_KEYWORD_MAX) return null;
  const name = unbase32(lower.slice(PREFIX.length));
  return name && !name.includes('\u0000') ? name : null;
}

/** The keyword as a command may carry it: only what this module made, in one atom. */
export function checkedKeyword(keyword: string): string {
  if (!KEYWORD_RE.test(keyword.toLowerCase()) || keyword.length > TAG_KEYWORD_MAX) throw new Error('mail tag: bad keyword');
  return keyword;
}
