import type { SessionSummary } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import { lastActivityOf } from '../../src/shared/session-archive.ts';

type Turned = Pick<SessionSummary, 'status' | 'asks' | 'unseen' | 'interrupted' | 'lastTurnOk'>;
type Ordered = Turned & Pick<SessionSummary, 'state' | 'busySince' | 'lastTurnAt' | 'createdAt'>;

/**
 * Where a session stands for the person, Te toca's rule (spec 6) and the only one: `waiting` («Te
 * esperan») when it asks something (a permission, a question, a plan), its turn was cut, or its
 * finished turn failed or was left ten minutes uncollected by its coordinator (`expired`); `see`
 * («Para ver») when its turn ended well and nobody looked at it; null when it asks nothing.
 */
export const turnBlockOf = (s: Turned, expired = false): 'waiting' | 'see' | null =>
  s.status !== 'open' ? null
    : s.asks.length > 0 || s.interrupted !== null ? 'waiting'
      : !s.unseen ? null
        : finishedBlock(s, expired);

/** A finished turn's block: one that failed or was left uncollected waits; one that ended well is to see. */
export const finishedBlock = (s: Pick<SessionSummary, 'lastTurnOk'>, expired = false): 'waiting' | 'see' =>
  s.lastTurnOk === false || expired ? 'waiting' : 'see';

/**
 * A Battuta session waits for the user: it asks something of them («Te esperan»), not only a turn to
 * read. With its facts, also an answer left uncollected (`expired`) and a coordinator at its cap (`held`).
 */
export const waitsForUser = (s: Turned, f: StateFacts = {}): boolean =>
  s.status === 'open' && (!!f.held || turnBlockOf(s, !!f.expired) === 'waiting');

/** What asks first, then what is to see, what works, what finishes outside Battuta and the idle ones (spec 7). */
export const rank = (s: Ordered, f: StateFacts = {}) =>
  waitsForUser(s, f) ? 0 : turnBlockOf(s, !!f.expired) === 'see' ? 1
    : s.state === 'running' || s.state === 'starting' || s.state === 'requires_action' ? 2 : s.state === 'orphan' ? 3 : 4;

/**
 * When it last did something: the turn running now or the end of the last one. Not `updatedAt`,
 * which also moves when it is marked seen, renamed or its model changes, and would shuffle rows.
 */
export const lastActivity = lastActivityOf;

/** The order of open sessions in a list, with each one's facts: the group, then the latest activity. */
export const rankedBy = <T extends Ordered>(facts: (s: T) => StateFacts) => (a: T, b: T): number =>
  rank(a, facts(a)) - rank(b, facts(b)) || lastActivity(b) - lastActivity(a);

/** The same order without facts (no cap, no uncollected answer known). */
export const byRankThenActivity = rankedBy<Ordered>(() => ({}));

type Dotted = Turned & Pick<SessionSummary, 'state' | 'tasks' | 'quietSince' | 'failStreak'>;
export type StateDot = 'dot-closed' | 'dot-yours' | 'dot-see' | 'dot-orphan' | 'dot-starting' | 'dot-stuck' | 'dot-running' | 'dot-waiting' | 'dot-idle';

