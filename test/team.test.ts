import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { Team, TeamError } from '../src/core/team/index.ts';
import type { TeamLaunch } from '../src/core/team/index.ts';
import { isActiveChild, limitsOf, DEFAULT_MESSAGES } from '../src/core/team/limits.ts';
import { defaultSettings, SettingsSchema } from '../src/core/prefs.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { WorktreeView } from '../src/core/worktrees.ts';
import { tempDir } from './helpers.ts';

/** The switch of the team (spec 6, phase 3): off by default, explicit when touched, and its brakes. */
const summary = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id, name: id, status: 'open', origin: 'battuta', state: 'idle', parentId: null, projectPath: '/work', createdAt: 100, permissionMode: 'default', queue: [],
  ...extra,
}) as unknown as SessionSummary;

async function world(opts: { trees?: WorktreeView[] } = {}) {
  const { dir, cleanup } = await tempDir();
  const settings = defaultSettings();
  let all = [summary('old')];
  const launched: TeamLaunch[] = [];
  const sent: [string, string, string][] = [];
  const spent: string[] = [];
  const notes: [string, string][] = [];
  let n = 0;
  const team = new Team(join(dir, 'team.json'), {
    settings, save: async () => {}, sessions: () => all, session: (id) => all.find((x) => x.id === id) ?? null,
    launch: async (o) => {
      launched.push(o);
      const id = `child-${++n}`;
      all = [...all, summary(id, { parentId: o.parentId, origin: 'child', cwd: o.cwd, permissionMode: o.permissionMode })];
      await o.beforeFirstTurn?.(id);
      return id;
    },
    note: (id, text) => { notes.push([id, text]); },
    text: () => 'the worktree is gone', send: async (to, text, from) => { sent.push([to, text, from]); }, cap: { spend: (id) => { spent.push(id); return spent.length < 3; }, refund: () => {} }, answer: async () => ({}), attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
    turnLink: (id) => (id === 'old' ? { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) } : null),
    ...(opts.trees ? { worktrees: async () => opts.trees! } : {}),
  });
  await team.load();
  return { dir, settings, team, cleanup, launched, notes, sent, set: (next: SessionSummary[]) => { all = next; }, all: () => all };
}

test('the team is off by default: an existing session and a new one create no daughters', async () => {
  const w = await world();
  try {
    assert.equal(w.team.enabled('old'), false);
    assert.equal(w.team.enabled('new'), false, 'a session born after does not inherit an off default');
    assert.equal(w.team.view().sessions.old?.enabled, false);
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'hola' }), (e: TeamError) => e.code === 'team-off');
  } finally { await w.cleanup(); }
});

test('the default only reaches sessions of the person born after it was turned on', async () => {
  const w = await world();
  try {
    w.settings.team.defaultOn = true;
    w.settings.team.defaultSince = 200;
    const old = summary('old', { createdAt: 100 });
    const fresh = summary('fresh', { createdAt: 201 });
    const child = summary('child', { createdAt: 201, origin: 'child', parentId: 'fresh' });
    const run = summary('run', { createdAt: 201, origin: 'routine' });
    w.set([old, fresh, child, run]);
    assert.equal(w.team.enabled('old'), false);
    assert.equal(w.team.enabled('fresh'), true);
    assert.equal(w.team.enabled('child'), false, 'a daughter does not inherit the switch');
    assert.equal(w.team.enabled('run'), false, 'a routine run does not inherit it');
  } finally { await w.cleanup(); }
});

test('an explicit switch wins over the default and survives a reload', async () => {
  const w = await world();
  try {
    w.settings.team.defaultOn = true;
    w.settings.team.defaultSince = 0;
    await w.team.setEnabled('old', false);
    assert.equal(w.team.enabled('old'), false);
    await w.team.setEnabled('other', true);
    const again = new Team(join(w.dir, 'team.json'), {
      settings: w.settings, save: async () => {}, sessions: () => [], session: () => null,
      launch: async () => 'x', note: () => {}, text: () => '', send: async () => {}, cap: { spend: () => true, refund: () => {} }, answer: async () => ({}), attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
    });
    await again.load();
    assert.equal(again.enabled('other'), true);
    assert.equal(again.enabled('old'), false);
  } finally { await w.cleanup(); }
});

