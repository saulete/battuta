import type { SessionSummary } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import { attention } from './attention.ts';
import { routineNameOf } from './builder/address.ts';
import { coordinatorCap, waitingForSeguir } from './coordinator-cap.ts';
import { outsideWord, projectFor } from './session-column.ts';
import { builderAskCards, isTrialSession, projectName, sessions, shownExternal, workingNow, yourTurnCards, type Card } from './sessions.ts';
import { now } from './store.ts';
import { cardBlock } from './turn-blocks.ts';

/**
 * The control room of Sesiones (issue 189): a tile per active session, the same for every assistant
 * and for the sessions outside Battuta. What waits for the person is the «Te esperan» of Te toca (a
 * question, a permission, a plan, a failed or cut turn, a coordinator at its cap) and an outside
 * session waiting in its IDE; what works is the set En marcha and the rail's number count. What
 * waits goes first, oldest first; then what works, longest first.
 */
export interface RoomTile {
  key: string;
  kind: 'session' | 'outside';
  id: string;
  name: string;
  projectPath: string;
  projectName: string;
  /** It waits for the person (an amber tile, with its question). */
  waits: boolean;
  /** What it waits with: a question, permission or plan to answer there, or a turn that ended badly or was cut. */
  card?: Card;
  /** A coordinator held at its cap: it waits for «Seguir». */
  cap?: boolean;
  /** Since when it waits or works (ms); null when nobody knows. */
  since: number | null;
  /** A Battuta session (trials included); none for an outside one. */
  session?: SessionSummary;
  /** A draft's trial: it opens the session whose draft it runs. */
  trial: boolean;
  /** The name of the session it answers to, if it does. */
  answersTo: string | null;
  /** How many open sessions answer to it. */
  answering: number;
  /** An outside session's state in words. */
  outsideWord?: Key;
  /** It rests, shown only as the head (or a link) of a team where something is active: never counted. */
  idle?: true;
  /** It ended and the turn is yours to read («Para ver»): a calm tile until you look at it. */
  done?: true;
  /** It works now («trabajando», the number of `workingNow`), whether or not it also waits for the person. */
  works?: true;
  /** Active, but shown in a chosen project's room only as the head of one of its own: not counted there. */
  otherProject?: true;
}

const projectNameOf = (path: string): string => projectName(projectFor(path)?.path ?? path);

const sessionTile = (s: SessionSummary, all: readonly SessionSummary[], extra: Pick<RoomTile, 'waits' | 'since'> & Partial<Pick<RoomTile, 'card' | 'cap' | 'done' | 'works'>>): RoomTile => {
  const trial = isTrialSession(s);
  const parent = s.parentId ? all.find((x) => x.id === s.parentId) : undefined;
  return {
    key: `session:${s.id}`, kind: 'session', id: s.id, name: trial ? routineNameOf(s) : s.name,
    projectPath: s.projectPath, projectName: projectNameOf(s.projectPath),
    session: s, trial,
    answersTo: parent?.name ?? null,
    answering: all.filter((x) => x.parentId === s.id && x.status === 'open').length,
    ...extra,
  };
};

