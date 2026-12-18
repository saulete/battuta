import type { ActivityHighlight, ActivitySignal } from '../../../src/shared/activity.ts';

/**
 * The cards above the Activity lanes: severity first, then time; at least one
 * highlight always fits, and the rest waits behind «+N».
 */
export type Card = ActivitySignal | ActivityHighlight;
const RANK = { bad: 0, warn: 1, info: 2 } as const;

/** Drops cards whose only events are hidden (Battuta hooks with the switch off, for one). */
export function withoutHidden(
  signals: ActivitySignal[],
  highlights: ActivityHighlight[],
  hidden: Set<string>,
): { signals: ActivitySignal[]; highlights: ActivityHighlight[] } {
  const keep = (c: Card) => !(c.eventIds.length > 0 && c.eventIds.every((id) => hidden.has(id)));
  return { signals: signals.filter(keep), highlights: highlights.filter(keep) };
}

export function pickCards(signals: ActivitySignal[], highlights: ActivityHighlight[], open: boolean): { cards: Card[]; more: number } {
  const sig = [...signals].sort((a, b) => RANK[a.severity] - RANK[b.severity] || a.at - b.at);
  const used = new Set<string>();
  const head: Card[] = [];
  // Up to three signals; the fourth slot is for the best highlight that shares no event.
  for (const s of sig) {
    if (head.length >= 3) break;
    head.push(s);
    for (const id of s.eventIds) used.add(id);
  }
  const highlight = highlights.find((h) => !h.eventIds.some((id) => used.has(id)));
  if (highlight) {
    head.push(highlight);
    for (const id of highlight.eventIds) used.add(id);
  }
  const signalled = head.filter((c) => 'severity' in c).length;
  for (const s of sig.slice(signalled)) {
    if (head.length >= 4) break;
    if (!head.includes(s)) head.push(s);
  }
  for (const h of highlights) {
    if (head.length >= 4) break;
    if (!head.includes(h) && !h.eventIds.some((id) => used.has(id))) head.push(h);
  }
  const tail: Card[] = [
    ...sig.filter((s) => !head.includes(s)),
    ...highlights.filter((h) => !head.includes(h) && !h.eventIds.some((id) => used.has(id))),
  ];
  const all = [...head, ...tail];
  const cards = open ? all : all.slice(0, 4);
  return { cards, more: all.length - cards.length };
}
