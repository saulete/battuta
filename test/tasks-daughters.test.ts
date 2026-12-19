import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join, resolve } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { TaskService, TaskStore } from '../src/core/tasks/service.ts';
import { Team } from '../src/core/team/index.ts';
import type { TeamLaunch } from '../src/core/team/index.ts';
import { defaultSettings } from '../src/core/prefs.ts';
import { taskInReview } from '../src/shared/tasks.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { TaskSessionInfo } from '../src/core/tasks/runner.ts';
import { taskTeamFor } from '../src/server/task-wiring.ts';
import {
  completeTaskTool, createTaskTool, discardTaskTool, reopenTaskTool, startTaskTool, takeTaskTool,
  type FreeTaskDeps,
} from '../src/core/tasks/tool-free.ts';
import { ANA, FakeRunner } from './tasks-helpers.ts';
import { tempDir } from './helpers.ts';

const summary = (id: string, extra: Partial<SessionSummary> = {}): SessionSummary => ({
  id, name: id, status: 'open', origin: 'battuta', state: 'idle', parentId: null,
  projectPath: '/proj', createdAt: 100, permissionMode: 'default', assistant: 'claude-code', queue: [],
  ...extra,
}) as unknown as SessionSummary;

const info = (id: string, cwd: string, projectPath = '/proj', parentId: string | null = null): TaskSessionInfo => ({
  id, state: 'starting', status: 'open', lastTurnOk: null, cwd, projectPath, parentId,
  assistant: 'claude-code', asks: 0, startError: null,
});

async function world(o: {
  enabled?: boolean; repos?: string[]; childrenPerSession?: number; openChildren?: number; depth?: number;
  failLink?: boolean; alsoOutside?: boolean; projectAllowed?: (ref: string) => Promise<string | null>;
  worktreesReady?: boolean; defaultPermissionMode?: 'default' | 'plan' | 'bypassPermissions'; allowBypass?: boolean;
  /** The coordinator's own permission mode. */
  coordMode?: 'default' | 'acceptEdits' | 'plan' | 'bypassPermissions' | 'yolo';
} = {}) {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const store = new TaskStore({ store: guardDataStore(raw, ANA), person: ANA });
  const runner = new FakeRunner();
  for (const path of o.repos ?? []) runner.repos.add(path);
  runner.worktreesReady = o.worktreesReady ?? true;
  const settings = defaultSettings();
  if (o.childrenPerSession !== undefined) settings.team.childrenPerSession = o.childrenPerSession;
  if (o.openChildren !== undefined) settings.team.openChildren = o.openChildren;
  if (o.depth !== undefined) settings.team.depth = o.depth;
  if (o.defaultPermissionMode) settings.defaults.permissionMode = o.defaultPermissionMode;
  if (o.allowBypass !== undefined) settings.defaults.allowBypass = o.allowBypass;
  let all: SessionSummary[] = [summary('coord', { projectPath: '/proj', alsoOutside: o.alsoOutside ?? false, permissionMode: o.coordMode ?? 'default' })];
  const launched: TeamLaunch[] = [];
  const sent: [string, string, string][] = [];
  let n = 0;
  const makeTeam = async (): Promise<Team> => {
    const team = new Team(join(dir, 'team.json'), {
      settings, save: async () => {},
      sessions: () => all, session: (id) => all.find((x) => x.id === id) ?? null,
      launch: async (launch) => {
        launched.push(launch);
        const id = `child-${++n}`;
        all = [...all, summary(id, { parentId: launch.parentId, origin: 'child', cwd: launch.cwd, projectPath: '/proj' })];
        runner.sessions.set(id, info(id, launch.cwd, '/proj', launch.parentId));
        try {
          await launch.beforeFirstTurn?.(id);
        } catch (e) {
          all = all.map((x) => x.id === id ? { ...x, status: 'closed' } : x);
          throw e;
        }
        return id;
      },
      note: () => {}, text: () => '',
      send: async (to, text, from) => { sent.push([to, text, from]); },
      cap: { spend: () => true, refund: () => {} }, answer: async () => ({}),
      attributeRule: async () => {}, interrupt: async () => {}, close: async () => {}, archive: async () => {},
    });
    await team.load();
    if (o.enabled) await team.setEnabled('coord', true);
    return team;
  };
  const team = await makeTeam();
  runner.sessions.set('coord', info('coord', '/proj'));
  runner.sessions.set('other', info('other', '/proj'));
  // A link that fails after the team made the daughter: the next write with a sessionId throws.
  let failLink = o.failLink ?? false;
  const update = store.update.bind(store);
  store.update = async (id, fields, opts) => {
    if (failLink && typeof fields.sessionId === 'string') {
      failLink = false;
      throw new Error('link-failed');
    }
    return update(id, fields, opts);
  };
  const projectAllowed = o.projectAllowed ?? (async (ref: string) => ref);
  const service = (t: Team) => new TaskService({
    store, runner, person: ANA, team: taskTeamFor(() => t), projectAllowed,
    limits: { openChildren: () => settings.team.openChildren, activeChildren: () => t.activeCount() },
  });
  const svc = service(team);
  return {
    dir, raw, store, runner, team, svc, launched, sent, all: () => all,
    setAll: (next: SessionSummary[]) => { all = next; },
    restart: async () => { const again = await makeTeam(); return { svc: service(again), team: again }; },
    close: async () => { await raw.close(); await cleanup(); },
  };
}

