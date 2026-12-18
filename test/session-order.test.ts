import { test } from 'node:test';
import assert from 'node:assert/strict';
import { aliveBelow, byRankThenActivity, lastActivity, rank, rankedBy, stateDot, stateOf, turnBlockOf, waitsForUser } from '../web/src/session-order.ts';
import { findWorktree, hasWorkToMerge, mergeFacts, offersMerge, outsideCount } from '../web/src/worktree-facts.ts';
import { railProjectsOf } from '../web/src/rail-projects.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ProjectView, SessionSummary } from '../src/shared/api.ts';
import type { WorktreeView } from '../web/src/api.ts';

type S = Pick<SessionSummary, 'status' | 'state' | 'asks' | 'unseen' | 'interrupted' | 'lastTurnOk' | 'busySince' | 'lastTurnAt' | 'createdAt'> & { name: string };
const idle = (name: string, createdAt: number, lastTurnAt: number | null = null): S =>
  ({ name, status: 'open', state: 'idle', asks: [], unseen: false, interrupted: null, lastTurnOk: null, busySince: null, lastTurnAt, createdAt });
const names = (list: S[]) => [...list].sort(byRankThenActivity).map((s) => s.name);

test('within a group, the session with the latest activity goes first, not the oldest one', () => {
  const old = idle('old', 1_000, 9_000);
  const recent = idle('recent', 5_000, 6_000);
  const neverRan = idle('never-ran', 7_000);
  assert.deepEqual(names([recent, neverRan, old]), ['old', 'never-ran', 'recent']);
});

test('the group still wins: what asks, then what is to see, then what works, then the idle ones', () => {
  const working: S = { ...idle('working', 1_000, 2_000), state: 'running', busySince: 3_000 };
  const idleNewer = idle('idle-newer', 4_000, 9_000);
  const asks: S = { ...idle('asks', 400, 900), asks: [{ id: 'q' }] as never };
  const toSee: S = { ...idle('to-see', 500, 1_000), unseen: true };
  assert.deepEqual(names([idleNewer, working, toSee, asks]), ['asks', 'to-see', 'working', 'idle-newer']);
  assert.deepEqual([asks, toSee, working, idleNewer].map((s) => rank(s)), [0, 1, 2, 4]);
});

test('activity is the turn running now or the end of the last one', () => {
  assert.equal(lastActivity({ ...idle('a', 1_000, 5_000), busySince: 8_000 }), 8_000);
  assert.equal(lastActivity(idle('b', 1_000, 5_000)), 5_000);
  assert.equal(lastActivity(idle('c', 1_000)), 1_000);
});

const wt = (over: Partial<WorktreeView>): WorktreeView => ({
  path: '/r/.claude/worktrees/x', repo: '/r', branch: 'x', locked: false, clean: true, merged: true, parked: false,
  trashedUntil: null, canMergeHere: false, mainProtected: false, changed: 0, ahead: 0, ...over,
});

test('merging is offered only when the worktree has something to bring into main', () => {
  assert.equal(hasWorkToMerge(wt({})), false);
  assert.equal(hasWorkToMerge(wt({ merged: false, ahead: 2 })), true);
  assert.equal(hasWorkToMerge(wt({ clean: false, changed: 1 })), true);
  assert.equal(hasWorkToMerge(null), false);
  assert.equal(hasWorkToMerge(undefined), false);
});

test('the card says what there is to merge, and the session finds its worktree', () => {
  const tr = makeT('es');
  assert.equal(mergeFacts(wt({ merged: false, clean: false, ahead: 3, changed: 2 }), tr), '3 commits fuera de main · 2 ficheros sin commit');
  assert.equal(mergeFacts(wt({ merged: false, ahead: 1 }), tr), '1 commit fuera de main');
  const list = [wt({ path: '/r/.claude/worktrees/a' }), wt({ path: '/r/.claude/worktrees/ab' })];
  assert.equal(findWorktree(list, '/r/.claude/worktrees/ab/src')?.path, '/r/.claude/worktrees/ab');
  assert.equal(findWorktree(list, '/r'), null);
});

test('the version panel offers the merge only when the worktree has something to merge', () => {
  assert.equal(offersMerge(false, true, undefined), false); // still loading
  assert.equal(offersMerge(false, true, null), true); // not one of the project's worktrees: as before
  assert.equal(offersMerge(false, true, wt({})), false); // clean and merged
  assert.equal(offersMerge(false, true, wt({ merged: false, ahead: 4 })), true);
  assert.equal(offersMerge(false, true, wt({ clean: false, changed: 1 })), true);
  assert.equal(offersMerge(false, false, undefined), true); // outside a worktree: as before
  assert.equal(offersMerge(true, true, wt({ merged: false })), false); // on main: never
});

test('the panel counts the worktree\'s own commits outside main, not every branch in the history', () => {
  assert.equal(outsideCount(wt({ ahead: 0 }), 4), 0);
  assert.equal(outsideCount(wt({ ahead: 4 }), 4), 4);
  assert.equal(outsideCount(undefined, 4), 4);
  assert.equal(outsideCount(null, 3), 3);
});