test('the message cap keeps a saved value of the person, and is 30 only without one', () => {
  const saved = SettingsSchema.parse({ version: 1, coordinatorCap: 10 });
  assert.equal(limitsOf(saved).messages, 10, 'a person who saved 10 keeps 10');
  const fresh = SettingsSchema.parse({ version: 1 });
  assert.equal(limitsOf(fresh).messages, DEFAULT_MESSAGES);
  assert.equal(DEFAULT_MESSAGES, 30);
});

test('the brakes: 5 daughters, 10 open and depth 2 by default', async () => {
  const w = await world();
  try {
    assert.deepEqual(w.team.limits(), { childrenPerSession: 5, openChildren: 10, depth: 2, messages: 30 });
    const saved = await w.team.saveSettings({ childrenPerSession: 10, openChildren: 10, depth: 3 });
    assert.deepEqual(saved, { defaultOn: false, childrenPerSession: 10, openChildren: 10, depth: 3 });
  } finally { await w.cleanup(); }
});

test('a coordinator creates a daughter with the person\'s permissions and it answers to it', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    const r = await w.team.create({ parentId: 'old', prompt: 'haz esto', name: 'hija' });
    assert.equal(r.id, 'child-1');
    assert.equal(w.launched[0]!.parentId, 'old');
    assert.equal(w.launched[0]!.cwd, '/work');
    assert.equal(w.launched[0]!.permissionMode, 'default', 'never «Pregunta antes» imposed');
    assert.equal(w.launched[0]!.from, 'old');
  } finally { await w.cleanup(); }
});

test('the daughter takes the turn of its coordinator open now, for its first trace to link to', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.create({ parentId: 'old', prompt: 'haz esto' });
    assert.deepEqual(w.launched[0]!.spawnedIn, { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) });
    // A coordinator with no turn open (Trazas off, or nothing working) leaves no link.
    w.set([...w.all(), summary('other')]);
    await w.team.setEnabled('other', true);
    await w.team.create({ parentId: 'other', prompt: 'otra' });
    assert.equal(w.launched[1]!.spawnedIn, undefined);
  } finally { await w.cleanup(); }
});

test('a daughter works where the caller says and links before its first turn', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    let linked: string | null = null;
    const r = await w.team.create({
      parentId: 'old', prompt: 'hazlo', cwd: join(w.dir, 'other'),
      beforeFirstTurn: async (id) => { linked = id; },
    });
    assert.equal(w.launched[0]!.cwd, join(w.dir, 'other'));
    assert.equal(linked, r.id, 'the caller links before the first turn');
  } finally { await w.cleanup(); }
});

test('a cwd that is not a full folder path is refused, and an outside coordinator still gets outside', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await assert.rejects(
      () => w.team.create({ parentId: 'old', prompt: 'x', cwd: 'relative' }),
      (e: TeamError) => e.code === 'bad-site',
    );
    w.set([summary('old', { alsoOutside: true })]);
    await assert.rejects(
      () => w.team.create({ parentId: 'old', prompt: 'x', cwd: w.dir }),
      (e: TeamError) => e.code === 'outside',
    );
    assert.equal(w.launched.length, 0, 'nothing was launched');
  } finally { await w.cleanup(); }
});

