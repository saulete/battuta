import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { isDirectory } from '../src/system/fsinfo.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Engine, LaunchOptions } from '../src/engine/engine.ts';
import { TaskService, TaskStore } from '../src/core/tasks/service.ts';
import { taskRunnerFor } from '../src/core/tasks/setup.ts';
import { deliverTaskTool } from '../src/core/tasks/tool.ts';
import { Team } from '../src/core/team/index.ts';
import { defaultSettings } from '../src/core/prefs.ts';
import { taskTeamFor } from '../src/server/task-wiring.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const ANA = { id: 'ana', name: 'Ana' };

/** OpenCode's engine as Battuta starts it: an ACP session over the fake engine, never Claude Code's. */
function acpLike() {
  const inner = new FakeEngine();
  const launched: LaunchOptions[] = [];
  const engine: Engine = {
    traits: { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false },
    launch: (opts, cb) => { launched.push(opts); return inner.launch(opts, { ...cb, onEvent: (e) => cb.onEvent(e.type === 'init' ? { ...e, sessionId: 'oc-1' } : e) }); },
    rename: async () => {},
  };
  return { engine, launched };
}

test('an OpenCode session starts the task and its deliver_task links the files it handed over', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const oc = acpLike();
  let n = 0;
  const mgr = new SessionManager({
    engine: claude, engines: { opencode: oc.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t: makeT('es'),
    assistantServes: (assistant, provider) => assistant === 'opencode' && provider === 'openai',
    assistantLaunch: async () => ({ env: { XDG_CONFIG_HOME: join(dir, 'oc') }, model: 'openai/gpt-6' }),
  });
  await mgr.load();
  const store = new TaskStore({ store: guardDataStore(raw, ANA), person: ANA });
  const file = join(dir, 'informe.md');
  const svc = new TaskService({
    store, person: ANA,
    runner: taskRunnerFor({ sessions: () => mgr, folderExists: isDirectory }),
    filesOf: async (sessionId) => [{ id: `row-${sessionId}`, sessionId, path: file, name: 'informe.md', caption: 'El informe' }],
    projectAllowed: async (ref) => ref,
  });
  try {
    const t = await svc.add('Prepara el informe', { brief: 'Con cifras' });
    const started = await svc.start(t.id, { project: dir, assistant: 'opencode' });
    assert.equal(started.stage, 'running');
    const sid = started.sessionId!;
    assert.equal(mgr.view(sid)?.summary.assistant, 'opencode');
    assert.equal(claude.sessions.length, 0, 'never Claude Code\'s engine');
    assert.equal(oc.launched.length, 1);
    await until(() => mgr.view(sid)?.summary.state === 'idle', 'the OpenCode turn is idle');

    const tool = deliverTaskTool({ tasks: () => svc, sessionId: sid, person: ANA.id });
    const res = await tool.run({ summary: 'El informe está listo' });
    assert.ok(!(typeof res !== 'string' && res.isError), typeof res === 'string' ? res : res.text);
    const read = await svc.detail(t.id);
    assert.equal(read.task.stage, 'review');
    assert.deepEqual(read.task.delivery?.files, [{ id: `row-${sid}`, sessionId: sid, path: file, name: 'informe.md', caption: 'El informe' }]);
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});

test('an OpenCode coordinator hands a task to an OpenCode daughter', { timeout: 120_000 }, async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const rules = new PermissionRules(dir);
  await rules.load();
  const claude = new FakeEngine();
  const oc = acpLike();
  let n = 0;
  const mgr = new SessionManager({
    engine: claude, engines: { opencode: oc.engine }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t: makeT('es'),
    assistantServes: (assistant, provider) => assistant === 'opencode' && provider === 'openai',
    assistantLaunch: async () => ({ env: { XDG_CONFIG_HOME: join(dir, 'oc') }, model: 'openai/gpt-6' }),
  });
  await mgr.load();
  const settings = defaultSettings();
  const team = new Team(join(dir, 'team.json'), {
    settings, save: async () => {}, sessions: () => mgr.list(), session: (id) => mgr.view(id)?.summary ?? null,
    launch: async (o) => mgr.create(o), note: () => {}, text: () => '', send: async () => {},
    cap: { spend: () => true, refund: () => {} }, answer: async () => ({}), attributeRule: async () => {},
    interrupt: async () => {}, close: async () => {}, archive: async () => {},
  });
  await team.load();
  const store = new TaskStore({ store: guardDataStore(raw, ANA), person: ANA });
  const svc = new TaskService({
    store, person: ANA,
    runner: taskRunnerFor({ sessions: () => mgr, folderExists: isDirectory, isRepo: async () => false }),
    projectAllowed: async (ref) => ref, team: taskTeamFor(() => team),
  });
  try {
    const coord = await mgr.create({ cwd: dir, text: 'coordina', permissionMode: 'default', assistant: 'opencode' });
    await team.setEnabled(coord, true);
    const task = await svc.add('Hija en OpenCode', { project: dir, assistant: 'opencode' });
    const started = await svc.start(task.id, { project: dir, parentSession: true }, { kind: 'session', id: coord, for: ANA.id });
    const child = started.sessionId!;
    assert.equal(mgr.view(coord)?.summary.assistant, 'opencode');
    assert.equal(mgr.view(child)?.summary.assistant, 'opencode');
    assert.equal(mgr.view(child)?.summary.parentId, coord);
    assert.equal(claude.sessions.length, 0, 'never Claude Code\'s engine');
    assert.equal(oc.launched.length, 2, 'the coordinator and the daughter');
    await svc.deliver(task.id, { summary: 'Hecho por la hija' }, { kind: 'session', id: child, for: ANA.id });
    await svc.complete(task.id, { kind: 'session', id: child, for: ANA.id });
    assert.equal((await svc.detail(task.id)).task.stage, 'done');
  } finally {
    await mgr.flush().catch(() => {});
    await rules.flush().catch(() => {});
    await raw.close();
    await cleanup();
  }
});
