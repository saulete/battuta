import type { ExternalLive, ProjectView, SessionSummary } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import { attention } from './attention.ts';
import { kindModule, kindsOn } from './automation.ts';
import { sessionUrgency } from './context-lists.ts';
import { dependsOn } from './coordination.ts';
import { coordinatorCap, waitingForSeguir } from './coordinator-cap.ts';
import { doingText } from './doing.ts';
import { ago, elapsed } from './format.ts';
import { isOn, officeKey } from './modules.ts';
import { isPinned } from './pins.ts';
import { shownPlace } from './place.ts';
import { within } from './rail-projects.ts';
import { aliveBelow, lastActivity, rankedBy, stateDot, stateOf, stateVars, turnBlockOf, type StateDot } from './session-order.ts';
import { activeProjects, isBusy, projectName, projects, sessions, sessionsWaiting, shownExternal, workingNow } from './sessions.ts';
import { appState, now, route, routeId, t } from './store.ts';
import { norm } from './text-match.ts';

/**
 * Sesiones' column: the sessions of each project, with the rules the rail had before the
 * redesign: what waits for the person first (a child or grandchild too, saying whom it
 * answers to), then the pinned ones, what works, and the recent ones (stopped roots with something
 * done in the recent hours, `RECENT_SHOWN` at most; the rest is «N más»). Children hang under their
 * head, one level per generation, with the same rules; what waits or is pinned is on top and is not
 * repeated below. Live outside sessions of the project keep their row.
 *
 * Three changes from the old rail, each on purpose: a routine's run shows while it works as well as
 * while it waits (and never with Rutinas off); the session on screen always has its row, closed or
 * not, so the column is never without its mark; the indent says whom a child answers to, so only a
 * child whose head is in another project says it. Projects with no row are left out, and every
 * project shows all its rows: there is nothing to fold.
 */

/** How many recent ones a project shows before «N más»: what waits, is pinned or works is never cut. */
export const RECENT_SHOWN = 5;
/** At most this many rows in the filter; past it, the person types more. */
export const FILTER_SHOWN = 30;

/** A dot's tone in the design system's colours. */
export type DotTone = 'amber' | 'accent' | 'green' | 'red' | 'neutral';

export interface ColumnRow {
  key: string;
  kind: 'session' | 'outside';
  id: string;
  name: string;
  tone: DotTone;
  /** The dot pulses: a turn running or starting. */
  pulse: boolean;
  /** The state in words, whom it answers to and its worktree: the row's second line. */
  sub: string;
  /** «hace 2 h», at the right of the second line; empty while a turn runs (its time is in `sub`). */
  when: string;
  /** What waits for the person: in bold. */
  strong: boolean;
  /** The session on screen. */
  current: boolean;
  /** A head with the session on screen somewhere under it. */
  ancestor: boolean;
  /** 0 under the project, 1 a child, 2 a grandchild… */
  depth: number;
  hint?: string;
  pinned?: boolean;
  /** What it created in Automatizar, of the kinds whose module is on. */
  auto?: number;
  /** An Automatizar draft not saved yet. */
  draft?: boolean;
  /** It waits for the person (also for the folded head's count). */
  waits: boolean;
  /** Only a recent one: it is not alive. */
  recent: boolean;
  kids?: ColumnRow[];
}

export interface ColumnProject {
  project: ProjectView;
  rows: ColumnRow[];
  /** Recent ones past the first `RECENT_SHOWN`. */
  more: number;
  /** Rows working or waiting for the person, children included: whether something is open here. */
  live: number;
  /** Those that work, from the same source as every other number (`workingNow`). */
  working: number;
  /** The sessions that wait for the person (`sessionsWaiting`). */
  waiting: number;
  /** The recent ones it shows. */
  recents: number;
}

export const toneOf = (dot: string): DotTone =>
  dot === 'dot-yours' || dot === 'dot-stuck' ? 'amber'
    : dot === 'dot-running' || dot === 'dot-starting' || dot === 'dot-waiting' || dot === 'dot-orphan' ? 'accent'
      : 'neutral';

/** Working or waiting for the person: what a project's head counts as active, idle team members aside. */
const countsActive = (dot: StateDot): boolean =>
  dot === 'dot-yours' || dot === 'dot-running' || dot === 'dot-starting' || dot === 'dot-stuck' || dot === 'dot-orphan';

