import type { SessionSummary } from '../../src/shared/api.ts';
import { capWaitOf, coordinatorCap, type CapView } from './coordinator-cap.ts';
import { aliveBelow, type StateFacts } from './session-order.ts';

/** How long a finished answer waits in its coordinator before it comes back to the user. */
export const DELEGATED_MS = 10 * 60_000;

/** The fields the attention needs from a session; the whole summary is fine. */
type Row = Pick<SessionSummary,
  'id' | 'parentId' | 'status' | 'state' | 'origin' | 'alsoOutside' | 'asks' | 'unseen' | 'interrupted' |
  'lastTurnOk' | 'lastText' | 'lastTurnAt' | 'tasks' | 'queue'>;

export type Delegated = { s: SessionSummary; by: SessionSummary; at: number };

export type Delegation = {
  /** The sessions whose finished answer its coordinator has not collected yet, by id. */
  delegated: Map<string, Delegated>;
  /** The sessions whose answer its coordinator already collected (it ran a turn after), by id. */
  collected: Map<string, Delegated>;
  /** The sessions whose answer waited ten minutes without being collected: back to the user, calmly. */
  expired: Map<string, Delegated>;
  /** How many delegated (not collected) sessions hang below each one, a child or deeper. */
  below: Map<string, number>;
  /** The ids whose own turn, cut or permission is the user's, not a coordinator's. */
  need: Set<string>;
};

/** A coordinator that can take an answer: open, not a routine's run, not finishing outside nor also open outside. */
export const canTakeAnswer = (s: Row): boolean =>
  s.status === 'open' && s.origin !== 'routine' && s.state !== 'orphan' && !s.alsoOutside;

const working = (s: Row): boolean => s.state === 'running' || s.state === 'starting' || s.state === 'requires_action';

/** A finished answer that was actually forwarded: good, not cut, with text, and not answering to itself. */
const delegable = (s: Row): boolean =>
  s.status === 'open' && !!s.parentId && s.parentId !== s.id && !!s.unseen && !s.asks.length && s.interrupted === null &&
  s.lastTurnOk !== false && !!s.lastText && s.lastTurnAt !== null;

/**
 * Who is holding each finished turn. A good answer with text is its coordinator's while
 * it is open and can take it; once the coordinator runs a turn after it, it is collected; after ten
 * minutes with the coordinator idle and without a turn since, it expires and comes back to the user.
 * A permission, a cut or a failed turn is always the user's. A coordinator's own stopped turn is
 * hidden only while something below is still running or about to run: when the tree rests, its card
 * is the one of the tree.
 */
export function attention(all: readonly SessionSummary[], at: number): Delegation {
  const by = new Map(all.map((s) => [s.id, s]));
  const delegated = new Map<string, Delegated>();
  const collected = new Map<string, Delegated>();
  const expired = new Map<string, Delegated>();
  for (const s of all) {
    if (!delegable(s)) continue;
    const parent = by.get(s.parentId!);
    if (!parent || !canTakeAnswer(parent)) continue;
    const since = s.lastTurnAt!;
    const item = { s, by: parent, at: since };
    if (working(parent)) { delegated.set(s.id, item); continue; }
    if ((parent.lastTurnAt ?? 0) > since) { collected.set(s.id, item); continue; }
    if (at - since >= DELEGATED_MS) { expired.set(s.id, item); continue; }
    delegated.set(s.id, item);
  }
  const below = new Map<string, number>();
  for (const [id, d] of delegated) {
    const seen = new Set<string>([id]);
    for (let p = d.s.parentId; p && !seen.has(p); p = by.get(p)?.parentId ?? null) {
      seen.add(p);
      below.set(p, (below.get(p) ?? 0) + 1);
    }
  }
  const alive = aliveBelow(all);
  const need = new Set<string>();
  for (const s of all) {
    if (s.status !== 'open') continue;
    if (s.asks.length || s.interrupted !== null) { need.add(s.id); continue; }
    if (!s.unseen || delegated.has(s.id) || collected.has(s.id)) continue;
    // A coordinator whose tree still moves, or that has a message about to run, is not the user's
    // yet. An answer held by stop, limit or cap does not hide its own card (it waited in main too).
    if ((alive.get(s.id) ?? 0) > 0 || s.queue.some((q) => !q.held)) continue;
    need.add(s.id);
  }
  return { delegated, collected, expired, below, need };
}

/** The delegated sessions, oldest first, for the folded line at the end of Te toca. */
export const delegatedList = (d: Delegation): Delegated[] => [...d.delegated.values()].sort((a, b) => a.at - b.at);

/**
 * What the dot and the word need for one row, from the two walks a list already did, and whether it
 * is a coordinator held at its cap (it waits for «Seguir», as Te toca counts it).
 */
export const stateFacts = (s: SessionSummary, below: Map<string, number>, d: Delegation, cap: CapView = coordinatorCap.value): StateFacts => ({
  liveBelow: below.get(s.id) ?? 0,
  delegatedBelow: d.below.get(s.id) ?? 0,
  delegatedTo: (d.delegated.get(s.id) ?? d.collected.get(s.id))?.by.name ?? null,
  // A routine's run never answers to a coordinator: its stop is always the user's.
  needsYou: s.origin === 'routine' || d.need.has(s.id),
  expired: d.expired.has(s.id),
  held: capWaitOf(s, cap) !== null,
});
