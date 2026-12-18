import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { shownUserText } from '../src/shared/builder-text.ts';
import type { AutomationView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Automatizar en la sesión», piece 1: the session's own draft, its message with the form, and what
 * it created. A normal session is never marked: only a trial carries its mark. A draft in the trash
 * waits for restore.
 */
type Row = Record<string, unknown>;
const dkey = (n = '1') => `d-00000000-0000-4000-8000-${n.padStart(12, '0')}`;

async function start(dir: string, seed: Record<string, unknown> = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await mkdir(join(dir, 'claude', 'sessions'), { recursive: true });
  for (const [name, value] of Object.entries(seed)) {
    const dirname = name.split('/').slice(0, -1).join('/');
    if (dirname) await mkdir(join(home, dirname), { recursive: true });
    await writeFile(join(home, name), typeof value === 'string' ? value : JSON.stringify(value));
  }
  const engine = new FakeEngine();
  const a = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${a.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': a.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
  return { a, engine, home, post, get, base, h };
}

const form = (projectPath: string, over: Row = {}): Row => ({
  projectPath, name: 'informe', kind: 'text', prompt: 'sube el informe', schedule: '0 9 * * *', notify: 'files', missed: 'once', ...over,
});

test('a session gets an empty draft, sends the form with its own message and stays a normal session', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const created = await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' });
      assert.equal(created.status, 201, await created.clone().text());
      const { id } = (await created.json()) as { id: string };
      assert.deepEqual(await c.get<AutomationView>(`/api/sessions/${id}/automation`), { sessionId: id, draft: null, creations: [] });
      const made = await c.post(`/api/sessions/${id}/automation/draft`);
      assert.equal(made.status, 200, await made.clone().text());
      const withDraft = (await made.json()) as AutomationView;
      assert.equal(withDraft.draft?.form, null);
      const sent = await c.post(`/api/sessions/${id}/messages`, { text: 'monta una rutina', mode: 'now', automation: { form: form(cwd) } });
      assert.equal(sent.status, 202, await sent.clone().text());
      await until(() => (c.engine.sessions.find((x) => x.opts.sessionId === id)?.received.length ?? 0) >= 2);
      const text = c.engine.sessions.find((x) => x.opts.sessionId === id)!.received[1]!;
      assert.equal(shownUserText(text), 'monta una rutina');
      assert.match(text, /"projectPath"/);
      const list = await c.get<SessionSummary[]>('/api/sessions');
      const summary = list.find((s) => s.id === id)!;
      assert.equal(summary.automation, undefined, 'a normal session is never marked');
      const file = JSON.parse(await readFile(join(c.home, 'builders.json'), 'utf8')) as { version: number; sessions: { sessionId: string; draft?: { key: string } }[] };
      assert.equal(file.version, 2);
      assert.equal(file.sessions[0]!.sessionId, id);
      assert.match(file.sessions[0]!.draft!.key, /^d-[0-9a-f-]{36}$/);
      // The same form again: no second copy of the JSON, just one line with the nonce.
      await until(async () => (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle');
      const again = await c.post(`/api/sessions/${id}/messages`, { text: 'sigue', mode: 'now', automation: { form: form(cwd) } });
      assert.equal(again.status, 202, await again.clone().text());
      await until(() => (c.engine.sessions.find((x) => x.opts.sessionId === id)?.received.length ?? 0) >= 3);
      const second = c.engine.sessions.find((x) => x.opts.sessionId === id)!.received[2]!;
      assert.doesNotMatch(second, /"projectPath"/);
      assert.match(second, /no ha cambiado desde el mensaje anterior/);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Crear» from the tab makes the routine and lists it as created in the session', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const { id } = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      await c.post(`/api/sessions/${id}/automation/draft`);
      await c.post(`/api/sessions/${id}/messages`, { text: 'monta', mode: 'now', automation: { form: form(t.dir) } });
      const saved = await c.post(`/api/sessions/${id}/automation/save`, {
        draft: form(t.dir), choice: {},
      });
      assert.equal(saved.status, 200, await saved.clone().text());
      const made = (await saved.json()) as { id: string; name: string };
      const view = await c.get<AutomationView>(`/api/sessions/${id}/automation`);
      assert.equal(view.draft, null);
      assert.deepEqual(view.creations, [{ kind: 'routine', id: made.id, name: 'informe' }]);
      const file = JSON.parse(await readFile(join(c.home, 'builders.json'), 'utf8')) as { sessions: { creations: { key: string }[] }[] };
      assert.deepEqual(file.sessions[0]!.creations.map((l) => l.key), [`r-${made.id}`]);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('propose_routine without a draft makes it (piece 2); with one it fills it; a coordinator and its child too', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const normal = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      const parent = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
      const child = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'hija', permissionMode: 'default', parentId: parent.id })).json()) as { id: string };
      await until(() => [normal.id, parent.id, child.id].every((id) => c.engine.sessions.some((s) => s.opts.sessionId === id)));
      const propose = (id: string) => c.engine.sessions.find((s) => s.opts.sessionId === id)!.opts.tools!.find((x) => x.name === 'propose_routine')!;
      // Piece 2: the tab exists, so the first proposal makes its draft and fills it.
      const answer = await propose(normal.id).run({ name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'x' });
      assert.match(String(answer), /\[proposal:/);
      assert.ok((await c.get<AutomationView>(`/api/sessions/${normal.id}/automation`)).draft?.proposal);
      // One that coordinates and one that answers to it have their tab too: their drafts fill.
      for (const id of [parent.id, child.id]) {
        const filled = await propose(id).run({ name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'x' });
        assert.match(String(filled), /\[proposal:/);
        assert.ok((await c.get<AutomationView>(`/api/sessions/${id}/automation`)).draft?.proposal, id);
      }
      assert.equal((await c.get<{ proposals: unknown[] }>('/api/routines')).proposals.length, 0, 'nothing waits in «Esperan tu sí»');
      // A second proposal fills the same draft; the session stays normal.
      const second = await propose(normal.id).run({ name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'y' });
      assert.match(String(second), /\[proposal:/);
      const view = await c.get<AutomationView>(`/api/sessions/${normal.id}/automation`);
      assert.ok(view.draft?.proposal);
      const summary = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === normal.id)!;
      assert.equal(summary.automation, undefined, 'never marked');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a normal session with a draft survives its routine being removed and a restart', async () => {
  const t = await tempDir();
  try {
    const one = await start(t.dir);
    let id = '';
    let rid = '';
    try {
      await one.post('/api/projects', { path: t.dir });
      id = ((await (await one.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      await one.post(`/api/sessions/${id}/automation/draft`);
      await one.post(`/api/sessions/${id}/messages`, { text: 'monta', mode: 'now', automation: { form: form(t.dir) } });
      rid = ((await (await one.post(`/api/sessions/${id}/automation/save`, { draft: form(t.dir), choice: {} })).json()) as { id: string }).id;
      assert.equal((await one.post(`/api/routines/${rid}/remove`)).status, 204);
      const live = (await one.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id);
      assert.ok(live, 'still there');
      assert.equal(live!.automation, undefined, 'and visible');
      assert.equal(live!.status, 'open', 'not closed by the routine');
    } finally { await one.a.close(); }
    const two = await start(t.dir);
    try {
      const live = (await two.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id);
      assert.ok(live, 'still there after a restart');
      assert.equal(live!.automation, undefined);
      const view = await two.get<AutomationView>(`/api/sessions/${id}/automation`);
      assert.equal(view.creations[0]?.id, rid);
      assert.equal(view.creations[0]?.missing, true);
    } finally { await two.a.close(); }
  } finally { await t.cleanup(); }
});

test('with Rutinas off, a routine draft\'s routes answer module_disabled; with none of the three modules on, every route does', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const id = ((await (await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      await c.post(`/api/sessions/${id}/automation/draft`);
      assert.equal((await c.post('/api/modules', { id: 'routines', on: false })).status, 200);
      const call = (method: string, path: string) => fetch(`${c.base}${path}`, { method, headers: c.h, ...(method === 'POST' ? { body: '{}' } : {}) });
      const routineOnly: [string, string][] = [
        ['POST', `/api/sessions/${id}/automation/draft`],
        ['POST', `/api/sessions/${id}/automation/discard`],
        ['POST', `/api/sessions/${id}/automation/trials/x/cancel`],
      ];
      for (const [method, path] of routineOnly) {
        const r = await call(method, path);
        assert.equal(r.status, 404, path);
        assert.equal(((await r.json()) as { error: string }).error, 'module_disabled', path);
      }
      // The tab is still there while Recetas or Skills are on: it serves those kinds.
      for (const m of ['library', 'recipes']) assert.equal((await c.post('/api/modules', { id: m, on: false })).status, 200);
      const paths: [string, string][] = [
        ['GET', `/api/sessions/${id}/automation`],
        ['POST', `/api/sessions/${id}/automation/discard`],
        ['POST', `/api/sessions/${id}/automation/trials/x/cancel`],
      ];
      for (const [method, path] of paths) {
        const r = await fetch(`${c.base}${path}`, { method, headers: c.h, ...(method === 'POST' ? { body: '{}' } : {}) });
        assert.equal(r.status, 404, path);
        assert.equal(((await r.json()) as { error: string }).error, 'module_disabled', path);
      }
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Rutina nueva» opens in a coordinator and its child; a session that is not open is refused with its own error', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const parent = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
      const child = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'hija', permissionMode: 'default', parentId: parent.id })).json()) as { id: string };
      const closed = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'cierra', permissionMode: 'default' })).json()) as { id: string };
      await c.post(`/api/sessions/${closed.id}/close`);
      for (const id of [parent.id, child.id]) {
        const r = await c.post(`/api/sessions/${id}/automation/draft`);
        assert.equal(r.status, 200, id);
      }
      const r = await c.post(`/api/sessions/${closed.id}/automation/draft`);
      assert.equal(r.status, 409);
      assert.deepEqual(await r.json(), { error: 'automation-unavailable' });
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('discarding while a message waits leaves no marked session and no draft behind', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const id = ((await (await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      await c.post(`/api/sessions/${id}/automation/draft`);
      const [message, discard] = await Promise.all([
        c.post(`/api/sessions/${id}/messages`, { text: 'monta', mode: 'after', automation: { form: form(t.dir) } }),
        c.post(`/api/sessions/${id}/automation/discard`),
      ]);
      assert.equal(message.status, 202, await message.clone().text());
      assert.equal(discard.status, 200, await discard.clone().text());
      const view = await c.get<AutomationView>(`/api/sessions/${id}/automation`);
      assert.equal(view.draft, null);
      const live = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)!;
      assert.equal(live.automation, undefined);
      assert.equal(live.status, 'open');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('saving while a message waits creates one routine and leaves the session normal', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const id = ((await (await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      await c.post(`/api/sessions/${id}/automation/draft`);
      const [message, saved] = await Promise.all([
        c.post(`/api/sessions/${id}/messages`, { text: 'monta', mode: 'after', automation: { form: form(t.dir) } }),
        c.post(`/api/sessions/${id}/automation/save`, { draft: form(t.dir), choice: {} }),
      ]);
      assert.equal(message.status, 202, await message.clone().text());
      // A normal session's draft is saved while its turn works («Crear» stays alive): one routine,
      // made once, and nothing left marked or half-created.
      assert.equal(saved.status, 200, await saved.clone().text());
      const { id: rid } = (await saved.json()) as { id: string };
      assert.equal((await c.get<{ routines: { id: string }[] }>('/api/routines')).routines.filter((r) => r.id === rid).length, 1);
      const live = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)!;
      assert.equal(live.automation, undefined);
      assert.equal(live.status, 'open');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a message with an automation form but no draft is sent as a normal message', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const id = ((await (await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      await until(() => (c.engine.sessions.find((s) => s.opts.sessionId === id)?.received.length ?? 0) >= 1);
      await until(async () => (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === id)?.state === 'idle');
      const sent = await c.post(`/api/sessions/${id}/messages`, { text: 'solo hablo', mode: 'now', automation: { form: form(t.dir) } });
      assert.equal(sent.status, 202, await sent.clone().text());
      await until(() => (c.engine.sessions.find((s) => s.opts.sessionId === id)?.received.length ?? 0) >= 2);
      assert.equal(c.engine.sessions.find((s) => s.opts.sessionId === id)!.received[1], 'solo hablo');
      assert.equal((await c.get<AutomationView>(`/api/sessions/${id}/automation`)).draft, null);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a trial carries its mark, with the session whose draft it runs', async () => {
  const t = await tempDir();
  try {
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: t.dir });
      const { id } = (await (await c.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      await c.post(`/api/sessions/${id}/automation/draft`);
      await c.post(`/api/sessions/${id}/messages`, { text: 'monta', mode: 'now', automation: { form: form(t.dir) } });
      const made = await c.post(`/api/sessions/${id}/automation/try`, { form: form(t.dir), choice: {} });
      assert.equal(made.status, 200, await made.clone().text());
      const trial = (await made.json()) as { trialId: string; sessionId: string };
      await until(() => c.engine.sessions.some((s) => s.opts.sessionId === trial.sessionId));
      const summary = (await c.get<SessionSummary[]>('/api/sessions')).find((s) => s.id === trial.sessionId)!;
      const draft = (await c.get<AutomationView>(`/api/sessions/${id}/automation`)).draft!;
      assert.deepEqual(summary.automation, { kind: 'routine', role: 'trial', sessionId: id, trialId: trial.trialId }, 'the trial\'s own');
      assert.equal(draft.trials.some((x) => x.id === trial.trialId), true);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});

test('a session in the trash keeps its draft across a restart and gets it back on restore', async () => {
  const t = await tempDir();
  try {
    const one = await start(t.dir);
    let id = '';
    let trashId = '';
    try {
      await one.post('/api/projects', { path: t.dir });
      id = ((await (await one.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      await one.post(`/api/sessions/${id}/automation/draft`);
      await one.post(`/api/sessions/${id}/messages`, { text: 'monta', mode: 'now', automation: { form: form(t.dir) } });
      assert.equal((await one.post(`/api/sessions/${id}/close`)).status < 300, true);
      assert.equal((await one.post(`/api/sessions/${id}/remove`)).status < 300, true);
      trashId = (await one.get<{ id: string; sessionId?: string }[]>('/api/trash')).find((e) => e.sessionId === id)!.id;
    } finally { await one.a.close(); }
    // In the trash, not in sessions.json: the restart must not strip the link.
    const saved = JSON.parse(await readFile(join(t.dir, 'home', 'builders.json'), 'utf8')) as { sessions: { sessionId: string; draft?: unknown }[] };
    assert.ok(saved.sessions.find((s) => s.sessionId === id)?.draft);
    const two = await start(t.dir);
    try {
      const back = await two.post(`/api/trash/${trashId}/restore`);
      assert.equal(back.status, 200, await back.clone().text());
      const view = await two.get<AutomationView>(`/api/sessions/${id}/automation`);
      assert.ok(view.draft, 'the draft is back with its session');
      assert.equal(view.draft?.form?.name, 'informe');
    } finally { await two.a.close(); }
  } finally { await t.cleanup(); }
});

test('purging a session from the trash takes its automation link with it; the routine it made stays', async () => {
  const t = await tempDir();
  try {
    const one = await start(t.dir);
    let id = '';
    let trashId = '';
    try {
      await one.post('/api/projects', { path: t.dir });
      id = ((await (await one.post('/api/sessions', { cwd: t.dir, text: 'hola', permissionMode: 'default' })).json()) as { id: string }).id;
      await one.post(`/api/sessions/${id}/automation/draft`);
      await one.post(`/api/sessions/${id}/messages`, { text: 'monta', mode: 'now', automation: { form: form(t.dir) } });
      await one.post(`/api/sessions/${id}/automation/save`, { draft: form(t.dir), choice: {} });
      assert.equal((await one.post(`/api/sessions/${id}/close`)).status < 300, true);
      assert.equal((await one.post(`/api/sessions/${id}/remove`)).status < 300, true);
      trashId = (await one.get<{ id: string; sessionId?: string }[]>('/api/trash')).find((e) => e.sessionId === id)!.id;
      assert.ok(trashId);
    } finally { await one.a.close(); }
    // The week is over: the next start purges it and then releases what pointed at it.
    const trashFile = join(t.dir, 'home', 'trash.json');
    const trash = JSON.parse(await readFile(trashFile, 'utf8')) as { entries: { id: string; expires: number }[] };
    for (const e of trash.entries) if (e.id === trashId) e.expires = 0;
    await writeFile(trashFile, JSON.stringify(trash));
    const two = await start(t.dir);
    try {
      const file = JSON.parse(await readFile(join(t.dir, 'home', 'builders.json'), 'utf8')) as { sessions: { sessionId: string; draft?: unknown; creations: unknown[] }[]; legacy: unknown[] };
      assert.equal(file.sessions.some((s) => s.sessionId === id), false, 'the link of the purged session is gone');
      assert.deepEqual(file.legacy, []);
    } finally { await two.a.close(); }
  } finally { await t.cleanup(); }
});

test('«Pedir un cambio» reopens the session that made it and saving replaces the same routine', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const made = (await (await c.post('/api/routines', { draft: { projectPath: cwd, name: 'informe', schedule: '0 9 * * *', prompt: 'antes' }, choice: {} })).json()) as { id: string };
      const first = (await (await c.post(`/api/routines/${made.id}/change`)).json()) as { sessionId: string };
      const view = await c.get<AutomationView>(`/api/sessions/${first.sessionId}/automation`);
      assert.equal(view.draft?.form?.name, 'informe', 'the routine is loaded in the tab');
      assert.ok(view.draft?.savedAt, 'it is a change, not a new one');
      // A second «Pedir un cambio» reuses that session.
      const again = (await (await c.post(`/api/routines/${made.id}/change`)).json()) as { sessionId: string };
      assert.equal(again.sessionId, first.sessionId);
      const saved = await c.post(`/api/sessions/${first.sessionId}/automation/save`, {
        draft: { ...view.draft!.form!, name: 'informe nuevo' },
        choice: {},
      });
      assert.equal(saved.status, 200, await saved.clone().text());
      const out = (await saved.json()) as { id: string; name: string };
      assert.equal(out.id, made.id, 'the same routine, never another');
      assert.equal(out.name, 'informe nuevo');
      const after = await c.get<AutomationView>(`/api/sessions/${first.sessionId}/automation`);
      assert.equal(after.draft, null, 'the change draft is gone');
      assert.deepEqual(after.creations, [{ kind: 'routine', id: made.id, name: 'informe nuevo' }]);
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});


test('a creation whose routine is gone says so and can be forgotten, only by its session', async () => {
  const t = await tempDir();
  try {
    const cwd = join(t.dir, 'shop');
    await mkdir(cwd);
    const c = await start(t.dir);
    try {
      await c.post('/api/projects', { path: cwd });
      const { id } = (await (await c.post('/api/sessions', { cwd, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
      await c.post(`/api/sessions/${id}/automation/draft`);
      await until(async () => (await c.get<SessionSummary[]>('/api/sessions')).find((x) => x.id === id)?.state === 'idle');
      const saveRes = await c.post(`/api/sessions/${id}/automation/save`, { draft: form(cwd), choice: {} });
      assert.equal(saveRes.status, 200, await saveRes.clone().text());
      const saved = (await saveRes.json()) as { id: string; name: string };
      await c.post(`/api/routines/${saved.id}/remove`);
      const gone = await c.get<AutomationView>(`/api/sessions/${id}/automation`);
      assert.equal(gone.creations[0]?.missing, true);
      const forgot = await c.post(`/api/sessions/${id}/automation/creations/${saved.id}/remove`);
      assert.equal(forgot.status, 200, await forgot.clone().text());
      const after = await c.get<AutomationView>(`/api/sessions/${id}/automation`);
      assert.deepEqual(after.creations, []);
      const listed = (await c.get<SessionSummary[]>('/api/sessions')).find((x) => x.id === id)!;
      assert.equal(listed.automations, undefined, 'no icon for a forgotten creation');
      // A routine that still exists is never forgotten by this route.
      const made = (await (await c.post('/api/routines', { draft: { projectPath: cwd, name: 'otra', schedule: '0 9 * * *', prompt: 'x' }, choice: {} })).json()) as { id: string };
      await c.post(`/api/sessions/${id}/automation/draft`);
      await c.post(`/api/sessions/${id}/automation/save`, { draft: { ...form(cwd), name: 'otra' }, choice: {} });
      const kept = await c.post(`/api/sessions/${id}/automation/creations/${made.id}/remove`);
      assert.equal(kept.status, 404, 'not this session\'s creation');
    } finally { await c.a.close(); }
  } finally { await t.cleanup(); }
});