/** A live outside session: «espera en el IDE» («en tu editor» without the developer tools), «trabaja en la terminal», «en el IDE». */
export const outsideWord = (x: Pick<ExternalLive, 'status' | 'entrypoint'>): Key => {
  const e = x.entrypoint ?? '';
  const ide = e.includes('vscode') || e.includes('jetbrains') || e.includes('ide');
  if (x.status === 'waiting') return ide ? officeKey('rail.state.waitsIde', 'rail.state.waitsIdeOffice') : 'sessions.waitsTerminal';
  if (x.status === 'busy') return ide ? officeKey('rail.state.busyIde', 'rail.state.busyIdeOffice') : 'sessions.busyTerminal';
  return ide ? officeKey('rail.state.inIde', 'rail.state.inIdeOffice') : 'sessions.inTerminal';
};

/** Battuta's own processes are never an outside session of the person's. */
const ownProcess = (x: Pick<ExternalLive, 'entrypoint'>): boolean => (x.entrypoint ?? '').startsWith('sdk-');

/** The session on screen, from the address (`#/session/<id>`, `#/outside/<id>`). */
const onScreen = (kind: 'session' | 'outside', id: string): boolean => route.value === kind && routeId.value === id;

/** What every project's rows share, computed once per drawing. */
interface Shared {
  all: SessionSummary[];
  at: number;
  lang: 'es' | 'en';
  below: Map<string, number>;
  delegation: ReturnType<typeof attention>;
  byCap: Set<string>;
  cur: SessionSummary | undefined;
}

const shared = (): Shared => {
  const all = sessions.value;
  const at = now.value;
  const open = all.filter((s) => s.status === 'open');
  return {
    all,
    at,
    lang: appState.value?.lang ?? 'es',
    below: aliveBelow(all),
    delegation: attention(all, at),
    byCap: new Set(waitingForSeguir(open, coordinatorCap.value).map((x) => x.s.id)),
    cur: route.value === 'session' && routeId.value ? all.find((x) => x.id === routeId.value) : undefined,
  };
};

const factsOf = (c: Shared, s: SessionSummary) => ({
  liveBelow: c.below.get(s.id) ?? 0,
  delegatedBelow: c.delegation.below.get(s.id) ?? 0,
  delegatedTo: c.delegation.delegated.get(s.id)?.by.name ?? null,
  needsYou: s.origin === 'routine' || c.delegation.need.has(s.id),
  expired: c.delegation.expired.has(s.id),
  held: c.byCap.has(s.id),
  now: c.at,
});

/** A routine's run is in the column while it works, waits for the person or is to see, and only with Rutinas on. */
const runShows = (s: SessionSummary): boolean =>
  isOn('routines') && (turnBlockOf(s) !== null || isBusy(s) || s.state === 'orphan');