test('a task worktree that is still there is reused instead of a new name', async () => {
  const w = await world();
  const tree = join(w.dir, '.battuta-worktrees', 'tarea-1');
  try {
    await w.team.setEnabled('old', true);
    const team = new Team(join(w.dir, 'team.json'), {
      settings: w.settings, save: async () => {}, sessions: () => w.all(), session: (id) => w.all().find((x) => x.id === id) ?? null,
      launch: async (o) => { w.launched.push(o); return 'child-1'; }, note: () => {}, text: () => '', send: async () => {},
      cap: { spend: () => true, refund: () => {} }, answer: async () => ({}), attributeRule: async () => {},
      interrupt: async () => {}, close: async () => {}, archive: async () => {},
      worktrees: async () => [{ path: tree, repo: w.dir, owner: 'ours' } as WorktreeView],
    });
    await team.load();
    await team.create({
      parentId: 'old', prompt: 'x', cwd: w.dir,
      site: { kind: 'worktree', name: 'tarea-1' }, reuseWorktree: true,
    });
    assert.equal(w.launched[0]!.cwd, tree);
    assert.equal(w.launched[0]!.existingWorktree, 'tarea-1');
    assert.equal(w.launched[0]!.worktree, undefined, 'no new worktree is made');
  } finally { await w.cleanup(); }
});

test('a worktree is reused only if Battuta made it, no session is inside, and the project subfolder is kept', async () => {
  const w = await world();
  const tree = join(w.dir, '.battuta-worktrees', 'tarea-1');
  const project = join(w.dir, 'packages', 'app');
  const teamWith = async (owner: 'ours' | 'foreign', sessions: SessionSummary[]) => {
    const team = new Team(join(w.dir, `team-${owner}.json`), {
      settings: w.settings, save: async () => {}, sessions: () => sessions, session: (id) => sessions.find((x) => x.id === id) ?? null,
      launch: async (o) => { w.launched.push(o); return `child-${w.launched.length}`; }, note: () => {}, text: () => '', send: async () => {},
      cap: { spend: () => true, refund: () => {} }, answer: async () => ({}), attributeRule: async () => {},
      interrupt: async () => {}, close: async () => {}, archive: async () => {},
      worktrees: async () => [{ path: tree, repo: w.dir, owner } as WorktreeView],
    });
    await team.load();
    await team.setEnabled('old', true);
    return team;
  };
  try {
    const free = await teamWith('ours', [summary('old')]);
    await free.create({ parentId: 'old', prompt: 'x', cwd: project, site: { kind: 'worktree', name: 'tarea-1' }, reuseWorktree: true });
    assert.equal(w.launched.at(-1)!.cwd, join(tree, 'packages', 'app'), 'the project subfolder inside the worktree');
    assert.equal(w.launched.at(-1)!.existingWorktree, 'tarea-1');

    const foreign = await teamWith('foreign', [summary('old')]);
    await foreign.create({ parentId: 'old', prompt: 'x', cwd: project, site: { kind: 'worktree', name: 'tarea-1' }, reuseWorktree: true });
    assert.equal(w.launched.at(-1)!.existingWorktree, undefined, 'a worktree not Battuta\'s is not reused');
    assert.equal(w.launched.at(-1)!.worktree, 'tarea-1');

    const busy = await teamWith('ours', [summary('old'), summary('busy', { cwd: tree, status: 'open' })]);
    await busy.create({ parentId: 'old', prompt: 'x', cwd: project, site: { kind: 'worktree', name: 'tarea-1' }, reuseWorktree: true });
    assert.equal(w.launched.at(-1)!.existingWorktree, undefined, 'a worktree with an open session is not reused');
    assert.equal(w.launched.at(-1)!.worktree, 'tarea-1');
  } finally { await w.cleanup(); }
});

test('a daughter does not create granddaughters by default; depth 3 allows them', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    const child = await w.team.create({ parentId: 'old', prompt: 'uno' });
    await w.team.setEnabled(child.id, true);
    await assert.rejects(() => w.team.create({ parentId: child.id, prompt: 'nieta' }), (e: TeamError) => e.code === 'depth');
    await w.team.saveSettings({ depth: 3 });
    const grand = await w.team.create({ parentId: child.id, prompt: 'nieta' });
    assert.equal(w.launched.at(-1)!.parentId, child.id);
    assert.ok(grand.id);
  } finally { await w.cleanup(); }
});

