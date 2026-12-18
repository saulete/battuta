import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { TaskService } from '../src/core/tasks/service.ts';
import { TaskStore } from '../src/core/tasks/store.ts';
import { coordinatePrompt } from '../src/core/tasks/prompt.ts';
import type { Actor } from '../src/core/access.ts';
import type { TaskTeam } from '../src/core/tasks/runner.ts';
import { ANA, FakeRunner } from './tasks-helpers.ts';
import { tempDir } from './helpers.ts';

const PERSON: Actor = { kind: 'person', id: ANA.id };

/** The service with a fake team that remembers which sessions it turned on. */
async function world(o: { withTeam?: boolean; defaultMode?: 'default' | 'acceptEdits' | 'bypassPermissions' } = {}) {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const store = new TaskStore({ store: guardDataStore(raw), person: ANA });
  const runner = new FakeRunner();
  const enabled = new Set<string>();
  const enabledCalls: string[] = [];
  const team: TaskTeam = {
    enabled: (id) => enabled.has(id),
    enable: async (id) => { enabled.add(id); enabledCalls.push(id); },
    create: async () => ({ id: 'daughter' }),
  };
  const svc = new TaskService({
    store, runner, person: ANA, ...(o.withTeam === false ? {} : { team }),
    projectAllowed: async (ref) => ref,
    ...(o.defaultMode ? { defaultMode: () => o.defaultMode! } : {}),
  });
  return { dir, raw, store, runner, team, enabled, enabledCalls, svc, close: async () => { await raw.close(); await cleanup(); } };
}

const codeOf = (e: unknown) => (e as { code?: string; detail?: string });

test('the person coordinates: a session in the project, its team on, the prompt and the event', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    const one = (await w.svc.addSlice(feature.id, 'Una')).slice;
    const two = (await w.svc.addSlice(feature.id, 'Dos')).slice;
    const out = await w.svc.coordinate(feature.id);
    assert.equal(out.createdSession, true);
    assert.equal(w.runner.starts.length, 1);
    const start = w.runner.starts[0]!;
    assert.equal(start.cwd, '/proj');
    const detail = await w.svc.detail(feature.id);
    assert.equal(start.text, coordinatePrompt(detail.task, detail.slices), 'the first message is the one prompt');
    assert.ok(start.text.includes('<task>') && start.text.includes('<slices>'));
    assert.ok(start.text.includes(one.id) && start.text.includes(two.id), 'the slices are listed');
    assert.equal(w.enabled.has(out.sessionId), true, 'the coordinator team is on');
    assert.deepEqual(w.enabledCalls, [out.sessionId]);
    const event = detail.events.find((e) => e.action === 'coordinated');
    assert.equal(event?.actor.kind, 'person');
    assert.equal(event?.note, out.sessionId);
    assert.equal(detail.task.stage, 'backlog', 'the main task keeps its stage');
    assert.equal(detail.task.sessionId, null, 'the main task gets no session of its own');
    assert.equal(detail.task.sliceCount, 2);
  } finally { await w.close(); }
});

test('two calls at once answer one coordinator: the server decides it', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    const [a, b] = await Promise.all([
      w.svc.coordinate(feature.id),
      w.svc.coordinate(feature.id),
    ]);
    assert.equal(a.sessionId, b.sessionId);
    assert.equal(w.runner.starts.length, 1, 'one session');
    assert.deepEqual([a.createdSession, b.createdSession].sort(), [false, true]);
  } finally { await w.close(); }
});

test('a session cannot coordinate, even one of the same project: 403 and no session', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    // The only barrier left is «the person»: the session may see and change a task of its project.
    w.runner.sessions.set('s-1', {
      id: 's-1', state: 'running', status: 'open', lastTurnOk: null, cwd: '/proj', projectPath: '/proj',
      assistant: 'claude-code', asks: 0, startError: null,
    });
    await assert.rejects(
      w.svc.coordinate(feature.id, { kind: 'session', id: 's-1', for: ANA.id }),
      (e: unknown) => codeOf(e).code === 'forbidden',
    );
    assert.equal(w.runner.starts.length, 0);
  } finally { await w.close(); }
});

test('a task without slices, or already closed, is not coordinated', async () => {
  const w = await world();
  try {
    const plain = await w.svc.add('Sola', { project: '/proj' });
    await assert.rejects(w.svc.coordinate(plain.id), (e: unknown) => codeOf(e).code === 'not-container');
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    await w.svc.change(feature.id, { done: true });
    await assert.rejects(w.svc.coordinate(feature.id), (e: unknown) => codeOf(e).code === 'not-startable');
    assert.equal(w.runner.starts.length, 0);
  } finally { await w.close(); }
});