/** The rows of one project. */
function projectRows(p: ProjectView, c: Shared): Omit<ColumnProject, 'project'> {
  const tr = t.value;
  const { all, at, lang, delegation } = c;
  const mine = all.filter((s) => s.projectPath === p.path);
  const inFront = c.cur?.id ?? null;
  // What is open here; a routine's run only while it works or waits. The session on screen always,
  // whatever its state: the column never loses its mark.
  const open = mine.filter((s) => (s.status === 'open' && (s.origin !== 'routine' || runShows(s))) || s.id === inFront);
  const hours = appState.value?.ui.recents?.hours ?? 20;
  const since = at - hours * 3_600_000;
  // A head with an open session below is the head of an open team: while someone in it did something
  // within the recent hours, it stays in sight like a pinned one, its whole open branch hangs under it,
  // and it takes no recent slot. A team left idle for days goes back to the old ones.
  const openKids = new Map<string, SessionSummary[]>();
  for (const s of open) if (s.parentId) openKids.set(s.parentId, [...(openKids.get(s.parentId) ?? []), s]);
  const branchOf = (headId: string): string[] => {
    const seen = new Set<string>();
    const stack = [headId];
    while (stack.length) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      for (const k of openKids.get(id) ?? []) stack.push(k.id);
    }
    return [...seen];
  };
  const openById = new Map(open.map((s) => [s.id, s]));
  const heads = open.filter((s) => s.origin !== 'routine' && (openKids.get(s.id)?.length ?? 0) > 0)
    .map((s) => ({ s, branch: branchOf(s.id) }))
    .filter(({ branch }) => branch.some((id) => lastActivity(openById.get(id)!) >= since));
  // What works, waits, is yours, is an orphan, is starting or waits by its cap is alive; so is the
  // session on screen. Idle ones do not show, save the head that keeps a live one from hanging loose.
  // A delegated child of another project stays in its own project; in the coordinator's project the
  // head shows instead, with how many answers it holds.
  const elsewhere = (s: SessionSummary) => delegation.delegated.has(s.id) && delegation.delegated.get(s.id)!.by.projectPath !== s.projectPath;
  const live = open.filter((s) =>
    stateDot(s, factsOf(c, s)) !== 'dot-idle' || c.byCap.has(s.id) || s.id === inFront ||
    (delegation.below.get(s.id) ?? 0) > 0 || elsewhere(s));
  // A pinned one (this person's pins) shows too, idle or not, and brings its head along.
  const pinnedHere = new Set((appState.value?.ui.pins ?? []).filter((id) => open.some((x) => x.id === id && x.origin !== 'routine')));
  const shown = new Set([...live.map((s) => s.id), ...pinnedHere, ...heads.map(({ s }) => s.id)]);
  // An idle coordinator with a live session below comes back as the head of its tree; the loop climbs
  // the whole chain, so no live one shows without its head.
  let changed = true;
  while (changed) {
    changed = false;
    for (const s of open) {
      if (shown.has(s.id)) continue;
      if (open.some((x) => x.parentId === s.id && shown.has(x.id))) { shown.add(s.id); changed = true; }
    }
  }
  // The open team of a head is shown whole: a grandchild does not need to have done something lately.
  for (const { branch } of heads) for (const id of branch) shown.add(id);
  const visible = open.filter((s) => shown.has(s.id));
  const ids = new Set(visible.map((s) => s.id));
  const openIds = new Set(open.map((x) => x.id));
  const byRank = rankedBy((x: SessionSummary) => factsOf(c, x));
  const roots = visible.filter((s) => !s.parentId || !ids.has(s.parentId)).sort(byRank);
  // The order, by roots — children always stay in their tree: a team where something waits for the
  // person (the root or anyone under it); the pinned roots, in the order they were pinned; what works;
  // the recent ones, roots only, idle and with something done lately.
  const pins = appState.value?.ui.pins ?? [];
  const yours = (x: SessionSummary) => stateDot(x, factsOf(c, x)) === 'dot-yours';
  // Below it in the tree drawn here: the climb goes only through the shown sessions of this project,
  // so one hanging from a closed parent (a root of its own) never lifts another root.
  const byId = new Map(visible.map((s) => [s.id, s]));
  const rootOf = (s: SessionSummary): string => {
    const seen = new Set<string>();
    let cur = s;
    while (cur.parentId && byId.has(cur.parentId) && !seen.has(cur.id)) { seen.add(cur.id); cur = byId.get(cur.parentId)!; }
    return cur.id;
  };
  const waitsBelow = (root: SessionSummary) => visible.some((x) => x.id !== root.id && yours(x) && rootOf(x) === root.id);
  const first = roots.filter((x) => yours(x) || waitsBelow(x)).sort(byRank);
  const firstIds = new Set(first.map((x) => x.id));
  const rootIds = new Set(roots.map((x) => x.id));
  const pinned = pins.map((id) => open.find((x) => x.id === id && x.origin !== 'routine')).filter((x): x is SessionSummary => !!x);
  const pinnedIds = new Set(pinned.map((x) => x.id));
  const second = pinned.filter((x) => rootIds.has(x.id) && !firstIds.has(x.id));
  const secondIds = new Set(second.map((x) => x.id));
  const third = roots.filter((x) => !firstIds.has(x.id) && !secondIds.has(x.id));
  const taken = new Set([...first, ...second, ...third].map((x) => x.id));
  const recent = open.filter((x) => (!x.parentId || !openIds.has(x.parentId)) && x.origin !== 'routine' && x.status === 'open' && !taken.has(x.id) && lastActivity(x) >= since)
    .sort((a, b) => lastActivity(b) - lastActivity(a));
  const recentIds = new Set(recent.slice(0, RECENT_SHOWN).map((x) => x.id));
  // The children of a session here: what waits, what works, the rest by activity.
  const kidRank = (x: SessionSummary) => sessionUrgency(x, stateDot(x, factsOf(c, x)));
  const kidsOf = (id: string) => open.filter((x) => x.parentId === id).sort((a, b) => kidRank(a) - kidRank(b) || lastActivity(b) - lastActivity(a));
  // The session on screen and its chain: always in sight, under their heads.
  const chain = new Set<string>();
  for (let a = inFront; a && !chain.has(a); a = all.find((x) => x.id === a)?.parentId ?? null) chain.add(a);
  // Under a head, the same rules as above: alive (waiting for the person too), pinned, on screen, or
  // done something lately.
  const kidShows = (x: SessionSummary) => ids.has(x.id) || chain.has(x.id) || pinnedIds.has(x.id) || (x.origin !== 'routine' && lastActivity(x) >= since);
  let liveCount = 0;
  const sessionRow = (s: SessionSummary, group: string, depth: number, path: ReadonlySet<string> = new Set()): ColumnRow => {
    const v = stateOf(s, factsOf(c, s));
    const args = stateVars(v);
    const busyTime = v.dot === 'dot-running' && v.n === undefined && s.busySince ? elapsed(lang, Math.max(0, at - s.busySince)) : null;
    // A turn running says what it does («Edita src/es.json»), and its time; otherwise the state in words.
    const doing = v.dot !== 'dot-stuck' && (s.state === 'running' || s.state === 'starting') && s.status === 'open';
    const word = s.status === 'archived' ? tr('sessions.archived')
      : doing ? [doingText(s), busyTime].filter(Boolean).join(' · ')
        : busyTime ? `${tr('rail.state.running')} · ${busyTime}`
          : tr(v.word, args);
    const parent = s.parentId ? all.find((x) => x.id === s.parentId) : undefined;
    const bits = [word];
    // Whom it answers to, only when its head is in another project: under its head here the indent
    // already says it, and repeating it would take the second line for nothing.
    if (parent && parent.projectPath !== s.projectPath) {
      bits.push(tr('sessions.childOfOther', { name: parent.name, project: projectName(projectFor(parent.projectPath)?.path ?? parent.projectPath) }));
    }
    // A coordinator: how many answer to it.
    const answering = all.filter((x) => x.parentId === s.id && x.status === 'open').length;
    if (answering) bits.push(tr(answering === 1 ? 'sessions.room.answeringOne' : 'sessions.room.answeringN', { n: answering }));
    // Its worktree, when it works in one (and Worktrees is on): the project's own folder says nothing.
    const place = isOn('worktrees') ? shownPlace(s) : '';
    if (place && place !== 'main') bits.push(tr('projects.in', { place }));
    const last = lastActivity(s);
    const below = new Set(path).add(s.id);
    const kids = kidsOf(s.id).filter((k) => !below.has(k.id) && kidShows(k)).map((k) => sessionRow(k, group, depth + 1, below));
    const waits = v.dot === 'dot-yours';
    // Only recent: a recent root, or a child shown for what it did lately (not alive, not on screen).
    // It neither counts as active nor keeps its project unfolded.
    const isRecent = (group === 'rest' && recentIds.has(s.id)) || (depth > 0 && !ids.has(s.id) && !chain.has(s.id));
    if (countsActive(v.dot)) liveCount++;
    const made = (s.automations ?? []).filter((a) => !a.missing && isOn(kindModule(a.kind))).length;
    return {
      key: `${group}:${s.id}`, kind: 'session', id: s.id, name: s.name,
      tone: toneOf(v.dot), pulse: v.dot === 'dot-running' || v.dot === 'dot-starting',
      sub: bits.join(' · '), when: last && !s.busySince ? ago(lang, last, at) : '', depth,
      strong: waits, waits, recent: isRecent,
      current: onScreen('session', s.id),
      ancestor: !!c.cur && c.cur.id !== s.id && dependsOn(c.cur, s.id, all),
      ...(v.hint ? { hint: tr(v.hint) } : {}),
      ...(pinnedIds.has(s.id) ? { pinned: true } : {}),
      ...(made ? { auto: made } : {}),
      ...(kindsOn().length && s.automationDraft ? { draft: true } : {}),
      ...(kids.length ? { kids } : {}),
    };
  };
  const rows: ColumnRow[] = [];
  for (const s of first) rows.push(sessionRow(s, 'yours', 0));
  for (const s of second) rows.push(sessionRow(s, 'pinned', 0));
  for (const s of [...third, ...recent.slice(0, RECENT_SHOWN)]) rows.push(sessionRow(s, 'rest', 0));
  // The session on screen that no rule above shows (closed, archived, a head out of sight): its own
  // row, after the rest, so the column always carries its mark.
  const drawn = (list: ColumnRow[]): boolean => list.some((r) => r.id === inFront || (r.kids ? drawn(r.kids) : false));
  if (c.cur && c.cur.projectPath === p.path && !drawn(rows)) rows.push(sessionRow(c.cur, 'here', 0));
  // Outside sessions alive (the IDE, the terminal): read only here, so their dot is grey while they wait.
  for (const x of shownExternal.value.filter((x) => within(x.cwd, p.path) && !ownProcess(x) && !mine.some((s) => s.id === x.id))) {
    if (x.status === 'busy' || x.status === 'waiting') liveCount++;
    rows.push({
      key: `outside:${x.id}`, kind: 'outside', id: x.id, name: x.name ?? x.id.slice(0, 8),
      tone: x.status === 'busy' ? 'accent' : 'neutral', pulse: x.status === 'busy', sub: tr(outsideWord(x)), when: '', depth: 0,
      strong: false, waits: false, recent: false, current: onScreen('outside', x.id), ancestor: false,
    });
  }
  return {
    rows,
    more: Math.max(0, recent.length - RECENT_SHOWN),
    live: liveCount,
    working: workingNow(p.path).count,
    waiting: sessionsWaiting.value.filter((s) => s.projectPath === p.path).length,
    recents: Math.min(recent.length, RECENT_SHOWN),
  };
}