test('100 dormant daughters and 5 live ones leave room for a new daughter', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.saveSettings({ childrenPerSession: 5, openChildren: 6 });
    const dormant = Array.from({ length: 100 }, (_, i) => summary(`d${i}`, { parentId: 'old', origin: 'child', state: 'dormant' }));
    const live = Array.from({ length: 5 }, (_, i) => summary(`l${i}`, { parentId: 'other', origin: 'child', state: 'idle' }));
    w.set([summary('old'), ...dormant, ...live]);
    const r = await w.team.create({ parentId: 'old', prompt: 'nueva' });
    assert.ok(r.id);
    assert.equal(w.team.activeChildren('old').length, 1);
    assert.equal(w.team.activeCount(), 6);
  } finally { await w.cleanup(); }
});

test('six live daughters stop a new one, even from another coordinator', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.saveSettings({ childrenPerSession: 5, openChildren: 6 });
    const live = Array.from({ length: 6 }, (_, i) => summary(`l${i}`, { parentId: 'other', origin: 'child', state: 'running' }));
    w.set([summary('old'), ...live]);
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'nueva' }), (e: TeamError) => e.code === 'open-children');
  } finally { await w.cleanup(); }
});

test('a coordinator with 100 old closed daughters can create again', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.saveSettings({ childrenPerSession: 3, openChildren: 10 });
    const closed = Array.from({ length: 100 }, (_, i) => summary(`c${i}`, { parentId: 'old', origin: 'child', status: 'closed', state: 'closed' }));
    w.set([summary('old'), ...closed]);
    const r = await w.team.create({ parentId: 'old', prompt: 'nueva' });
    assert.ok(r.id);
  } finally { await w.cleanup(); }
});

test('the three-daughter brake counts active ones: dormant ones do not fake a full team', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.saveSettings({ childrenPerSession: 3, openChildren: 10 });
    const dormant = Array.from({ length: 100 }, (_, i) => summary(`d${i}`, { parentId: 'old', origin: 'child', state: 'dormant' }));
    w.set([summary('old'), ...dormant]);
    for (let i = 0; i < 3; i++) await w.team.create({ parentId: 'old', prompt: `h${i}` });
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'cuarta' }), (e: TeamError) => e.code === 'children');
  } finally { await w.cleanup(); }
});

test('a dormant daughter that wakes counts again, and blocks a new one, not its own wake', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.saveSettings({ childrenPerSession: 5, openChildren: 6 });
    const live = Array.from({ length: 5 }, (_, i) => summary(`l${i}`, { parentId: 'other', origin: 'child', state: 'idle' }));
    const asleep = summary('d0', { parentId: 'old', origin: 'child', state: 'dormant' });
    w.set([summary('old'), ...live, asleep]);
    const made = await w.team.create({ parentId: 'old', prompt: 'nueva' });
    assert.equal(w.team.activeCount(), 6);
    // It wakes: it counts, and it is not refused. The next creation is what waits.
    w.set([summary('old'), ...live, summary('d0', { parentId: 'old', origin: 'child', state: 'idle' }), summary(made.id, { parentId: 'old', origin: 'child', state: 'idle' })]);
    assert.equal(w.team.activeCount(), 7);
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'otra' }), (e: TeamError) => e.code === 'open-children');
  } finally { await w.cleanup(); }
});

test('the brakes stop at 3 daughters and at 6 open ones', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.saveSettings({ childrenPerSession: 3, openChildren: 6 });
    for (let i = 0; i < 3; i++) await w.team.create({ parentId: 'old', prompt: `h${i}` });
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'cuarta' }), (e: TeamError) => e.code === 'children');
    await w.team.saveSettings({ childrenPerSession: 10, openChildren: 6 });
    for (let i = 3; i < 6; i++) await w.team.create({ parentId: 'old', prompt: `h${i}` });
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'séptima' }), (e: TeamError) => e.code === 'open-children');
  } finally { await w.cleanup(); }
});