const task = { id: 't1', description: 'npm test', startedAt: 1_000 };
/** A row of the coordination tree, with the fields the state needs. */
type Row = Pick<SessionSummary, 'id' | 'parentId' | 'status' | 'state' | 'asks' | 'unseen' | 'interrupted' | 'lastTurnOk' | 'tasks' | 'quietSince' | 'failStreak'>;
const row = (id: string, over: Partial<Row> = {}): Row =>
  ({ id, parentId: null, status: 'open', state: 'idle', asks: [], unseen: false, interrupted: null, lastTurnOk: null, tasks: [], ...over });

test('a session with background tasks is working; one with live sessions below is waiting', () => {
  assert.deepEqual(stateOf(row('idle')), { dot: 'dot-idle', word: 'rail.state.idle' });
  assert.deepEqual(stateOf(row('task', { tasks: [task] })), {
    dot: 'dot-running', word: 'rail.state.background', n: 1, hint: 'rail.state.backgroundHint',
  });
  assert.deepEqual(stateOf(row('waits'), 2), {
    dot: 'dot-waiting', word: 'rail.state.waitingBelow', n: 2, hint: 'rail.state.waitingBelowHint',
  });
  // A turn of its own wins over what hangs below: it says «trabajando», not the background word.
  assert.deepEqual(stateOf(row('running', { state: 'running', tasks: [task] }), 2), {
    dot: 'dot-running', word: 'rail.state.running',
  });
});

test('a stuck session has its own dot: no news from its minutes, failing from its count; an ask wins', () => {
  const at = 1_000_000_000;
  const quiet = row('quiet', { state: 'running', quietSince: at - 12 * 60_000 });
  assert.equal(stateDot(quiet), 'dot-stuck');
  assert.deepEqual(stateOf(quiet, { now: at }), { dot: 'dot-stuck', word: 'state.stuckQuiet', n: 12 });
  const live = row('live', { state: 'running', quietSince: Date.now() - 12 * 60_000 });
  assert.deepEqual(stateOf(live), { dot: 'dot-stuck', word: 'state.stuckQuiet', n: 12 }, 'the page clock when no facts give one');
  const failing = row('failing', { state: 'running', failStreak: 3 });
  assert.equal(stateDot(failing), 'dot-stuck');
  assert.deepEqual(stateOf(failing, { now: at }), { dot: 'dot-stuck', word: 'state.stuckFailing', n: 3 });
  const both = row('both', { state: 'running', quietSince: at - 20 * 60_000, failStreak: 4 });
  assert.deepEqual(stateOf(both, { now: at }), { dot: 'dot-stuck', word: 'state.stuckFailing', n: 4 }, 'failing wins over no news');
  const asking = row('asking', { state: 'requires_action', asks: [{ id: 'q' }] as never, quietSince: at - 20 * 60_000, failStreak: 3 });
  assert.equal(stateDot(asking), 'dot-yours');
  assert.equal(stateOf(asking, { now: at }).dot, 'dot-yours', 'a pending question or permission wins');
});

test('the dot keeps Te toca first and only says «ociosa» with nothing alive anywhere', () => {
  assert.equal(stateDot(row('closed', { status: 'closed' }), 1), 'dot-closed');
  assert.equal(stateDot(row('yours', { asks: [{ id: 'q' }] as never }), 1), 'dot-yours');
  assert.equal(stateDot(row('to-see', { unseen: true }), 1), 'dot-see');
  assert.equal(stateDot(row('orphan', { state: 'orphan' }), 1), 'dot-orphan');
  assert.equal(stateDot(row('starting', { state: 'starting' }), 1), 'dot-starting');
  assert.equal(stateDot(row('running', { state: 'running' }), 1), 'dot-running');
  assert.equal(stateDot(row('task', { tasks: [task] }), 1), 'dot-running');
  assert.equal(stateDot(row('waits'), 1), 'dot-waiting');
  assert.equal(stateDot(row('idle')), 'dot-idle');
});

/** The fields the person's turn needs: Te toca's rule (spec 6). */
const turn = (id: string, over: Partial<Row> = {}): Row => ({ ...row(id), lastTurnOk: true, ...over });