/** The project a folder belongs to: the deepest one listed that holds it (nested projects, Windows paths). */
export const projectFor = (path: string): ProjectView | undefined =>
  projects.value.filter((p) => within(path, p.path)).sort((a, b) => b.path.length - a.path.length)[0];

/**
 * Every project of the column, in the rail's order (Mi Espacio, favourites, active this week, with
 * something open or alive outside), the apps' projects too, each with its rows. A project with no row is left out: an empty
 * head only takes room. The project of the session on screen is there even when no rule would list
 * it, because it always has that row.
 */
export function columnProjects(): ColumnProject[] {
  const c = shared();
  const list = [...activeProjects.value];
  const extra = c.cur ? projects.value.find((p) => p.path === c.cur!.projectPath) : undefined;
  if (extra && !list.some((p) => p.id === extra.id)) list.push(extra);
  return list.map((project) => ({ project, ...projectRows(project, c) })).filter((p) => p.rows.length > 0);
}

/** One step of J and K: a session or an outside session, in the order the column draws them. */
export type ColumnStop = { kind: 'session' | 'outside'; id: string };

/** The rows the column shows, flattened in drawing order, children included. */
export function columnStops(list: readonly ColumnProject[]): ColumnStop[] {
  const out: ColumnStop[] = [];
  const walk = (rows: readonly ColumnRow[]) => { for (const r of rows) { out.push({ kind: r.kind, id: r.id }); if (r.kids) walk(r.kids); } };
  for (const p of list) walk(p.rows);
  return out;
}