const deps = (svc: TaskService, project = '/proj'): FreeTaskDeps => ({
  tasks: () => svc, sessionId: 'coord', person: ANA.id, who: () => ({ projectPath: project, assistant: 'claude-code' }),
  resolveProject: async (ref) => (ref === project ? project : null),
});

const textOf = (out: string | { text: string; isError: true }): string => {
  assert.equal(typeof out, 'string', typeof out === 'string' ? '' : out.text);
  return out as string;
};

const idOf = (out: string): string => {
  const m = /\(([^()]+)\)/.exec(out);
  assert.ok(m, `the answer names the task: ${out}`);
  return m![1]!;
};

test('the four flows: the person, the person and a session, a session, and a session with a daughter', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const d = deps(w.svc);
    // 1. The person creates it and does it.
    const one = await w.svc.add('A mano', { project: '/proj' });
    await w.svc.complete(one.id);
    assert.equal((await w.svc.detail(one.id)).task.stage, 'done');

    // 2. The person creates it; a session starts it, delivers and completes it, with no card.
    const two = await w.svc.add('Para una sesión', { project: '/proj' });
    const started = await w.svc.start(two.id, { project: '/proj' }, { kind: 'session', id: 'coord', for: ANA.id });
    const sessionId = started.sessionId!;
    const deliveredTwo = await w.svc.deliver(two.id, { summary: 'Hecho' }, { kind: 'session', id: sessionId, for: ANA.id });
    assert.equal(deliveredTwo.stage, 'running');
    assert.equal(taskInReview(deliveredTwo), false, 'no card for a session-started delivery');
    textOf(await completeTaskTool({ ...d, sessionId }).run({ taskId: two.id }));
    assert.equal((await w.svc.detail(two.id)).task.stage, 'done');

    // 3. The session creates it, takes it, delivers and completes it, with no card.
    const three = idOf(textOf(await createTaskTool(d).run({ text: 'La hago yo' })));
    textOf(await takeTaskTool(d).run({ taskId: three }));
    const deliveredThree = await w.svc.deliver(three, { summary: 'Hecha' }, { kind: 'session', id: 'coord', for: ANA.id });
    assert.equal(deliveredThree.stage, 'running');
    assert.equal(taskInReview(deliveredThree), false);
    textOf(await completeTaskTool(d).run({ taskId: three }));
    assert.equal((await w.svc.detail(three)).task.stage, 'done');

    // 4. The session creates it, starts a daughter and hands it over; the daughter delivers, with
    // no card, and the coordinator completes it and closes the daughter.
    const four = idOf(textOf(await createTaskTool(d).run({ text: 'Para la hija' })));
    textOf(await startTaskTool(d).run({ taskId: four, parentSession: true }));
    const child = (await w.svc.detail(four)).task.sessionId!;
    assert.ok(child.startsWith('child-'), 'a daughter of the coordinator made it');
    const deliveredFour = await w.svc.deliver(four, { summary: 'Lo hizo la hija' }, { kind: 'session', id: child, for: ANA.id });
    assert.equal(deliveredFour.stage, 'running');
    assert.equal(taskInReview(deliveredFour), false, 'the daughter’s delivery asks for no card');
    textOf(await completeTaskTool(d).run({ taskId: four }));
    const done = await w.svc.detail(four);
    assert.equal(done.task.stage, 'done');
    assert.equal(done.task.delivery?.summary, 'Lo hizo la hija');
    assert.ok(w.runner.closed.includes(child), 'the coordinator closes the daughter it handed the task to');
  } finally { await w.close(); }
});

