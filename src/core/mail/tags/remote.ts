import { ImapError, quote, type ImapClient } from '../imap.ts';
import { checkedUid, uidSet } from '../flags.ts';
import { decodeModifiedUtf7, encodeModifiedUtf7 } from '../folders.ts';

/**
 * The account's own words for a tag, outside `imap.ts`: a Gmail label (`X-GM-LABELS`) or an IMAP
 * keyword. Every command is built here from a checked UID, a whole UID set of checked ones, and a
 * keyword this module made or a label the person named (quoted, never concatenated raw); nothing
 * from a server enters one. A label read back as a literal is left unread rather than half read:
 * the command's answer drops literals, and acting on half of it would take a tag away.
 */
const CHUNK = 500;
const SYSTEM_LABEL = /^\\/;

/** Gmail announces its label extension in CAPABILITY; no other server has `X-GM-LABELS`. */
export function isGmail(client: ImapClient): boolean {
  return client.capabilities().some((cap) => cap.toUpperCase() === 'X-GM-EXT-1');
}

export interface MailGmailLabels { uid: number; labels: string[] }

/** One tag the writer sends for one message: its keyword, or the Gmail label it is. */
export interface MailTagWrite { id: string; uid: number; name: string; keyword: string; remote: string; removed: boolean }
export interface MailTagWritten { id: string; ok: boolean; gone?: boolean; local?: boolean }
export interface MailTagWriteDone {
  items: MailTagWritten[];
  mode: 'gmail' | 'keywords' | 'local';
  folder: string;
  uidValidity: number;
}

/** The labels of these messages, 500 at a time; a message whose answer carried a literal is left out. */
export async function gmailLabels(client: ImapClient, uids: number[]): Promise<MailGmailLabels[]> {
  const sorted = [...new Set(uids.map(checkedUid))].sort((a, b) => a - b);
  const wanted = new Set(sorted);
  const out: MailGmailLabels[] = [];
  for (let at = 0; at < sorted.length; at += CHUNK) {
    const lines = await client.command(`UID FETCH ${uidSet(sorted.slice(at, at + CHUNK))} (UID X-GM-LABELS)`);
    for (const line of lines) {
      if (!/^\* \d+ FETCH \(/.test(line)) continue;
      const uid = Number(/\bUID (\d+)\b/.exec(line)?.[1] ?? 0);
      if (!wanted.has(uid)) continue;
      const labels = labelsOf(line);
      if (labels) out.push({ uid, labels });
    }
  }
  return out;
}

const at = (line: string): number => line.indexOf('X-GM-LABELS');

/**
 * The labels of one FETCH line, or null when the answer used a literal (the client leaves it out).
 * System labels start with `\` (`\Inbox`, `\All`, `\Category Personal`…): they are not a tag.
 */
export function labelsOf(line: string): string[] | null {
  const start = at(line);
  if (start < 0) return null;
  let text = line.slice(start + 'X-GM-LABELS'.length).trim();
  if (text.startsWith('NIL')) return [];
  if (!text.startsWith('(')) return null;
  text = text.slice(1);
  const out: string[] = [];
  /** Gmail writes a label with non-ASCII in modified UTF-7, as it writes a folder name. */
  const add = (value: string): void => {
    const label = decodeModifiedUtf7(value);
    if (!SYSTEM_LABEL.test(label) && !label.includes('\u0000')) out.push(label);
  };
  let i = 0;
  const skip = (): void => { while (i < text.length && /\s/.test(text[i]!)) i++; };
  while (i < text.length) {
    skip();
    if (i >= text.length || text[i] === ')') break;
    if (text[i] === '"') {
      i++;
      let value = '';
      while (i < text.length && text[i] !== '"') {
        if (text[i] === '\\' && i + 1 < text.length) { value += text[i + 1]; i += 2; continue; }
        value += text[i];
        i++;
      }
      if (text[i] !== '"') return null;
      i++;
      add(value);
      continue;
    }
    // A literal: the client leaves its bytes out, so nothing of this message is trusted.
    if (/^\{\d+\+?\}/.test(text.slice(i))) return null;
    // Gmail quotes a label only when it needs to: `X-GM-LABELS (\Inbox Facturas "Mis cosas")`.
    let value = '';
    while (i < text.length && !/\s/.test(text[i]!) && text[i] !== ')') {
      value += text[i];
      i++;
    }
    if (!value) return null;
    add(value);
  }
  return out;
}

/** The keywords Battuta made that these messages carry, read from the FLAGS the flags pass already got. */
export function keywordsIn(flags: readonly string[], nameOf: (flag: string) => string | null): Array<{ flag: string; name: string }> {
  const out = [];
  for (const flag of flags) {
    const name = nameOf(flag);
    if (name) out.push({ flag, name });
  }
  return out;
}

export async function writeKeyword(client: ImapClient, uid: number, keyword: string, on: boolean): Promise<void> {
  // `checkedKeyword` already proved it is one of ours; never a system flag and never `\Deleted`.
  if (!/^\$battuta_[a-z2-7]+$/.test(keyword.toLowerCase()) || keyword.length > 120) throw new ImapError('bad-response', 'keyword');
  await client.command(`UID STORE ${checkedUid(uid)} ${on ? '+' : '-'}FLAGS (${keyword})`);
}

export async function writeGmailLabel(client: ImapClient, uid: number, label: string, on: boolean): Promise<void> {
  if (!label || label.length > 225 || /[\u0000-\u001f\u007f]/.test(label) || label.startsWith('\\')) throw new ImapError('bad-response', 'label');
  // A label with an accent travels as modified UTF-7, as a folder name does.
  await client.command(`UID STORE ${checkedUid(uid)} ${on ? '+' : '-'}X-GM-LABELS (${quote(encodeModifiedUtf7(label))})`);
}