test('bypass: only with it allowed and only when the coordinator is in bypass', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'x', permissionMode: 'bypassPermissions' }), (e: TeamError) => e.code === 'bypass-off');
    w.settings.defaults.allowBypass = true;
    await assert.rejects(() => w.team.create({ parentId: 'old', prompt: 'x', permissionMode: 'bypassPermissions' }), (e: TeamError) => e.code === 'bypass-limit');
    w.set([summary('boss', { permissionMode: 'bypassPermissions' })]);
    await w.team.setEnabled('boss', true);
    await w.team.create({ parentId: 'boss', prompt: 'x', permissionMode: 'bypassPermissions' });
    assert.equal(w.launched.at(-1)!.permissionMode, 'bypassPermissions');
  } finally { await w.cleanup(); }
});

test('an existing worktree is used; one that is gone falls back to automatic and says it', async () => {
  const tree = { path: '/work/trees/one' } as WorktreeView;
  const w = await world({ trees: [tree] });
  try {
    await w.team.setEnabled('old', true);
    await w.team.create({ parentId: 'old', prompt: 'x', site: { kind: 'existing', path: '/work/trees/one' } });
    assert.equal(w.launched[0]!.cwd, '/work/trees/one');
    assert.equal(w.launched[0]!.existingWorktree, 'one');
    const r = await w.team.create({ parentId: 'old', prompt: 'y', site: { kind: 'existing', path: '/work/trees/gone' } });
    assert.equal(w.launched[1]!.cwd, '/work');
    assert.equal(w.launched[1]!.existingWorktree, undefined);
    assert.equal(r.notice, 'the worktree is gone');
    assert.deepEqual(w.notes.at(-1), [r.id, 'the worktree is gone']);
  } finally { await w.cleanup(); }
});

test('a new worktree and main are passed as asked', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.create({ parentId: 'old', prompt: 'x', site: { kind: 'worktree', name: 'nueva' } });
    assert.equal(w.launched[0]!.worktree, 'nueva');
    await w.team.create({ parentId: 'old', prompt: 'y', site: { kind: 'main' } });
    assert.equal(w.launched[1]!.cwd, '/work');
  } finally { await w.cleanup(); }
});

test('«Parar equipo» turns the switch off and interrupts its open daughters, without closing them', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.create({ parentId: 'old', prompt: 'uno' });
    const stopped = await w.team.stop('old');
    assert.equal(stopped, 1);
    assert.equal(w.team.enabled('old'), false);
    assert.ok(w.all().find((x) => x.id === 'child-1')?.status === 'open', 'a daughter is not closed');
  } finally { await w.cleanup(); }
});

test('a ask of a daughter reaches its coordinator while the team is on and the cap has room', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    w.set([summary('old'), summary('hija', { parentId: 'old', origin: 'child' })]);
    await w.team.notifyAsk('hija', { id: 'a1', ask: 'permission', toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: 1 } as never);
    assert.equal(w.sent.length, 1);
    assert.equal(w.sent[0]![0], 'old');
    assert.match(w.sent[0]![1], /hija/);
    assert.match(w.sent[0]![1], /a1/);
    // The third spend is false (the fake cap has two): nothing is sent then.
    await w.team.notifyAsk('hija', { id: 'a2', ask: 'question', toolName: 'AskUserQuestion', input: {}, rule: null, acceptEdits: false, createdAt: 2 } as never);
    await w.team.notifyAsk('hija', { id: 'a3', ask: 'plan', toolName: 'ExitPlanMode', input: {}, rule: null, acceptEdits: false, createdAt: 3 } as never);
    assert.equal(w.sent.length, 2, 'at the cap the request stays for the person');
    w.set([summary('old', { status: 'closed' }), summary('hija', { parentId: 'old', origin: 'child' })]);
    await w.team.notifyAsk('hija', { id: 'a4', ask: 'permission', toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: 4 } as never);
    assert.equal(w.sent.length, 2, 'a closed coordinator is not woken');
  } finally { await w.cleanup(); }
});