test('a task started as a daughter points to it, and its requests reach the coordinator', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const task = await w.svc.add('Prepara el informe', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    assert.equal(w.launched.length, 1);
    assert.equal(w.launched[0]!.parentId, 'coord');
    assert.equal(w.launched[0]!.cwd, resolve('/proj'));
    assert.equal(w.launched[0]!.worktree, 'prepara-el-informe-' + task.id.replace(/[^a-z0-9]/gi, '').slice(-8).toLowerCase());
    const child = started.sessionId!;
    const detail = await w.svc.detail(task.id);
    assert.equal(detail.task.sessionId, child);
    assert.equal(detail.task.stage, 'running');
    assert.equal(w.all().find((x) => x.id === child)?.parentId, 'coord', 'the session answers to the coordinator');
    assert.equal(w.team.activeChildren('coord').length, 1);

    await w.team.notifyAsk(child, { id: 'ask-1', ask: 'question', toolName: 'AskUserQuestion', toolCall: { title: '¿Cuál?', detail: { description: 'una pregunta' } } } as never);
    assert.equal(w.sent.at(-1)?.[0], 'coord', 'its request reaches the coordinator');
  } finally { await w.close(); }
});

test('with the team off the session starts on its own, and the answer says it in one line', async () => {
  const w = await world({ repos: ['/proj'] });
  try {
    const task = await w.svc.add('Sin equipo', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    assert.equal(w.launched.length, 0, 'no daughter was made');
    assert.equal(w.runner.starts.length, 1, 'the normal session still started');
    assert.equal(started.startNotice, 'team-off');
    assert.equal((await w.svc.detail(task.id)).task.sessionId, started.sessionId);

    const other = await w.svc.add('Otra', { project: '/proj' });
    const out = textOf(await startTaskTool(deps(w.svc)).run({ taskId: other.id, parentSession: true }));
    assert.match(out, /team of this session is off/);
    assert.match(out, /not as a daughter/);
  } finally { await w.close(); }
});

test('a brake of the team fails the start, never a normal session instead', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], childrenPerSession: 1 });
  try {
    const actor = { kind: 'session' as const, id: 'coord', for: ANA.id };
    await w.svc.start((await w.svc.add('Una hija', { project: '/proj' })).id, { project: '/proj', parentSession: true }, actor);
    const denied = await w.svc.add('Otra hija', { project: '/proj' });
    await assert.rejects(
      w.svc.start(denied.id, { project: '/proj', parentSession: true }, actor),
      (e: unknown) => e instanceof Error && (e as { code?: string; detail?: string }).code === 'start-failed' && (e as { detail?: string }).detail === 'children',
    );
    const after = await w.svc.detail(denied.id);
    assert.equal(after.task.stage, 'backlog');
    assert.equal(after.task.startError, 'children');
    assert.equal(after.task.sessionId, null);
    assert.ok(after.events.some((e) => e.action === 'start-failed' && e.note === 'children'));
    assert.equal(w.runner.starts.length, 0, 'no normal session was opened as a fallback');
    const answer = await startTaskTool(deps(w.svc)).run({ taskId: denied.id, parentSession: true });
    assert.ok(typeof answer !== 'string' && answer.isError === true);
    assert.match((answer as { text: string }).text, /brakes do not allow another daughter/);
  } finally { await w.close(); }
});

test('the same key answers the same daughter, never a second one', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const task = await w.svc.add('Con clave', { project: '/proj' });
    const actor = { kind: 'session' as const, id: 'coord', for: ANA.id };
    const a = await w.svc.start(task.id, { project: '/proj', parentSession: true, key: 'k1' }, actor);
    const b = await w.svc.start(task.id, { project: '/proj', parentSession: true, key: 'k1' }, actor);
    assert.equal(a.sessionId, b.sessionId);
    assert.equal(w.launched.length, 1);
  } finally { await w.close(); }
});

test('a link that fails after the team made the daughter abandons her, out of the open brake', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], failLink: true });
  try {
    const task = await w.svc.add('Enlace roto', { project: '/proj' });
    await assert.rejects(
      w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'start-failed',
    );
    const child = w.launched[0] ? `child-1` : '';
    assert.ok(child);
    assert.ok(w.runner.abandoned.includes(child), 'the daughter was abandoned, not left running');
    assert.equal(w.runner.sessions.has(child), false);
    assert.equal(w.team.activeChildren('coord').length, 0);
    const after = await w.svc.detail(task.id);
    assert.equal(after.task.stage, 'backlog');
    assert.equal(after.task.sessionId, null);
  } finally { await w.close(); }
});