type Alive = Pick<SessionSummary, 'id' | 'parentId' | 'status' | 'state' | 'tasks'>;
/** A session that is alive: a turn, a launch, a permission waited for, something finishing outside, or a background task. */
const alive = (s: Alive): boolean =>
  s.state === 'orphan' ||
  (s.status === 'open' && (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action' || s.tasks.length > 0));

/**
 * How many sessions below each one are alive, a child or a grandchild: counted once for
 * a whole list, so every row takes its state from one walk. A cycle in the data stops at the repeat.
 */
export function aliveBelow(all: readonly Alive[]): Map<string, number> {
  const byId = new Map(all.map((s) => [s.id, s]));
  const below = new Map<string, number>();
  for (const s of all) {
    if (!alive(s)) continue;
    const seen = new Set<string>([s.id]);
    for (let at = s.parentId; at && !seen.has(at); at = byId.get(at)?.parentId ?? null) {
      seen.add(at);
      below.set(at, (below.get(at) ?? 0) + 1);
    }
  }
  return below;
}

/**
 * What the dots and words need besides the session itself: how many live sessions hang below it,
 * how many finished answers its coordinator holds, and whether its own turn is the
 * user's. A number is still accepted as `liveBelow`, as older versions wrote it.
 */
export type StateFacts = {
  liveBelow?: number;
  delegatedBelow?: number;
  /** The coordinator that has this session's finished answer, by name; null when it is the user's. */
  delegatedTo?: string | null;
  /** Its own finished turn is the user's, not a coordinator's. */
  needsYou?: boolean;
  /** Its finished answer waited ten minutes without its coordinator collecting it (attention.ts). */
  expired?: boolean;
  /** A coordinator held at its cap: it waits for «Seguir» (coordinator-cap.ts). */
  held?: boolean;
  /** The page clock that turns `quietSince` into minutes. */
  now?: number;
};
type Facts = { liveBelow: number; delegatedBelow: number; delegatedTo: string | null; needsYou: boolean; expired: boolean; held: boolean; now?: number };
const factsOf = (f: StateFacts | number = {}): Facts => typeof f === 'number'
  ? { liveBelow: f, delegatedBelow: 0, delegatedTo: null, needsYou: true, expired: false, held: false }
  : {
    liveBelow: f.liveBelow ?? 0, delegatedBelow: f.delegatedBelow ?? 0, delegatedTo: f.delegatedTo ?? null,
    needsYou: f.needsYou ?? true, expired: f.expired ?? false, held: f.held ?? false, ...(f.now !== undefined ? { now: f.now } : {}),
  };

/**
 * A Battuta session's dot in a list (spec 6), in the rail's order: closed, Te toca, Para ver, then
 * its state, by `turnBlockOf`. «Acabando fuera» is a grey dot with a ring, whatever started it (a
 * routine's run too): never the blue of «trabajando». A background task works (blue); an idle one
 * with live sessions below waits for them (still blue). A finished turn its coordinator holds is
 * neither Te toca nor Para ver.
 */
export const stateDot = (s: Dotted, f: StateFacts | number = {}): StateDot => {
  const { liveBelow, delegatedTo, needsYou, expired, held } = factsOf(f);
  const block = turnBlockOf(s, expired);
  // An ask or a cut turn is always the person's; a finished turn only when no coordinator holds it.
  const theirs = s.asks.length > 0 || s.interrupted !== null || (needsYou && !delegatedTo);
  if (s.status !== 'open') return 'dot-closed';
  if (held || (block === 'waiting' && theirs)) return 'dot-yours';
  if (block === 'see' && theirs) return 'dot-see';
  const stuck = s.failStreak !== undefined || s.quietSince !== undefined;
  return s.state === 'orphan' ? 'dot-orphan'
    : s.state === 'starting' ? 'dot-starting'
      : stuck ? 'dot-stuck'
        : s.state === 'running' || s.state === 'requires_action' || s.tasks.length > 0 ? 'dot-running'
          : liveBelow > 0 ? 'dot-waiting'
            : 'dot-idle';
};

/**
 * The dot of a session shown for what it does now, not for where it sits (the context panel's
 * «Sesión coordinadora» and «Le responden», spec 6): one still finishing outside says so even
 * if it is closed or waits for the user.
 */
export const liveDot = (s: Dotted, f: StateFacts | number = {}): StateDot => (s.state === 'orphan' ? 'dot-orphan' : stateDot(s, f));

/** The dot and the word beside it, with the number or name a row needs and the hint that explains it. */
export type StateView = { dot: StateDot; word: Key; n?: number; name?: string; hint?: Key };

/** The vars a translated state word takes, only those it has (the translator refuses undefined). */
export const stateVars = (v: StateView): Record<string, string | number> => ({
  ...(v.n !== undefined ? { n: v.n } : {}),
  ...(v.name !== undefined ? { name: v.name } : {}),
});

/**
 * A session's state in one place: a background task works; an idle one with
 * live sessions below waits for them; a finished answer in its coordinator's hands says so; «ociosa»
 * only when there is nothing alive, below or inside.
 */
export function stateOf(s: Dotted, f: StateFacts | number = {}): StateView {
  const facts = factsOf(f);
  const { liveBelow, delegatedBelow, delegatedTo } = facts;
  const dot = stateDot(s, f);
  if (dot === 'dot-closed') return { dot, word: 'state.closedShort' };
  if (dot === 'dot-stuck') {
    if (s.failStreak !== undefined) return { dot, word: 'state.stuckFailing', n: s.failStreak };
    const at = facts.now ?? Date.now();
    const minutes = Math.max(1, Math.floor(Math.max(0, at - (s.quietSince ?? at)) / 60_000));
    return { dot, word: 'state.stuckQuiet', n: minutes };
  }
  if (dot === 'dot-running' && s.state !== 'running' && s.state !== 'starting' && s.state !== 'requires_action') {
    return { dot, word: 'rail.state.background', n: s.tasks.length, hint: 'rail.state.backgroundHint' };
  }
  if (dot === 'dot-waiting') return { dot, word: 'rail.state.waitingBelow', n: liveBelow, hint: 'rail.state.waitingBelowHint' };
  // Its own stopped turn is the user's: that card wins over how many answers it holds.
  if (dot === 'dot-yours' || dot === 'dot-see') return { dot, word: STATE_WORDS[dot] };
  if (delegatedTo) return { dot, word: 'rail.state.delegated', name: delegatedTo, hint: 'rail.state.delegatedHint' };
  if (delegatedBelow > 0) return { dot, word: 'rail.state.finishedInHands', n: delegatedBelow, hint: 'rail.state.finishedInHandsHint' };
  return { dot, word: STATE_WORDS[dot] };
}

/** The dot of a card in En marcha: a turn pulses; one finishing outside Battuta does not. */
export const runDot = (s: Pick<SessionSummary, 'state'>): 'dot-orphan' | 'dot-running pulse' => (s.state === 'orphan' ? 'dot-orphan' : 'dot-running pulse');

/**
 * The word beside each dot of an open session (spec 6), so a list that writes the state takes
 * it from its dot: a new state is added here and in `stateDot`, and nowhere else.
 */
export const STATE_WORDS: Record<Exclude<StateDot, 'dot-closed'>, Key> = {
  'dot-yours': 'rail.state.yours',
  'dot-see': 'rail.state.see',
  'dot-orphan': 'rail.state.orphan',
  'dot-starting': 'rail.state.starting',
  'dot-stuck': 'state.stuckQuiet',
  'dot-running': 'rail.state.running',
  'dot-waiting': 'rail.state.waitingBelow',
  'dot-idle': 'rail.state.idle',
};