test('«te toca» only when the session asks something; a finished turn not looked at is «para ver»', () => {
  const permission = turn('permission', { state: 'requires_action', asks: [{ id: 'p', ask: 'permission' }] as never });
  const cut = turn('cut', { interrupted: 'restart' as never });
  const failed = turn('failed', { unseen: true, lastTurnOk: false });
  const finished = turn('finished', { unseen: true });
  const seen = turn('seen');
  const idleOne = turn('idle', { lastTurnOk: null });
  // Te toca's blocks: «Te esperan» and «Para ver», and nothing for what was seen or never ran.
  assert.deepEqual([permission, cut, failed, finished, seen, idleOne].map((s) => turnBlockOf(s)), ['waiting', 'waiting', 'waiting', 'see', null, null]);
  // An answer its coordinator left ten minutes uncollected comes back as something to fix.
  assert.equal(turnBlockOf(finished, true), 'waiting');
  assert.equal(turnBlockOf({ ...finished, status: 'closed' }), null, 'a closed one asks nothing');
  // The same rule for the dot and its word, and for whether it waits for the person.
  assert.deepEqual([permission, cut, failed, finished, seen, idleOne].map((s) => stateDot(s)), ['dot-yours', 'dot-yours', 'dot-yours', 'dot-see', 'dot-idle', 'dot-idle']);
  assert.deepEqual(stateOf(finished), { dot: 'dot-see', word: 'rail.state.see' });
  assert.equal(stateDot(finished, { expired: true }), 'dot-yours');
  assert.deepEqual([permission, cut, failed, finished, seen].map((s) => waitsForUser(s)), [true, true, true, false, false]);
  // A finished turn its coordinator holds is neither: it is the coordinator's.
  assert.equal(stateDot(finished, { delegatedTo: 'jefa' }), 'dot-idle');
  assert.equal(stateDot(finished, { needsYou: false }), 'dot-idle');
  // A coordinator held at its cap waits for «Seguir»: Te toca counts it, so does the dot.
  assert.equal(stateDot(seen, { held: true }), 'dot-yours');
});

test('with its facts, an answer left uncollected and a coordinator at its cap wait and go first too', () => {
  const at = (name: string, over: Partial<S> = {}): S => ({ ...idle(name, 1_000, 2_000), lastTurnOk: true, ...over });
  const held = at('held');
  const expired = at('expired', { unseen: true });
  const toSee = at('to-see', { unseen: true, lastTurnAt: 9_000 });
  const working: S = { ...at('working'), state: 'running', busySince: 3_000 };
  const facts = (s: S) => (s.name === 'held' ? { held: true } : s.name === 'expired' ? { expired: true } : {});
  assert.equal(waitsForUser(held), false, 'without its facts nobody knows the cap');
  assert.deepEqual([held, expired, toSee, working].map((s) => waitsForUser(s, facts(s))), [true, true, false, false]);
  assert.deepEqual([held, expired, toSee, working].map((s) => rank(s, facts(s))), [0, 0, 1, 2]);
  assert.deepEqual([working, toSee, held, expired].sort(rankedBy(facts)).map((s) => s.name), ['held', 'expired', 'to-see', 'working']);
  assert.equal(waitsForUser({ ...held, status: 'closed' }, { held: true }), false, 'a closed one asks nothing');
});

test('how many sessions below each one are alive: children, grandchildren, background tasks and orphans', () => {
  const root = row('root');
  const mid = row('mid', { parentId: 'root' });
  const leaf = row('leaf', { parentId: 'mid', state: 'running' });
  const ask = row('ask', { parentId: 'root', state: 'requires_action' });
  const bg = row('bg', { parentId: 'root', tasks: [task] });
  const done = row('done', { parentId: 'root' });
  const closed = row('closed', { parentId: 'root', status: 'closed' });
  const orphan = row('orphan', { parentId: 'root', status: 'closed', state: 'orphan' });
  const below = aliveBelow([root, mid, leaf, ask, bg, done, closed, orphan]);
  assert.equal(below.get('root'), 4, 'the leaf, the ask, the task and the one finishing outside');
  assert.equal(below.get('mid'), 1, 'the leaf, one level down');
  assert.equal(below.get('done'), undefined, 'a finished one is not alive');
});

test('a cycle in the data does not hang the count', () => {
  const a = row('a', { parentId: 'b' });
  const b = row('b', { parentId: 'a', state: 'running' });
  const below = aliveBelow([a, b]);
  assert.equal(below.get('a'), 1);
  assert.equal(below.get('b'), undefined, 'it never counts itself, however the data loops');
});

const proj = (path: string, over: Partial<ProjectView> = {}): ProjectView => ({
  id: path, path, name: path.slice(1), exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 0, ...over,
});

test('the rail shows a quiet project while an outside session (the IDE) is alive in it', () => {
  const now = 100 * 864e5;
  const list = [proj('/quiet'), proj('/starred', { starred: true }), proj('/recent', { lastActivity: now - 864e5 }), proj('/open'), proj('/hidden', { hidden: true })];
  const shown = (live: string[], open: string[] = []) => railProjectsOf(list, new Set(open), live, now).map((p) => p.path);
  assert.deepEqual(shown([]), ['/starred', '/recent']);
  assert.deepEqual(shown(['/quiet/.claude/worktrees/x']), ['/quiet', '/starred', '/recent']);
  assert.deepEqual(shown(['/quietness']), ['/starred', '/recent']); // another folder that only starts the same
  assert.deepEqual(shown([], ['/open']), ['/starred', '/recent', '/open']);
  assert.deepEqual(shown(['/hidden']), ['/starred', '/recent']); // hidden stays hidden
});