test('the person reopens a task the daughter completed: delivery kept, the daughter closed', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const task = await w.svc.add('Para reabrir', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    const child = started.sessionId!;
    await w.svc.deliver(task.id, { summary: 'Entregado' }, { kind: 'session', id: child, for: ANA.id });
    await w.svc.complete(task.id, { kind: 'session', id: child, for: ANA.id });
    const reopened = await w.svc.reopen(task.id);
    assert.equal(reopened.stage, 'backlog');
    assert.equal(reopened.sessionId, null);
    assert.equal(reopened.delivery?.summary, 'Entregado');
    assert.ok(w.runner.closed.includes(child), 'the person\'s reopen closes the daughter');
    assert.ok((await w.svc.detail(task.id)).events.some((e) => e.action === 'reopened'));
  } finally { await w.close(); }
});

test('takeover: stopping or closing the coordinator leaves the task and its history alone', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const task = await w.svc.add('Sigue sin coordinadora', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    const child = started.sessionId!;
    await w.team.stop('coord');
    w.setAll(w.all().map((x) => x.id === 'coord' ? { ...x, status: 'closed', state: 'closed' } : x));
    const after = await w.svc.detail(task.id);
    assert.equal(after.task.stage, 'running');
    assert.equal(after.task.sessionId, child);
    assert.equal(after.task.session?.status, 'open');
    assert.ok(after.events.some((e) => e.action === 'started'));
  } finally { await w.close(); }
});

test('after a restart the task still points to its daughter, and the team still knows the link', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const task = await w.svc.add('Sobrevive al reinicio', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    const child = started.sessionId!;
    const again = await w.restart();
    const after = await again.svc.detail(task.id);
    assert.equal(after.task.sessionId, child);
    assert.equal(after.task.session?.id, child, 'the task still reads the session it points to');
    assert.equal(again.team.enabled('coord'), true, 'the team switch survives');
    assert.equal(w.all().find((x) => x.id === child)?.parentId, 'coord', 'the daughter still answers to the coordinator');
  } finally { await w.close(); }
});

test('the assistant of the daughter is the one the task names, both ways', async () => {
  for (const assistant of ['claude-code', 'opencode'] as const) {
    const w = await world({ enabled: true, repos: ['/proj'] });
    try {
      const task = await w.svc.add('Con asistente', { project: '/proj', assistant });
      await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
      assert.equal(w.launched[0]!.assistant, assistant);
    } finally { await w.close(); }
  }
});

test('a project outside the person\'s is refused before the team\'s door: no daughter works there', async () => {
  const w = await world({ enabled: true, repos: ['/outside'], projectAllowed: async (ref) => ref === '/proj' ? '/proj' : null });
  try {
    const task = await w.store.add('Fuera', { project: '/outside' }, { kind: 'person', id: ANA.id });
    await assert.rejects(
      w.svc.start(task.id, { project: '/outside', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id }),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'forbidden',
    );
    assert.equal(w.launched.length, 0);
  } finally { await w.close(); }
});

test('the coordinator that delegated a person\'s task can change, complete, reopen and discard it, and closes the daughter', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  const coord = { kind: 'session' as const, id: 'coord', for: ANA.id };
  const other = { kind: 'session' as const, id: 'other', for: ANA.id };
  try {
    const task = await w.svc.add('Delegada por la persona', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, coord);
    const child = started.sessionId!;
    assert.equal((await w.svc.detail(task.id)).task.originSessionId, null, 'the origin stays who created it');

    const delivered = await w.svc.deliver(task.id, { summary: 'Lo hizo la hija' }, { kind: 'session', id: child, for: ANA.id });
    assert.equal(delivered.stage, 'running', 'the daughter’s delivery asks for no review');
    assert.equal(taskInReview(delivered), false);

    await w.svc.change(task.id, { brief: 'Cambiada por la coordinadora' }, coord);
    assert.equal((await w.svc.detail(task.id)).task.brief, 'Cambiada por la coordinadora');

    await w.svc.complete(task.id, coord);
    assert.equal((await w.svc.detail(task.id)).task.stage, 'done');
    assert.ok(w.runner.closed.includes(child), 'the coordinator closes the daughter it handed the task to');

    await w.svc.reopen(task.id, coord);
    assert.equal((await w.svc.detail(task.id)).task.stage, 'backlog');
    const again = await w.svc.start(task.id, { project: '/proj', parentSession: true }, coord);
    const second = again.sessionId!;
    await w.svc.discard(task.id, coord);
    assert.equal((await w.svc.detail(task.id)).task.stage, 'discarded');
    assert.ok(w.runner.closed.includes(second), 'discard also closes the daughter');

    const foreign = await w.svc.add('De otra sesión', { project: '/proj' });
    await w.svc.start(foreign.id, { project: '/proj', parentSession: true }, coord);
    await assert.rejects(w.svc.complete(foreign.id, other), (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'forbidden');
  } finally { await w.close(); }
});