/** The tiles of the room; with `projectPath`, only those of that project. */
export function roomTiles(projectPath?: string | null): RoomTile[] {
  const all = sessions.value;
  const at = now.value;
  const expired = attention(all, at).expired;
  const waiting = new Map<string, RoomTile>();
  // Te toca's «Te esperan» for a session (its trials too): one tile each, with its oldest card.
  const cards = [...yourTurnCards(all, all, at), ...builderAskCards(at)].sort((a, b) => a.at - b.at);
  const reads: RoomTile[] = [];
  const working = workingNow();
  const worksNow = new Set(working.sessions.map((s) => s.id));
  const alsoWorks = (id: string): { works?: true } => (worksNow.has(id) ? { works: true } : {});
  for (const c of cards) {
    // What waits blocks an answer; what ended well and is unseen only waits to be read.
    if (cardBlock(c, expired.has(c.session.id)) === 'waiting') {
      if (!waiting.has(c.session.id)) waiting.set(c.session.id, sessionTile(c.session, all, { waits: true, since: c.at, card: c, ...alsoWorks(c.session.id) }));
    } else if (!worksNow.has(c.session.id) && !waiting.has(c.session.id) && !reads.some((x) => x.id === c.session.id)) {
      reads.push(sessionTile(c.session, all, { waits: false, since: c.session.lastTurnAt ?? c.at, card: c, done: true }));
    }
  }
  for (const w of waitingForSeguir(all, coordinatorCap.value)) {
    if (!waiting.has(w.s.id)) waiting.set(w.s.id, sessionTile(w.s, all, { waits: true, since: w.s.lastTurnAt ?? w.s.updatedAt, cap: true, ...alsoWorks(w.s.id) }));
  }
  const outsideWaiting = shownExternal.value.filter((x) => x.status === 'waiting' && !(x.entrypoint ?? '').startsWith('sdk-') && !all.some((s) => s.id === x.id));
  const outsideTile = (x: (typeof outsideWaiting)[number], waits: boolean): RoomTile => {
    const path = projectFor(x.cwd)?.path ?? x.cwd;
    return {
      key: `outside:${x.id}`, kind: 'outside', id: x.id, name: x.name ?? x.id.slice(0, 8),
      projectPath: path, projectName: projectNameOf(x.cwd), waits, since: null, trial: false,
      answersTo: null, answering: 0, outsideWord: outsideWord(x), ...(waits ? {} : { works: true as const }),
    };
  };
  const waits = [...waiting.values(), ...outsideWaiting.map((x) => outsideTile(x, true))];
  // What works: the same set as En marcha and the rail's number, without what already waits.
  const works = [
    ...working.sessions.filter((s) => !waiting.has(s.id)).map((s) => sessionTile(s, all, { waits: false, works: true, since: s.busySince ?? null })),
    ...working.outside.map((x) => outsideTile(x, false)),
  ];
  const bySince = (a: RoomTile, b: RoomTile) => (a.since ?? Infinity) - (b.since ?? Infinity);
  // What waits, then what just ended and is yours to read (the newest first), then what works.
  const active = [...waits.sort(bySince), ...reads.sort((a, b) => (b.since ?? 0) - (a.since ?? 0)), ...works.sort(bySince)];
  const tiles = projectPath ? active.filter((x) => x.projectPath === projectPath) : active;
  // Every open session above an active one has its tile too, idle: the coordinator (of any project)
  // and those between, so the whole team shows and each can be opened from its name.
  // One that is active itself but of another project keeps its own tile (what it waits with, how it
  // works), only not counted in the chosen project's numbers.
  const activeById = new Map(active.map((x) => [x.id, x]));
  const shown = new Set(tiles.map((x) => x.id));
  const heads: RoomTile[] = [];
  for (const t of tiles) {
    const chain: SessionSummary[] = [];
    const met = new Set([t.id]);
    let looped = false;
    for (let p = openParent(all, t.session); p; p = openParent(all, p)) {
      // A cycle in the data (a answers to b, b to a): no heads from it, never two teams crossed.
      if (met.has(p.id)) { looped = true; break; }
      if (shown.has(p.id)) break;
      met.add(p.id);
      chain.push(p);
    }
    if (looped) continue;
    for (const p of chain) {
      shown.add(p.id);
      const own = activeById.get(p.id);
      heads.push(own ? { ...own, otherProject: true } : { ...sessionTile(p, all, { waits: false, since: null }), idle: true });
    }
  }
  return [...tiles, ...heads];
}

const openParent = (all: readonly SessionSummary[], s: SessionSummary | undefined): SessionSummary | undefined =>
  s?.parentId ? all.find((x) => x.id === s.parentId && x.status === 'open') : undefined;

/** A session can be written to from a tile: not finishing outside Battuta, nor open there too. */
export const canWrite = (t: RoomTile): boolean => !!t.session && !t.trial && t.session.state !== 'orphan' && !t.session.alsoOutside;

/**
 * What the room's head says: the sessions that wait for the person (one that waits in its own IDE is
 * read here and answered there, so Te toca does not count it either), those to read and those that work.
 */
export const roomCounts = (tiles: readonly RoomTile[]): { waiting: number; done: number; working: number } => ({
  waiting: tiles.filter((x) => x.waits && x.kind === 'session' && !x.otherProject).length,
  done: tiles.filter((x) => x.done && !x.otherProject).length,
  working: tiles.filter((x) => x.works && !x.otherProject).length,
});

/** One project's column of the board: its tiles, in the room's order, and what they count. */
export interface RoomProject {
  path: string;
  name: string;
  tiles: RoomTile[];
  counts: { waiting: number; done: number; working: number };
}

/**
 * The room's board, project by project: a column per project with its own tiles, in the room's
 * order, so the project where something waits for the person goes first. Each tile is in one
 * column only; the teams are gathered inside it (`roomTeams` on the column's tiles).
 */