test('a main task without a project says so', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Sin proyecto');
    await w.svc.addSlice(feature.id, 'Una');
    await assert.rejects(w.svc.coordinate(feature.id), (e: unknown) => codeOf(e).code === 'project-required');
    assert.equal(w.runner.starts.length, 0);
  } finally { await w.close(); }
});

test('Start still refuses a main task, even with a startKey', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    // The main task never starts, so a startKey on its row does not make Empezar accept it.
    await w.store.update(feature.id, { startKey: 'k' }, { actor: PERSON });
    assert.equal(await w.store.startKey(feature.id, PERSON), 'k');
    await assert.rejects(w.svc.start(feature.id, { project: '/proj' }), (e: unknown) => codeOf(e).code === 'has-children');
    const first = await w.svc.coordinate(feature.id);
    const again = await w.svc.coordinate(feature.id);
    assert.equal(again.sessionId, first.sessionId, 'the open coordinator is answered again');
    assert.equal(again.createdSession, false);
    assert.equal(w.runner.starts.length, 1);
  } finally { await w.close(); }
});

test('a start that fails after the link never leaves the team on', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    // The link (the coordinated event) fails once: the session is abandoned before its team is on.
    const note = w.store.note.bind(w.store);
    let fail = true;
    w.store.note = async (...a: Parameters<typeof note>) => {
      if (fail && a[1] === 'coordinated') { fail = false; throw new Error('disk'); }
      return note(...a);
    };
    await assert.rejects(w.svc.coordinate(feature.id), (e: unknown) => codeOf(e).code === 'start-failed');
    assert.equal(w.enabled.size, 0, 'the abandoned session never has its team on');
    assert.equal(w.runner.abandoned.length, 1);
    const actions = (await w.svc.detail(feature.id)).events.map((e) => e.action);
    assert.equal(actions.includes('coordinated'), false);
  } finally { await w.close(); }
});

test('a start that fails leaves no coordinated event', async () => {
  const w = await world();
  try {
    w.runner.failStart = 'assistant-unavailable';
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    await assert.rejects(
      w.svc.coordinate(feature.id),
      (e: unknown) => codeOf(e).code === 'start-failed' && codeOf(e).detail === 'assistant-unavailable',
    );
    const actions = (await w.svc.detail(feature.id)).events.map((e) => e.action);
    assert.equal(actions.includes('coordinated'), false);
  } finally { await w.close(); }
});

test('the last coordinated event decides: the second coordinator, still open, is the one', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    const first = await w.svc.coordinate(feature.id);
    await w.runner.close(first.sessionId);
    const second = await w.svc.coordinate(feature.id);
    assert.notEqual(second.sessionId, first.sessionId);
    const third = await w.svc.coordinate(feature.id);
    assert.equal(third.sessionId, second.sessionId, 'the latest, open coordinator');
    assert.equal(third.createdSession, false);
    assert.equal(w.runner.starts.length, 2);
  } finally { await w.close(); }
});

test('a stopped coordinator is not turned on again: Parar equipo wins', async () => {
  const w = await world();
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    const first = await w.svc.coordinate(feature.id);
    assert.equal(w.enabledCalls.length, 1);
    w.enabled.delete(first.sessionId); // the person stopped the team
    const again = await w.svc.coordinate(feature.id);
    assert.equal(again.sessionId, first.sessionId);
    assert.equal(again.createdSession, false);
    assert.equal(w.enabledCalls.length, 1, 'the switch is not turned on again');
    assert.equal(w.enabled.has(first.sessionId), false);
  } finally { await w.close(); }
});

test('without the team door, coordinating says team-off', async () => {
  const w = await world({ withTeam: false });
  try {
    const feature = await w.svc.add('Feature', { project: '/proj' });
    await w.svc.addSlice(feature.id, 'Una');
    await assert.rejects(
      w.svc.coordinate(feature.id),
      (e: unknown) => codeOf(e).code === 'start-failed' && codeOf(e).detail === 'team-off',
    );
  } finally { await w.close(); }
});

test('the coordinator starts in the person\'s default mode, Manual when none is given', async () => {
  for (const [defaultMode, expected] of [[undefined, 'default'], ['default', 'default'], ['acceptEdits', 'acceptEdits'], ['bypassPermissions', 'bypassPermissions']] as const) {
    const w = await world(defaultMode ? { defaultMode } : {});
    try {
      const feature = await w.svc.add('Feature', { project: '/proj' });
      await w.svc.addSlice(feature.id, 'Una');
      await w.svc.coordinate(feature.id);
      assert.equal(w.runner.starts[0]!.permissionMode, expected, `a person whose default is ${defaultMode ?? 'not given'}`);
    } finally { await w.close(); }
  }
});