test('start_task only says «as a daughter» when it opened one', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  const d = deps(w.svc);
  try {
    const task = await w.svc.add('Ya tomada', { project: '/proj' });
    await w.svc.take(task.id, { project: '/proj' }, { kind: 'session', id: 'coord', for: ANA.id });
    const out = textOf(await startTaskTool(d).run({ taskId: task.id, parentSession: true }));
    assert.match(out, /already linked/);
    assert.doesNotMatch(out, /as a daughter/);
    const linked = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    assert.equal(linked.createdSession, false);
    assert.equal(linked.daughter, false);

    const fresh = await w.svc.add('Nueva', { project: '/proj' });
    const born = textOf(await startTaskTool(d).run({ taskId: fresh.id, parentSession: true }));
    assert.match(born, /as a daughter of this session/);
  } finally { await w.close(); }
});

test('a slice that is a daughter counts once in openChildren, and its own cap stays', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], openChildren: 2 });
  const coord = { kind: 'session' as const, id: 'coord', for: ANA.id };
  try {
    const feature = await w.svc.add('Feature con dos hijas', { project: '/proj' });
    const one = (await w.svc.addSlice(feature.id, 'Una')).slice;
    const two = (await w.svc.addSlice(feature.id, 'Dos')).slice;
    const a = await w.svc.start(one.id, { project: '/proj', parentSession: true }, coord);
    const b = await w.svc.start(two.id, { project: '/proj', parentSession: true }, coord);
    assert.equal(w.team.activeCount(), 2, 'the team sees two open daughters');
    assert.ok(a.sessionId && b.sessionId, 'the second is not refused by counting the first twice');
  } finally { await w.close(); }
});

test('a daughter takes her coordinator\'s permissions, never the person\'s default', async () => {
  for (const [coordMode, personDefault] of [['default', 'bypassPermissions'], ['plan', 'default'], ['bypassPermissions', 'default']] as const) {
    const w = await world({ enabled: true, repos: ['/proj'], coordMode, defaultPermissionMode: personDefault, allowBypass: true });
    try {
      const task = await w.svc.add('Con los permisos de la madre', { project: '/proj' });
      await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
      assert.equal(w.launched[0]!.permissionMode, coordMode, `a coordinator in ${coordMode}`);
    } finally { await w.close(); }
  }
});

test('start_task in bypass without a mode opens the daughter in bypass', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], coordMode: 'bypassPermissions', allowBypass: true });
  try {
    const task = await w.svc.add('Hija en bypass', { project: '/proj' });
    textOf(await startTaskTool(deps(w.svc)).run({ taskId: task.id, parentSession: true }));
    assert.equal(w.launched[0]!.permissionMode, 'bypassPermissions');
  } finally { await w.close(); }
});

test('a lower mode asked for the daughter is kept', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], coordMode: 'bypassPermissions', allowBypass: true });
  try {
    const task = await w.svc.add('Hija con ediciones', { project: '/proj' });
    textOf(await startTaskTool(deps(w.svc)).run({ taskId: task.id, parentSession: true, permissionMode: 'acceptEdits' }));
    assert.equal(w.launched[0]!.permissionMode, 'acceptEdits');
  } finally { await w.close(); }
});

test('a coordinator not in bypass cannot open a daughter in bypass: the task stays in Backlog with bypass-limit', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], coordMode: 'default', allowBypass: true });
  try {
    const task = await w.svc.add('Hija que pide más', { project: '/proj' });
    const answer = await startTaskTool(deps(w.svc)).run({ taskId: task.id, parentSession: true, permissionMode: 'bypassPermissions' });
    assert.ok(typeof answer !== 'string' && answer.isError === true);
    assert.match((answer as { text: string }).text, /not in «Bypass permissions»/);
    assert.equal(w.launched.length, 0, 'no daughter was made');
    assert.equal(w.runner.starts.length, 0, 'no normal session was opened as a fallback');
    const after = await w.svc.detail(task.id);
    assert.equal(after.task.stage, 'backlog');
    assert.equal(after.task.startError, 'bypass-limit');
    assert.ok(after.events.some((e) => e.action === 'start-failed' && e.note === 'bypass-limit'));
  } finally { await w.close(); }
});

