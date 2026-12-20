import { ImapError, type ImapErrorCode } from './imap-error.ts';
import type { ImapExamine, ImapFetch, ImapFetchMeta, MailFolder } from './imap.ts';

/** One untagged answer line, with its literal and the text that follows it. */
export interface Response { text: string; literal?: Buffer; tail?: string }
/** The tagged answer of one command, with every untagged line before it. */
export interface Status { status: 'OK' | 'NO' | 'BAD'; text: string; untagged: Response[] }

/** The words of a parenthesised list (flags, capabilities): no empty pieces. */
function words(value: string | undefined): string[] {
  return (value ?? '').trim().split(/\s+/).filter(Boolean);
}

/** The capabilities of an untagged `* CAPABILITY` line, or null when the line is not one. */
export function capabilitiesFromReply(line: string): string[] | null {
  const m = /^\* CAPABILITY (.*)$/.exec(line);
  return m ? words(m[1]) : null;
}

/** The capabilities of the greeting's `[CAPABILITY …]` response code, or null when it has none. */
export function capabilityFromGreeting(line: string): string[] | null {
  const m = /\[CAPABILITY ([^\]]+)\]/.exec(line);
  return m ? words(m[1]) : null;
}

/** One mailbox of `* LIST (flags) "delimiter" name`, or null for a line that is not one. */
export function parseListLine(line: string): MailFolder | null {
  const m = /^\* LIST \(([^)]*)\) (?:"((?:[^"\\]|\\.)*)"|NIL) (.+)$/.exec(line);
  if (!m) return null;
  const flags = words(m[1]).map((f) => f.toUpperCase());
  const delimiter = m[2] === undefined ? null : m[2].replace(/\\(.)/g, '$1');
  const raw = m[3]!.trim();
  const name = raw.startsWith('"') && raw.endsWith('"') ? raw.slice(1, -1).replace(/\\(.)/g, '$1') : raw;
  return name ? { name, flags, delimiter } : null;
}

export function parseFolders(lines: readonly Response[]): MailFolder[] {
  const folders: MailFolder[] = [];
  for (const line of lines) {
    const folder = parseListLine(line.text);
    if (folder) folders.push(folder);
  }
  return folders;
}

/**
 * What an EXAMINE or SELECT reply says: the count, the flags, the epoch and the next UID, with
 * CONDSTORE's HIGHESTMODSEQ (or NOMODSEQ) and the PERMANENTFLAGS when the server gives them.
 */
export function parseExamine(lines: readonly Response[]): ImapExamine {
  let exists = 0;
  let uidValidity = 0;
  let uidNext = 0;
  let flags: string[] = [];
  let highestModSeq: string | undefined, permanentFlags: string[] | undefined;
  for (const line of lines) {
    const h = /\[(?:HIGHESTMODSEQ (\d+)|NOMODSEQ|PERMANENTFLAGS \(([^)]*)\))\]/.exec(line.text);
    if (h?.[2] !== undefined) permanentFlags = words(h[2]);
    else if (h) highestModSeq = h[1] ?? '';
    const e = /^\* (\d+) EXISTS$/.exec(line.text);
    if (e) exists = Number(e[1]);
    const u = /\[UIDVALIDITY (\d+)\]/.exec(line.text);
    if (u) uidValidity = Number(u[1]);
    const n = /\[UIDNEXT (\d+)\]/.exec(line.text);
    if (n) uidNext = Number(n[1]);
    const f = /^\* FLAGS \(([^)]*)\)/.exec(line.text);
    if (f) flags = words(f[1]);
  }
  return {
    exists, flags, uidValidity, uidNext,
    ...(highestModSeq !== undefined ? { highestModSeq } : {}),
    ...(permanentFlags ? { permanentFlags } : {}),
  };
}

