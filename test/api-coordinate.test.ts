import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine, type FakeScript } from '../src/engine/fake.ts';
import { coordinatePrompt, defaultTexts } from '../src/core/tasks/prompt.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { TaskCoordinateView, TaskDetailView, TaskSliceAddedView, TaskView } from '../src/shared/tasks.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

async function open(dir: string, engine: FakeEngine, settings?: unknown) {
  const home = join(dir, 'home');
  if (settings) {
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'settings.json'), JSON.stringify(settings));
  }
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env', LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: dir, engine,
  });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = (path: string) => fetch(`${base}${path}`, { headers: h });
  return { app, post, get };
}

test('the coordinator hands two slices to daughters, completes them and the main task, with no cards', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const script: FakeScript = { turns: {} };
  const c = await open(dir, new FakeEngine(script));
  try {
    assert.equal((await c.post('/api/projects', { path: project })).status, 201);
    const feature = (await (await c.post('/api/tasks', { text: 'Feature', project, group: 'today' })).json()) as TaskView;
    const one = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Una' })).json()) as TaskSliceAddedView;
    const two = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Dos' })).json()) as TaskSliceAddedView;
    // The first message the service writes, so the fake answers that turn with the coordinator's work.
    script.turns[coordinatePrompt(feature, [one.slice, two.slice], defaultTexts)] = [
      { startTask: { taskId: one.slice.id, parentSession: true } },
      { startTask: { taskId: two.slice.id, parentSession: true } },
      { completeTask: { taskId: one.slice.id } },
      { completeTask: { taskId: two.slice.id } },
      { completeTask: { taskId: feature.id } },
      { text: 'Coordinado' },
    ];
    const r = await c.post(`/api/tasks/${feature.id}/coordinate`);
    assert.equal(r.status, 200);
    const out = (await r.json()) as TaskCoordinateView;
    assert.equal(out.createdSession, true);
    await until(async () => {
      const d = (await (await c.get(`/api/tasks/${feature.id}`)).json()) as TaskDetailView;
      return d.task.stage === 'done';
    }, 'the coordinator completes the main task', 20_000);
    const detail = (await (await c.get(`/api/tasks/${feature.id}`)).json()) as TaskDetailView;
    assert.equal(detail.task.stage, 'done');
    assert.deepEqual(detail.slices.map((s) => s.stage), ['done', 'done']);
    assert.ok(detail.events.some((e) => e.action === 'coordinated' && e.note === out.sessionId));
    const sessions = (await (await c.get('/api/sessions')).json()) as SessionSummary[];
    const coord = sessions.find((s) => s.id === out.sessionId)!;
    assert.equal(coord.parentId ?? null, null, 'the coordinator is a root session');
    assert.equal(coord.permissionMode, 'default');
    assert.equal(coord.cwd, project);
    assert.equal(coord.projectPath, project);
    const daughters = sessions.filter((s) => s.parentId === out.sessionId);
    assert.deepEqual(daughters.map((s) => s.cwd), [project, project]);
    const team = (await (await c.get('/api/team')).json()) as { sessions: Record<string, { enabled: boolean }> };
    assert.equal(team.sessions[out.sessionId]?.enabled, true, 'the coordinator team is on');
    const tasks = (await (await c.get('/api/tasks')).json()) as { open: TaskView[]; done: TaskView[] };
    assert.equal(tasks.open.some((t) => t.id === feature.id || t.parentId === feature.id), false, 'nothing left open');
    assert.equal(tasks.done.some((t) => t.id === feature.id), true);
    const proposals = (await (await c.get('/api/tasks/proposals')).json()) as unknown[];
    assert.deepEqual(proposals, [], 'no proposals, no cards');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('the team brakes limit the coordinator: the second daughter is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const script: FakeScript = { turns: {} };
  const c = await open(dir, new FakeEngine(script));
  try {
    await c.post('/api/projects', { path: project });
    assert.equal((await c.post('/api/settings/team', { childrenPerSession: 1 })).status, 200);
    const feature = (await (await c.post('/api/tasks', { text: 'Feature', project })).json()) as TaskView;
    const one = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Una' })).json()) as TaskSliceAddedView;
    const two = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Dos' })).json()) as TaskSliceAddedView;
    script.turns[coordinatePrompt(feature, [one.slice, two.slice], defaultTexts)] = [
      { startTask: { taskId: one.slice.id, parentSession: true } },
      { startTask: { taskId: two.slice.id, parentSession: true } },
      { text: 'Una hija no cabe' },
    ];
    assert.equal((await c.post(`/api/tasks/${feature.id}/coordinate`)).status, 200);
    await until(async () => {
      const d = (await (await c.get(`/api/tasks/${two.slice.id}`)).json()) as TaskDetailView;
      return d.task.startError === 'children';
    }, 'the brake refuses the second daughter', 20_000);
    const first = (await (await c.get(`/api/tasks/${one.slice.id}`)).json()) as TaskDetailView;
    const second = (await (await c.get(`/api/tasks/${two.slice.id}`)).json()) as TaskDetailView;
    assert.ok(first.task.sessionId, 'the first daughter started');
    assert.equal(second.task.stage, 'backlog');
    assert.equal(second.task.sessionId, null);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('closing the coordinator does not block: the next coordinate opens a new one', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const script: FakeScript = { turns: {} };
  const c = await open(dir, new FakeEngine(script));
  try {
    await c.post('/api/projects', { path: project });
    const feature = (await (await c.post('/api/tasks', { text: 'Feature', project })).json()) as TaskView;
    const one = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Una' })).json()) as TaskSliceAddedView;
    script.turns[coordinatePrompt(feature, [one.slice], defaultTexts)] = [{ text: 'Sigo' }];
    const first = (await (await c.post(`/api/tasks/${feature.id}/coordinate`)).json()) as TaskCoordinateView;
    await c.post(`/api/sessions/${first.sessionId}/close`);
    const again = (await (await c.post(`/api/tasks/${feature.id}/coordinate`)).json()) as TaskCoordinateView;
    assert.equal(again.createdSession, true, 'a closed coordinator is not reused');
    assert.notEqual(again.sessionId, first.sessionId);
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('with the coordinator team stopped, a slice starts alone and the person can finish', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const script: FakeScript = { turns: {} };
  const c = await open(dir, new FakeEngine(script));
  try {
    await c.post('/api/projects', { path: project });
    const feature = (await (await c.post('/api/tasks', { text: 'Feature', project })).json()) as TaskView;
    const one = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Una' })).json()) as TaskSliceAddedView;
    const two = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Dos' })).json()) as TaskSliceAddedView;
    script.turns[coordinatePrompt(feature, [one.slice, two.slice], defaultTexts)] = [
      { startTask: { taskId: one.slice.id, parentSession: true } },
      { text: 'Sigo' },
    ];
    const out = (await (await c.post(`/api/tasks/${feature.id}/coordinate`)).json()) as TaskCoordinateView;
    await until(async () => {
      const d = (await (await c.get(`/api/tasks/${one.slice.id}`)).json()) as TaskDetailView;
      return !!d.task.sessionId;
    }, 'the first daughter started', 20_000);
    assert.equal((await c.post(`/api/sessions/${out.sessionId}/team`, { enabled: false })).status, 204);
    script.turns['Ahora la segunda'] = [
      { startTask: { taskId: two.slice.id, parentSession: true } },
      { text: 'Hecho' },
    ];
    assert.equal((await c.post(`/api/sessions/${out.sessionId}/messages`, { text: 'Ahora la segunda', mode: 'now' })).status, 202);
    await until(async () => {
      const d = (await (await c.get(`/api/tasks/${two.slice.id}`)).json()) as TaskDetailView;
      return !!d.task.sessionId;
    }, 'the second slice started with the team off', 20_000);
    const second = (await (await c.get(`/api/tasks/${two.slice.id}`)).json()) as TaskDetailView;
    const sessions = (await (await c.get('/api/sessions')).json()) as SessionSummary[];
    const alone = sessions.find((s) => s.id === second.task.sessionId)!;
    assert.equal(alone.parentId ?? null, null, 'not a daughter: the team is off');
    // The person finishes it all from Tasks, with no capability and no coordinator.
    assert.equal((await c.post(`/api/tasks/${two.slice.id}`, { done: true })).status, 200);
    assert.equal((await c.post(`/api/tasks/${one.slice.id}`, { done: true })).status, 200);
    assert.equal((await c.post(`/api/tasks/${feature.id}`, { done: true })).status, 200);
    const done = (await (await c.get(`/api/tasks/${feature.id}`)).json()) as TaskDetailView;
    assert.equal(done.task.stage, 'done');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('coordinate works from both starting points', async () => {
  for (const profile of ['office', 'development'] as const) {
    const { dir, cleanup } = await tempDir();
    const project = join(dir, 'proyecto');
    await mkdir(project, { recursive: true });
    const c = await open(dir, new FakeEngine({ turns: {} }));
    try {
      assert.equal((await c.post('/api/modules/profile', { profile })).status, 200);
      await c.post('/api/projects', { path: project });
      const feature = (await (await c.post('/api/tasks', { text: 'Feature', project })).json()) as TaskView;
      await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Una' });
      const r = await c.post(`/api/tasks/${feature.id}/coordinate`);
      assert.equal(r.status, 200, profile);
      const out = (await r.json()) as TaskCoordinateView;
      const sessions = (await (await c.get('/api/sessions')).json()) as SessionSummary[];
      const coord = sessions.find((s) => s.id === out.sessionId)!;
      assert.equal(coord.cwd, project, profile);
      assert.equal(coord.projectPath, project, profile);
    } finally {
      await c.app.close();
      await cleanup();
    }
  }
});

test('«Coordinar» opens the coordinator in the person\'s default mode, and its daughters take it', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const script: FakeScript = { turns: {} };
  const engine = new FakeEngine(script);
  const c = await open(dir, engine);
  try {
    assert.equal((await c.post('/api/defaults', { allowBypass: true, permissionMode: 'bypassPermissions' })).status, 200);
    await c.post('/api/projects', { path: project });
    const feature = (await (await c.post('/api/tasks', { text: 'Feature', project })).json()) as TaskView;
    const one = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Una' })).json()) as TaskSliceAddedView;
    script.turns[coordinatePrompt(feature, [one.slice], defaultTexts)] = [
      { startTask: { taskId: one.slice.id, parentSession: true } },
      { text: 'Repartido' },
    ];
    const out = (await (await c.post(`/api/tasks/${feature.id}/coordinate`)).json()) as TaskCoordinateView;
    const daughter = await until(async () => {
      const all = (await (await c.get('/api/sessions')).json()) as SessionSummary[];
      return all.find((s) => s.parentId === out.sessionId) ?? null;
    }, 'the coordinator opens a daughter', 20_000);
    const all = (await (await c.get('/api/sessions')).json()) as SessionSummary[];
    assert.equal(all.find((s) => s.id === out.sessionId)?.permissionMode, 'bypassPermissions', 'the coordinator');
    assert.equal(daughter.permissionMode, 'bypassPermissions', 'its daughter, from start_task without a mode');
    assert.equal(engine.sessions.find((s) => s.opts.sessionId === out.sessionId)?.opts.permissionMode, 'bypassPermissions', 'the process too');
  } finally {
    await c.app.close();
    await cleanup();
  }
});

test('«Coordinar» with the default mode «Saltarse los permisos» but not allowed: Manual, as any new session', async () => {
  const { dir, cleanup } = await tempDir();
  const project = join(dir, 'proyecto');
  await mkdir(project, { recursive: true });
  const script: FakeScript = { turns: {} };
  const engine = new FakeEngine(script);
  // A settings file changed by hand while Battuta was stopped: the page cannot save this pair.
  const c = await open(dir, engine, { version: 1, defaults: { ultracode: false, permissionMode: 'bypassPermissions', allowBypass: false } });
  try {
    await c.post('/api/projects', { path: project });
    const feature = (await (await c.post('/api/tasks', { text: 'Feature', project })).json()) as TaskView;
    const one = (await (await c.post(`/api/tasks/${feature.id}/slices`, { text: 'Una' })).json()) as TaskSliceAddedView;
    script.turns[coordinatePrompt(feature, [one.slice], defaultTexts)] = [{ text: 'Sigo' }];
    const out = (await (await c.post(`/api/tasks/${feature.id}/coordinate`)).json()) as TaskCoordinateView;
    await until(async () => engine.sessions.some((s) => s.opts.sessionId === out.sessionId), 'the coordinator starts');
    assert.equal(engine.sessions.find((s) => s.opts.sessionId === out.sessionId)?.opts.permissionMode, 'default', 'the process starts in Manual');
    await until(async () => {
      const all = (await (await c.get('/api/sessions')).json()) as SessionSummary[];
      return all.find((s) => s.id === out.sessionId)?.permissionMode === 'default';
    }, 'the coordinator is in Manual');
  } finally {
    await c.app.close();
    await cleanup();
  }
});