test('a coordinator whose record has an unknown mode (old data) hands down Manual', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], coordMode: 'yolo', defaultPermissionMode: 'bypassPermissions', allowBypass: true });
  try {
    const task = await w.svc.add('Hija de datos viejos', { project: '/proj' });
    await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    assert.equal(w.launched[0]!.permissionMode, 'default');
  } finally { await w.close(); }
});

test('a coordinator still in bypass after Ajustes stopped allowing it: bypass-off, the task in Backlog', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], coordMode: 'bypassPermissions', allowBypass: false });
  try {
    const task = await w.svc.add('Hija sin bypass', { project: '/proj' });
    await assert.rejects(
      w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id }),
      (e: unknown) => (e as { code?: string; detail?: string }).code === 'start-failed' && (e as { detail?: string }).detail === 'bypass-off',
    );
    assert.equal(w.launched.length, 0);
    assert.equal(w.runner.starts.length, 0, 'no normal session as a fallback');
    const after = await w.svc.detail(task.id);
    assert.equal(after.task.stage, 'backlog');
    assert.equal(after.task.startError, 'bypass-off');
  } finally { await w.close(); }
});

test('without parentSession, or with the team off, the mode is the usual one and an asked mode is ignored', async () => {
  for (const enabled of [true, false]) {
    const w = await world({ enabled, repos: ['/proj'], coordMode: 'bypassPermissions', allowBypass: true });
    try {
      const alone = await w.svc.add('Sola', { project: '/proj' });
      await w.svc.start(alone.id, { project: '/proj', permissionMode: 'bypassPermissions' }, { kind: 'session', id: 'coord', for: ANA.id });
      const offTeam = await w.svc.add('Sin equipo', { project: '/proj' });
      await w.svc.start(offTeam.id, { project: '/proj', parentSession: !enabled, permissionMode: 'bypassPermissions' }, { kind: 'session', id: 'coord', for: ANA.id });
      assert.equal(w.launched.length, 0, 'no daughter');
      assert.deepEqual(w.runner.starts.map((x) => x.permissionMode), ['default', 'default']);
    } finally { await w.close(); }
  }
});

test('with the worktree modules off a daughter in git works in the project folder, never worktrees-off', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], worktreesReady: false });
  try {
    const task = await w.svc.add('Oficina con git', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    assert.equal(started.sessionId, 'child-1');
    assert.equal(w.launched[0]!.worktree, undefined, 'no worktree was asked');
    assert.equal(w.launched[0]!.cwd, resolve('/proj'));
  } finally { await w.close(); }
});

test('takeover: an interrupted daughter leaves the task running, with its history', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const task = await w.svc.add('Se para la hija', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    const child = started.sessionId!;
    await w.team.stop('coord');
    const s = w.runner.sessions.get(child)!;
    Object.assign(s, { state: 'idle', lastTurnOk: true });
    await w.svc.onSession({ ...s });
    const after = await w.svc.detail(task.id);
    assert.equal(after.task.stage, 'running', 'an interrupted daughter does not move the task');
    assert.equal(after.task.sessionId, child);
    assert.ok(after.events.some((e) => e.action === 'stage' && (e.note ?? '').startsWith('idle')), 'the interruption is in the history');
    assert.ok(!w.runner.closed.includes(child), 'the task does not close the daughter');
  } finally { await w.close(); }
});