/** One message's metadata in a UID FETCH answer, or null when its line is not there. */
export function parseFetchMeta(lines: readonly Response[], uid: number): ImapFetchMeta | null {
  let size = 0;
  let flags: string[] = [];
  let internalDate: number | null = null;
  let found = false;
  for (const line of lines) {
    const text = `${line.text}${line.tail ?? ''}`;
    if (!/^\* \d+ FETCH \(/.test(text)) continue;
    const m = /\bUID (\d+)\b/.exec(text);
    if (!m || Number(m[1]) !== uid) continue;
    found = true;
    const s = /\bRFC822\.SIZE (\d+)\b/.exec(text);
    if (s) size = Number(s[1]);
    const f = /\bFLAGS \(([^)]*)\)/.exec(text);
    if (f) flags = words(f[1]);
    internalDate = internalDateOf(text);
  }
  return found ? { uid, size, flags, internalDate } : null;
}

/** One message's header literal in a UID FETCH answer, or null when its line is not there. */
export function parseFetchHeader(lines: readonly Response[], uid: number): string | null {
  let header: string | null = null;
  for (const line of lines) {
    const text = `${line.text}${line.tail ?? ''}`;
    if (!/^\* \d+ FETCH \(/.test(text)) continue;
    const m = /\bUID (\d+)\b/.exec(text);
    if (!m || Number(m[1]) !== uid) continue;
    if (line.literal !== undefined) header = line.literal.toString('utf8');
  }
  return header;
}

/** One message's body and metadata in a UID FETCH answer, or null when its literal is not there. */
export function parseFetchRaw(lines: readonly Response[], uid: number): ImapFetch | null {
  let raw: Buffer | null = null;
  let size = 0;
  let flags: string[] = [];
  let internalDate: number | null = null;
  for (const line of lines) {
    // Items come in any order: UID, FLAGS and SIZE may be before or after the literal. A tail
    // that opens another literal is a malformed response, not more of this message.
    if (line.tail !== undefined && /\{[0-9]+\+?\}\s*$/.test(line.tail)) throw new ImapError('bad-response', 'another literal');
    const text = `${line.text}${line.tail ?? ''}`;
    if (!/^\* \d+ FETCH \(/.test(text)) continue;
    const m = /\bUID (\d+)\b/.exec(text);
    if (!m || Number(m[1]) !== uid) continue;
    if (line.literal !== undefined) raw = line.literal;
    const s = /\bRFC822\.SIZE (\d+)\b/.exec(text);
    if (s) size = Number(s[1]);
    const f = /\bFLAGS \(([^)]*)\)/.exec(text);
    if (f) flags = words(f[1]);
    internalDate = internalDateOf(text);
  }
  return raw === null ? null : { raw, size: size || raw.byteLength, flags, internalDate };
}

/** The UIDs of every `* SEARCH …` line of an answer. */
export function searchUids(r: Status): number[] {
  const out: number[] = [];
  for (const line of r.untagged) {
    const m = /^\* SEARCH(?: (.*))?$/.exec(line.text);
    if (!m) continue;
    for (const n of (m[1] ?? '').trim().split(/\s+/)) if (/^\d+$/.test(n)) out.push(Number(n));
  }
  return out;
}

/** Quotes an IMAP string and refuses what would break the command into another line. */
export function quote(value: string): string {
  if (/[\r\n\u0000]/.test(value)) throw new ImapError('injection');
  return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

/** A FETCH line's INTERNALDATE in milliseconds, or null when it has none or it does not parse. */
function internalDateOf(text: string): number | null {
  const m = /\bINTERNALDATE "([^"]+)"/.exec(text);
  if (!m) return null;
  const at = Date.parse(m[1]!);
  return Number.isFinite(at) ? at : null;
}

/** A connect or TLS handshake with a deadline, unref'd so a timer never keeps the process alive. */
export async function waitFor<T>(p: Promise<T>, ms: number, code: ImapErrorCode): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([p, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new ImapError(code)), ms);
      timer.unref?.();
    })]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