export function roomProjects(tiles: readonly RoomTile[]): RoomProject[] {
  const out: RoomProject[] = [];
  for (const t of tiles) {
    let p = out.find((x) => x.path === t.projectPath);
    if (!p) {
      p = { path: t.projectPath, name: t.projectName, tiles: [], counts: { waiting: 0, done: 0, working: 0 } };
      out.push(p);
    }
    p.tiles.push(t);
  }
  for (const p of out) p.counts = roomCounts(p.tiles);
  return out;
}

export interface RoomTeam {
  /** The top coordinator the team gathers (its title, of any project); null for a loose session alone. */
  coordinator: { id: string; name: string; projectPath: string } | null;
  /** Its tiles in tree order: the coordinator first (idle or not), each under its own, with its level. */
  members: { tile: RoomTile; depth: number }[];
}

/**
 * The room by team (issue 189), always: the top coordinator and those that answer to it at any depth
 * and of any project, each at its level, and a loose session as a team of one. The teams follow the
 * room's order by their first tile, so a team where something waits for the person goes first.
 */
export function roomTeams(tiles: readonly RoomTile[]): RoomTeam[] {
  const all = sessions.value;
  const open = (id: string | null | undefined) => (id ? all.find((x) => x.id === id && x.status === 'open') : undefined);
  /** The top coordinator open above a session, and how many steps up it is. */
  const rootOf = (t: RoomTile): { id: string; depth: number } => {
    if (!t.session) return { id: t.id, depth: 0 };
    let id = t.session.id;
    let depth = 0;
    const seen = new Set<string>([id]);
    for (let parent = open(t.session.parentId); parent && !seen.has(parent.id); parent = open(parent.parentId)) {
      seen.add(parent.id);
      id = parent.id;
      depth++;
    }
    return { id, depth };
  };
  const index = new Map(tiles.map((t, i) => [t.key, i]));
  const byRoot = new Map<string, RoomTile[]>();
  for (const t of tiles) {
    const r = rootOf(t).id;
    byRoot.set(r, [...(byRoot.get(r) ?? []), t]);
  }
  const teams: RoomTeam[] = [];
  for (const [root, list] of byRoot) {
    const head = all.find((x) => x.id === root);
    if (list.length === 1 && list[0]!.id === root || !head) {
      for (const t of list) teams.push({ coordinator: null, members: [{ tile: t, depth: 0 }] });
      continue;
    }
    // Tree order: walk down from the coordinator through the open sessions, each level in the
    // room's order (what waits first), taking the active ones as they come.
    const members: RoomTeam['members'] = [];
    const active = new Map(list.map((t) => [t.id, t]));
    const walk = (id: string, depth: number, seen: Set<string>) => {
      const t = active.get(id);
      if (t) members.push({ tile: t, depth });
      const kids = all.filter((x) => x.parentId === id && x.status === 'open' && !seen.has(x.id));
      const rank = (k: SessionSummary) => index.get(`session:${k.id}`) ?? Infinity;
      for (const k of kids.sort((a, b) => rank(a) - rank(b))) walk(k.id, depth + 1, new Set(seen).add(k.id));
    };
    walk(root, 0, new Set([root]));
    // Anything the walk could not reach (a cycle in the data) still shows, at its own level.
    for (const t of list) if (!members.some((m) => m.tile === t)) members.push({ tile: t, depth: rootOf(t).depth });
    teams.push({ coordinator: { id: head.id, name: head.name, projectPath: head.projectPath }, members });
  }
  const first = (team: RoomTeam) => Math.min(...team.members.map((m) => index.get(m.tile.key) ?? Infinity));
  return teams.sort((a, b) => first(a) - first(b));
}

/** A waiting card's kind in words, as Te toca says it. */
export function cardWord(c: Card | undefined, cap: boolean | undefined): Key {
  if (cap) return 'card.kind.cap';
  if (!c) return 'rail.state.yours';
  if (c.kind === 'ask') return `ask.kind.${c.ask.ask}`;
  if (c.kind === 'cut') return 'card.kind.cut';
  const s = c.session;
  // A turn that ended well waits only when its coordinator did not collect it in time.
  if (s.lastTurnOk !== false) return 'yourTurn.expired';
  const run = s.origin === 'routine';
  if (s.lastTurnDenied) return run ? 'card.kind.runDenied' : 'card.kind.denied';
  if (s.lastTurnRefused) return run ? 'card.kind.runRefused' : 'card.kind.refused';
  return run ? 'card.kind.runFailed' : 'card.kind.failed';
}
