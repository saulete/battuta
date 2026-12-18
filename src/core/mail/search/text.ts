import { ImapError, quote, type ImapClient } from '../imap.ts';
import { MailSearchError } from './errors.ts';

/** The longest text a search takes: the page's field and the account's command agree on it. */
export const MAX_SEARCH_TEXT = 200;

/**
 * A search text as IMAP may take it: every control character (CR, LF, NUL, tabs) becomes a space,
 * and the spaces are folded. It is never an order by itself; `quote` or a literal carries it, and
 * `quote` refuses a line break a second time. The text never goes to a log.
 */
export function cleanSearchText(value: string): string {
  return value
    .replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, MAX_SEARCH_TEXT);
}

/** Whether the text fits a quoted IMAP string: ASCII only, as an old server expects outside a charset. */
export function isAscii(value: string): boolean {
  return /^[\x00-\x7f]*$/.test(value);
}

/** The UIDs of an answer: every untagged `* SEARCH …` line, as numbers. */
export function uidsOf(lines: readonly string[]): number[] {
  const out: number[] = [];
  for (const line of lines) {
    const m = /^\* SEARCH(?: (.*))?$/.exec(line);
    if (!m) continue;
    for (const n of (m[1] ?? '').trim().split(/\s+/)) if (/^\d+$/.test(n)) out.push(Number(n));
  }
  return [...new Set(out)].sort((a, b) => a - b);
}

/**
 * `UID SEARCH` in the selected mailbox, the text never spliced into the order: Gmail's own query
 * language (`X-GM-RAW`) when the server offers it, a quoted string for ASCII, a UTF-8 literal for
 * the rest. A server without `CHARSET UTF-8` says so with an error of its own, never with the text.
 */
export async function searchUids(client: ImapClient, text: string): Promise<number[]> {
  const caps = client.capabilities().map((cap) => cap.toUpperCase());
  const gmail = caps.includes('X-GM-EXT-1');
  const ascii = isAscii(text);
  try {
    if (gmail) {
      return uidsOf(ascii
        ? await client.command(`UID SEARCH X-GM-RAW ${quote(text)}`)
        : await client.commandLiteral('UID SEARCH CHARSET UTF-8 X-GM-RAW', text));
    }
    if (ascii) return uidsOf(await client.command(`UID SEARCH TEXT ${quote(text)}`));
    return uidsOf(await client.commandLiteral('UID SEARCH CHARSET UTF-8 TEXT', text));
  } catch (e) {
    // The server's own answer may echo the order, so its text never travels: only the code does.
    if (!gmail && !ascii && e instanceof ImapError && (e.code === 'no' || e.code === 'bad')) throw new MailSearchError('unsupported-charset');
    throw new MailSearchError('failed');
  }
}

/** The 50 newest UIDs of an answer, or the ones below `before` when the caller names it. */
export function newestUids(uids: number[], max: number, before?: number): number[] {
  const kept = before === undefined ? uids : uids.filter((uid) => uid < before);
  return kept.slice(-max);
}