export interface FilterHit {
  key: string;
  kind: 'session' | 'outside';
  id: string;
  name: string;
  /** The project's folder it is grouped under. */
  group: string;
  sub: string;
  tone: DotTone;
  current: boolean;
  pinned: boolean;
}

/**
 * «Filtrar sesiones»: every session of Battuta (open, closed, archived, children too), newest first,
 * then the live outside ones, whose name holds `q` (any case, any accent); each with the state the
 * column gives it. `FILTER_SHOWN` at most; `total` says how many there are.
 */
export function filterHits(q: string): { shown: FilterHit[]; total: number } {
  const tr = t.value;
  const c = shared();
  const n = norm(q.trim());
  const ours = c.all.filter((s) => norm(s.name).includes(n)).sort((a, b) => lastActivity(b) - lastActivity(a)).map((s): FilterHit => {
    const v = stateOf(s, factsOf(c, s));
    const word = s.status === 'archived' ? tr('sessions.archived') : tr(v.word, stateVars(v));
    const when = lastActivity(s);
    return { key: s.id, kind: 'session', id: s.id, name: s.name, group: s.projectPath, sub: [word, ago(c.lang, when, c.at)].join(' · '), tone: toneOf(v.dot), current: onScreen('session', s.id), pinned: isPinned(s.id) };
  });
  // Live outside ones, never Battuta's own processes; after ours, with no date to sort by.
  const outside = shownExternal.value.filter((x) => !ownProcess(x) && norm(x.name ?? '').includes(n) && !c.all.some((s) => s.id === x.id)).map((x): FilterHit => ({
    key: x.id, kind: 'outside', id: x.id, name: x.name ?? x.id.slice(0, 8), group: projectFor(x.cwd)?.path ?? x.cwd,
    sub: tr(outsideWord(x)), tone: x.status === 'busy' ? 'accent' : 'neutral', current: onScreen('outside', x.id), pinned: false,
  }));
  const found = [...ours, ...outside];
  return { shown: found.slice(0, FILTER_SHOWN), total: found.length };
}

/** A group's title: its project's name (the one its app gives it); one no longer listed, its folder's. */
export const groupName = (path: string): string => projectName(path);