test('a ask of a session whose team is off does not reach the coordinator', async () => {
  const w = await world();
  try {
    w.set([summary('old'), summary('hija', { parentId: 'old', origin: 'child' })]);
    await w.team.notifyAsk('hija', { id: 'a1', ask: 'permission', toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: 1 } as never);
    assert.equal(w.sent.length, 0);
  } finally { await w.cleanup(); }
});

const ask = (id: string, kind: 'permission' | 'question' | 'plan' = 'permission') => ({
  id, ask: kind, toolName: kind === 'plan' ? 'ExitPlanMode' : kind === 'question' ? 'AskUserQuestion' : 'Bash', input: {}, rule: kind === 'permission' ? 'Bash(ls)' : null,
  acceptEdits: false, createdAt: 1, toolCall: { kind: 'execute', title: 'ls' },
});

async function answersWorld() {
  const { dir, cleanup } = await tempDir();
  const settings = defaultSettings();
  let all: SessionSummary[] = [summary('boss'), summary('hija', { parentId: 'boss', origin: 'child', asks: [ask('a1'), ask('a2', 'question'), ask('a3', 'plan')] as never })];
  const answered: { id: string; pid: string; a: unknown }[] = [];
  const attributed: { ruleId: string; by: { id: string; name: string } }[] = [];
  const notes: [string, string][] = [];
  const team = new Team(join(dir, 'team.json'), {
    settings, save: async () => {}, sessions: () => all, session: (id) => all.find((x) => x.id === id) ?? null,
    launch: async () => 'x', note: (id, text) => { notes.push([id, text]); }, text: (key) => key, send: async () => {},
    cap: { spend: () => true, refund: () => {} },
    answer: async (id, pid, a) => { answered.push({ id, pid, a }); return { ruleId: 'rule-1' }; },
    attributeRule: async (ruleId, by) => { attributed.push({ ruleId, by }); }, interrupt: async () => {}, close: async () => {}, archive: async () => {},
  });
  await team.load();
  await team.setEnabled('boss', true);
  return { dir, team, all, answered, attributed, notes, cleanup: async () => { await team.flush(); await cleanup(); }, set: (x: SessionSummary[]) => { all = x; } };
}

test('answer_ask lists what waits and answers a permission, recording it', async () => {
  const w = await answersWorld();
  try {
    assert.equal(w.team.asks('boss', 'hija').asks.length, 3);
    const r = await w.team.answer('boss', 'hija', 'a1', { kind: 'permission', decision: 'always' });
    assert.equal(r.option, 'always');
    assert.equal(r.what, 'ls');
    assert.equal(r.by.name, 'boss');
    assert.deepEqual(w.answered[0], { id: 'hija', pid: 'a1', a: { kind: 'permission', decision: 'always' } });
    assert.deepEqual(w.attributed[0], { ruleId: 'rule-1', by: { id: 'boss', name: 'boss' } });
    assert.equal(w.team.answers('hija').length, 1);
    assert.ok(w.notes.some(([id]) => id === 'hija'));
    assert.ok(w.notes.some(([id]) => id === 'boss'));
  } finally { await w.cleanup(); }
});

test('answer_ask refuses a session it did not create, its own, and one with no such request', async () => {
  const w = await answersWorld();
  try {
    w.set([...w.all, summary('otra')]);
    await assert.rejects(() => w.team.answer('boss', 'otra', 'a1', { kind: 'permission', decision: 'allow' }), (e: TeamError) => e.code === 'not-child');
    await assert.rejects(() => w.team.answer('boss', 'boss', 'a1', { kind: 'permission', decision: 'allow' }), (e: TeamError) => e.code === 'not-child');
    await assert.rejects(() => w.team.answer('boss', 'hija', 'nope', { kind: 'permission', decision: 'allow' }), (e: TeamError) => e.code === 'no-ask');
    await assert.rejects(() => w.team.answer('boss', 'hija', 'a1', { kind: 'plan', decision: 'build' }), (e: TeamError) => e.code === 'bad-answer');
  } finally { await w.cleanup(); }
});

