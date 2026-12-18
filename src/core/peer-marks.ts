import { createHash } from 'node:crypto';
import type { ChatItem } from '../shared/chat.ts';
import { peerNoticeFrom } from '../shared/peer-notice.ts';

/**
 * Messages from another session. Claude Code records every message Battuta writes into a
 * session as the person's, so the chat rebuilt from the transcript after a restart cannot tell them
 * apart. Battuta keeps, on the session's record, a hash of each message another session wrote into it
 * (never its text) and the name of that session; the rebuilt chat marks the matching messages again.
 */
export interface PeerMark { h: string; from: string; /** It went into the running turn of the session (a «now», spec 6). */ n?: 1 }

/** How many a session keeps, the newest: about 50 bytes each. */
export const MAX_PEER_MARKS = 500;

export const peerMark = (text: string, from: string, joined = false): PeerMark => ({ h: createHash('sha256').update(text).digest('hex').slice(0, 16), from: from.slice(0, 200), ...(joined ? { n: 1 as const } : {}) });

export function withPeerMark(list: readonly PeerMark[], m: PeerMark): PeerMark[] {
  const next = [...list, m];
  return next.slice(Math.max(0, next.length - MAX_PEER_MARKS));
}

/**
 * The person's messages of a rebuilt chat that came from another session, marked as such: one that
 * matches a mark (each mark used once and in order, so the same words written later by the person
 * stay theirs); an answer forwarded from a session that answers to this one, by its fixed words; and,
 * with `firstFrom`, the first message (a session launched from a proposal, whose first message is
 * its coordinator's).
 */
export function markPeerMessages(items: readonly ChatItem[], marks: readonly PeerMark[], firstFrom?: string): ChatItem[] {
  // Marks are used in order: one matched skips those before it (their messages are not in what was read).
  let next = 0;
  let first = true;
  return items.map((x) => {
    if (x.kind !== 'user') return x;
    const isFirst = first;
    first = false;
    if (x.origin !== 'human') return x;
    const h = next < marks.length ? peerMark(x.text, '').h : '';
    const i = h ? marks.findIndex((m, j) => j >= next && m.h === h) : -1;
    if (i >= 0) next = i + 1;
    const from = i >= 0 ? marks[i]!.from : peerNoticeFrom(x.text) ?? (isFirst ? firstFrom : undefined);
    if (from === undefined) return x;
    return { ...x, origin: 'peer', fromName: from, ...(i >= 0 && marks[i]!.n === 1 ? { joined: true as const } : {}) };
  });
}