test('with the team stopped, the coordinator goes back to the normal rule and does not close the daughter', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  const coord = { kind: 'session' as const, id: 'coord', for: ANA.id };
  try {
    const task = await w.svc.add('Parada', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj', parentSession: true }, coord);
    const child = started.sessionId!;
    await w.team.stop('coord');
    await assert.rejects(w.svc.change(task.id, { brief: 'no' }, coord), (e: unknown) => (e as { code?: string }).code === 'forbidden');
    // What it read does not change who may write: still forbidden, never stale.
    await assert.rejects(w.svc.change(task.id, { brief: 'no', before: { brief: 'otro' } }, coord), (e: unknown) => (e as { code?: string }).code === 'forbidden');
    await assert.rejects(w.svc.discard(task.id, coord), (e: unknown) => (e as { code?: string }).code === 'forbidden');
    await assert.rejects(w.svc.complete(task.id, coord), (e: unknown) => (e as { code?: string }).code === 'forbidden');
    assert.ok(!w.runner.closed.includes(child), 'the daughter is not closed while the team is off');

    await w.svc.complete(task.id);
    await assert.rejects(w.svc.reopen(task.id, coord), (e: unknown) => (e as { code?: string }).code === 'forbidden');
  } finally { await w.close(); }
});

test('a Responde a set by hand without a team does not give the coordinator the task', async () => {
  const w = await world({ repos: ['/proj'] });
  const coord = { kind: 'session' as const, id: 'coord', for: ANA.id };
  try {
    const task = await w.svc.add('Sin equipo', { project: '/proj' });
    const started = await w.svc.start(task.id, { project: '/proj' });
    const sessionId = started.sessionId!;
    w.runner.sessions.get(sessionId)!.parentId = 'coord';
    await assert.rejects(w.svc.complete(task.id, coord), (e: unknown) => (e as { code?: string }).code === 'forbidden');
    assert.ok(!w.runner.closed.includes(sessionId));
  } finally { await w.close(); }
});

test('two running slices that are not daughters still fill openChildren before a third daughter', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], openChildren: 2 });
  const coord = { kind: 'session' as const, id: 'coord', for: ANA.id };
  try {
    const feature = await w.svc.add('Feature con normales', { project: '/proj' });
    const one = (await w.svc.addSlice(feature.id, 'Una')).slice;
    const two = (await w.svc.addSlice(feature.id, 'Dos')).slice;
    const three = (await w.svc.addSlice(feature.id, 'Tres')).slice;
    await w.svc.start(one.id, { project: '/proj' });
    await w.svc.start(two.id, { project: '/proj' });
    await assert.rejects(
      w.svc.start(three.id, { project: '/proj', parentSession: true }, coord),
      (e: unknown) => (e as { code?: string }).code === 'open-children',
    );
    assert.equal((await w.svc.detail(three.id)).task.stage, 'backlog');
  } finally { await w.close(); }
});

test('flow 4 with the team stopped: discard and reopen are refused and leave the daughter open', async () => {
  for (const action of ['discard', 'reopen'] as const) {
    const w = await world({ enabled: true, repos: ['/proj'] });
    try {
      const d = deps(w.svc);
      const created = textOf(await createTaskTool(d).run({ text: `Flujo 4 ${action}` }));
      const id = idOf(created);
      const started = await w.svc.start(id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
      const child = started.sessionId!;
      if (action === 'reopen') await w.svc.deliver(id, { summary: 'Hecho', review: true }, { kind: 'session', id: child, for: ANA.id });
      await w.team.stop('coord');
      const out = action === 'discard'
        ? await discardTaskTool(d).run({ taskId: id })
        : await reopenTaskTool(d).run({ taskId: id });
      assert.ok(typeof out !== 'string' && out.isError === true);
      assert.match((out as { text: string }).text, /team is stopped/);
      assert.match((out as { text: string }).text, /from Tasks/);
      const after = await w.svc.detail(id);
      assert.equal(after.task.stage, action === 'discard' ? 'running' : 'review', 'the task did not move');
      assert.ok(w.runner.sessions.get(child)?.status === 'open', 'the daughter is still open');
      assert.ok(!w.runner.closed.includes(child));
    } finally { await w.close(); }
  }
});

test('the same one rule stops complete and change from closing a daughter with the team off', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const d = deps(w.svc);
    const id = idOf(textOf(await createTaskTool(d).run({ text: 'Flujo 4 completo' })));
    const started = await w.svc.start(id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    const child = started.sessionId!;
    await w.team.stop('coord');
    const out = await completeTaskTool(d).run({ taskId: id });
    assert.ok(typeof out !== 'string' && out.isError === true);
    assert.match((out as { text: string }).text, /team is stopped/);
    await assert.rejects(
      w.svc.change(id, { done: true }, { kind: 'session', id: 'coord', for: ANA.id }),
      (e: unknown) => (e as { code?: string }).code === 'team-off',
    );
    assert.equal((await w.svc.detail(id)).task.stage, 'running');
    assert.ok(w.runner.sessions.get(child)?.status === 'open');
  } finally { await w.close(); }
});