test('answer_ask refuses everything when the team is off', async () => {
  const w = await answersWorld();
  try {
    await w.team.setEnabled('boss', false);
    assert.throws(() => w.team.asks('boss', 'hija'), (e: TeamError) => e.code === 'team-off');
    await assert.rejects(() => w.team.answer('boss', 'hija', 'a1', { kind: 'permission', decision: 'allow' }), (e: TeamError) => e.code === 'team-off');
  } finally { await w.cleanup(); }
});

test('after a restart the coordinator retakes its team and is told of a waiting request', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    const child = await w.team.create({ parentId: 'old', prompt: 'uno' });
    const sent: string[] = [];
    const again = new Team(join(w.dir, 'team.json'), {
      settings: w.settings, save: async () => {}, sessions: () => w.all(), session: (id) => w.all().find((x) => x.id === id) ?? null,
      launch: async () => 'x', note: () => {}, text: () => '', send: async (_to, text) => { sent.push(text); }, cap: { spend: () => true, refund: () => {} },
      answer: async () => ({}), attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
    });
    await again.load();
    assert.equal(again.enabled('old'), true, 'the switch comes back');
    assert.equal(w.all().find((x) => x.id === child.id)?.parentId, 'old', 'the daughter still answers to it');
    await again.notifyAsk(child.id, { id: 'a1', ask: 'permission', toolName: 'Bash', input: {}, rule: null, acceptEdits: false, createdAt: 1 } as never);
    assert.equal(sent.length, 1);
  } finally { await w.cleanup(); }
});

test('«Parar equipo» stays stopped after a restart', async () => {
  const w = await world();
  try {
    await w.team.setEnabled('old', true);
    await w.team.stop('old');
    const again = new Team(join(w.dir, 'team.json'), {
      settings: w.settings, save: async () => {}, sessions: () => w.all(), session: (id) => w.all().find((x) => x.id === id) ?? null,
      launch: async () => 'x', note: () => {}, text: () => '', send: async () => {}, cap: { spend: () => true, refund: () => {} },
      answer: async () => ({}), attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
    });
    await again.load();
    assert.equal(again.enabled('old'), false);
    assert.ok(again.view().sessions.old?.stoppedAt);
  } finally { await w.cleanup(); }
});

test('active is a live process, a turn, a pending request or a queued message', () => {
  assert.equal(isActiveChild(summary('idle', { state: 'idle' })), true);
  assert.equal(isActiveChild(summary('running', { state: 'running' })), true);
  assert.equal(isActiveChild(summary('asking', { state: 'requires_action' })), true);
  assert.equal(isActiveChild(summary('asleep', { state: 'dormant' })), false);
  assert.equal(isActiveChild(summary('asleep-ask', { state: 'dormant', asks: [{}] as never })), true);
  assert.equal(isActiveChild(summary('asleep-queue', { state: 'dormant', queue: [{}] as never })), true);
  assert.equal(isActiveChild(summary('closed', { status: 'closed', state: 'closed' })), false);
});

test('a page\'s program a session approved itself, since it could run it, is said in its own Activity', async () => {
  const w = await world();
  try {
    w.set([summary('old', { name: 'Panel de la web', permissionMode: 'bypassPermissions' })]);
    w.team.recordOwnApproval('old', 'sh scripts/estrella.sh · «Visitas», «Clics»');
    const [e] = w.team.activity('old');
    assert.ok(e && e.kind === 'team' && e.action === 'permission');
    assert.deepEqual([e.option, e.by, e.bypass, e.what], ['own', { id: 'old', name: 'Panel de la web' }, true, 'sh scripts/estrella.sh · «Visitas», «Clics»']);
    await w.team.flush();
  } finally { await w.cleanup(); }
});