test('a daughter already closed can be reopened by the coordinator with the team stopped; the person always can', async () => {
  const w = await world({ enabled: true, repos: ['/proj'] });
  try {
    const d = deps(w.svc);
    const id = idOf(textOf(await createTaskTool(d).run({ text: 'Cerrada antes' })));
    const started = await w.svc.start(id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    const child = started.sessionId!;
    await w.svc.complete(id); // the person closes the daughter
    assert.ok(w.runner.closed.includes(child));
    await w.team.stop('coord');
    const reopened = await w.svc.reopen(id, { kind: 'session', id: 'coord', for: ANA.id });
    assert.equal(reopened.stage, 'backlog');

    const other = await w.svc.add('La persona descarta', { project: '/proj' });
    await w.svc.start(other.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    await w.team.stop('coord');
    assert.equal((await w.svc.discard(other.id)).stage, 'discarded');
  } finally { await w.close(); }
});

test('a normal slice after a daughter is not refused twice', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], openChildren: 2 });
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    const one = (await w.svc.addSlice(feature.id, 'Una')).slice;
    const two = (await w.svc.addSlice(feature.id, 'Dos')).slice;
    await w.svc.start(one.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id });
    const normal = await w.svc.start(two.id, { project: '/proj' });
    assert.ok(normal.sessionId, 'one open daughter and one normal slice fit a cap of two');
  } finally { await w.close(); }
});

test('a top-level daughter also passes the open brake before it is created', async () => {
  const w = await world({ enabled: true, repos: ['/proj'], openChildren: 2 });
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    const one = (await w.svc.addSlice(feature.id, 'Una')).slice;
    const two = (await w.svc.addSlice(feature.id, 'Dos')).slice;
    await w.svc.start(one.id, { project: '/proj' });
    await w.svc.start(two.id, { project: '/proj' });
    const top = await w.svc.add('Primer nivel', { project: '/proj' });
    await assert.rejects(
      w.svc.start(top.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id }),
      (e: unknown) => (e as { code?: string }).code === 'open-children',
    );
    assert.equal((await w.svc.detail(top.id)).task.stage, 'backlog');
    const after = await w.svc.detail(top.id);
    assert.equal(after.task.startError, 'open-children');
    assert.ok(after.events.some((e) => e.action === 'start-failed' && e.note === 'open-children'), 'the brake leaves its event');
  } finally { await w.close(); }
});

test('the reserve path leaves one start-failed event and answers open-children', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const store = new TaskStore({ store: guardDataStore(raw, ANA), person: ANA });
  const runner = new FakeRunner();
  let active = 0;
  const team = {
    enabled: () => true,
    enable: async () => {},
    create: async () => { active = 1; throw Object.assign(new Error('team-off'), { code: 'team-off' }); },
  };
  const svc = new TaskService({
    store, runner, person: ANA, team,
    limits: { openChildren: () => 1, activeChildren: () => active },
    projectAllowed: async (ref) => ref,
  });
  try {
    const feature = await svc.add('Feature reserva', { project: '/proj' });
    const { slice } = await svc.addSlice(feature.id, 'Reserva');
    await assert.rejects(
      svc.start(slice.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id }),
      (e: unknown) => (e as { code?: string }).code === 'open-children',
    );
    const after = await svc.detail(slice.id);
    assert.equal(after.task.stage, 'backlog');
    assert.equal(after.task.startError, 'open-children');
    assert.equal(after.events.filter((e) => e.action === 'start-failed').length, 1, 'one event, not two');
  } finally {
    await raw.close();
    await cleanup();
  }
});

test('the reserve path with the team off counts the running normal slices', async () => {
  const w = await world({ repos: ['/proj'], openChildren: 2 });
  try {
    const feature = await w.svc.add('Feature sin equipo', { project: '/proj' });
    const one = (await w.svc.addSlice(feature.id, 'Una')).slice;
    const two = (await w.svc.addSlice(feature.id, 'Dos')).slice;
    const three = (await w.svc.addSlice(feature.id, 'Tres')).slice;
    await w.svc.start(one.id, { project: '/proj' });
    await w.svc.start(two.id, { project: '/proj' });
    await assert.rejects(
      w.svc.start(three.id, { project: '/proj', parentSession: true }, { kind: 'session', id: 'coord', for: ANA.id }),
      (e: unknown) => (e as { code?: string }).code === 'open-children',
    );
  } finally { await w.close(); }
});
