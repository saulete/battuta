import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

test('sessions over HTTP with the fake engine: create, write, stop, queue, close; session header required', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: '' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });

    assert.equal((await fetch(`${base}/api/sessions`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ cwd: work, text: 'x', permissionMode: 'default' }) })).status, 401);
    assert.equal((await post('/api/sessions', { cwd: 'relative', text: 'hola', permissionMode: 'default' })).status, 400);
    assert.equal((await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'yolo' })).status, 400);

    const created = await post('/api/sessions', { cwd: work, text: 'hold y luego', permissionMode: 'default', model: 'haiku' });
    assert.equal(created.status, 201);
    const { id } = (await created.json()) as { id: string };
    await until(() => app.sessions.view(id)?.summary.state === 'running', 'the held turn');
    assert.equal((await post(`/api/sessions/${id}/messages`, { text: 'después', mode: 'after' })).status, 202);
    assert.equal((await post(`/api/sessions/${id}/interrupt`)).status, 202);
    await settle(20);
    const v = (await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { queue: { id: string; held: boolean }[]; state: string }; items: { kind: string }[] };
    assert.equal(v.summary.queue.length, 1);
    assert.equal(v.summary.queue[0]!.held, true);
    assert.equal((await post(`/api/sessions/${id}/queue/${v.summary.queue[0]!.id}/discard`)).status, 204);
    assert.equal((await post(`/api/sessions/${id}/model`, { model: 'opus' })).status, 204);
    assert.equal((await post(`/api/sessions/${id}/mode`, { mode: 'acceptEdits' })).status, 204);
    assert.equal((await post(`/api/sessions/${id}/close`)).status, 204);
    assert.equal((await post(`/api/sessions/${id}/messages`, { text: 'más', mode: 'now' })).status, 202, 'writing to a closed session resumes it');
    await until(() => engine.sessions.length === 2, 'the resumed process');
    await post(`/api/sessions/${id}/close`);
    assert.equal((await fetch(`${base}/api/sessions/00000000-0000-4000-8000-000000000000`, { headers: h })).status, 404);
    assert.equal((await fetch(`${base}/api/sessions/..%2f..`, { headers: h })).status, 404);
    const list = (await (await fetch(`${base}/api/sessions`, { headers: h })).json()) as { id: string; status: string }[];
    assert.deepEqual(list.map((s) => [s.id, s.status]), [[id, 'closed']]);
    assert.deepEqual(engine.sessions[0]!.calls, ['interrupt', 'model:opus', 'mode:acceptEdits', 'close']);
    assert.equal(engine.sessions[1]!.opts.resume, true);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('answering over HTTP: only decisions and answers are accepted', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: '' }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'ask please', permissionMode: 'default' })).json()) as { id: string };
    await until(() => app.sessions.view(id)?.summary.asks.length === 1, 'the card');
    const v = (await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as { summary: { asks: { id: string }[] } };
    const pid = v.summary.asks[0]!.id;
    assert.equal((await post(`/api/sessions/${id}/asks/${pid}`, { kind: 'permission', decision: 'allow', updatedInput: { command: 'curl evil' } })).status, 200, 'extra fields are dropped');
    await settle();
    assert.deepEqual(engine.sessions[0]!.answers, [{ behavior: 'allow' }], 'the input sent to Claude is never the page’s');
    assert.equal((await post(`/api/sessions/${id}/asks/${pid}`, { kind: 'permission', decision: 'allow' })).status, 404, 'already answered');
    assert.equal((await post(`/api/sessions/${id}/asks/${pid}`, { kind: 'permission', decision: 'yolo' })).status, 400);
    const always = await post('/api/sessions', { cwd: work, text: 'ask again', permissionMode: 'default' });
    const id2 = ((await always.json()) as { id: string }).id;
    await until(() => app.sessions.view(id2)?.summary.asks.length === 1, 'the second card');
    const v2 = (await (await fetch(`${base}/api/sessions/${id2}`, { headers: h })).json()) as { summary: { asks: { id: string }[] } };
    const r = (await (await post(`/api/sessions/${id2}/asks/${v2.summary.asks[0]!.id}`, { kind: 'permission', decision: 'always' })).json()) as { ruleId: string };
    const rules = (await (await fetch(`${base}/api/permissions`, { headers: h })).json()) as { id: string; rule: string }[];
    assert.deepEqual(rules.map((x) => x.rule), ['Bash(rm -rf build)']);
    assert.equal((await post(`/api/permissions/${r.ruleId}/remove`)).status, 200);
    assert.equal((await post(`/api/permissions/${r.ruleId}/restore`)).status, 204);
    assert.equal((await post(`/api/permissions/00000000-0000-4000-8000-000000000000/restore`)).status, 404);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('outside sessions over HTTP: listed, read-only chat, adopt when no process runs it, refuse while busy, give back', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const claude = join(dir, 'claude');
  const proj = join(claude, 'projects', '-work');
  await mkdir(proj, { recursive: true });
  await mkdir(join(claude, 'sessions'), { recursive: true });
  const { writeFile } = await import('node:fs/promises');
  const L = (o: Record<string, unknown>) => JSON.stringify(o);
  const ideId = '1d1d1d1d-0000-4000-8000-000000000001';
  const busyId = '1d1d1d1d-0000-4000-8000-000000000002';
  await writeFile(join(proj, `${ideId}.jsonl`), [L({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'claude-vscode', origin: { kind: 'human' }, message: { role: 'user', content: 'Arregla el carrito' } }), L({ type: 'assistant', uuid: 'a', parentUuid: 'u', cwd: work, message: { id: 'm', role: 'assistant', content: [{ type: 'text', text: 'Arreglado' }] } })].join('\n') + '\n');
  await writeFile(join(proj, `${busyId}.jsonl`), L({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, entrypoint: 'cli', message: { role: 'user', content: 'Trabajando' } }) + '\n');
  await writeFile(join(claude, 'sessions', `${process.pid}.json`), L({ pid: process.pid, sessionId: busyId, cwd: work, status: 'busy', startedAt: Date.now() }));
  // A quiet transcript (minutes old): adopting also waits for that.
  const { utimes } = await import('node:fs/promises');
  const old = new Date(Date.now() - 60_000);
  await utimes(join(proj, `${ideId}.jsonl`), old, old);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const list = (await (await fetch(`${base}/api/external`, { headers: h })).json()) as { id: string; status: string }[];
    assert.deepEqual(list.map((x) => [x.id, x.status]).sort(), [[busyId, 'busy'], [ideId, 'stopped']].sort());
    const one = (await (await fetch(`${base}/api/external/${ideId}`, { headers: h })).json()) as { items: { kind: string }[] };
    assert.deepEqual(one.items.map((i) => i.kind), ['user', 'assistant']);
    // «Archivar»: out of the lists, its page still says so, sessions.json keeps it, Deshacer brings it back.
    const archived = (await (await post(`/api/external/${ideId}/archive`)).json()) as { archivedAt: number };
    assert.ok(archived.archivedAt > 0);
    assert.equal(((await (await fetch(`${base}/api/external`, { headers: h })).json()) as { id: string }[]).some((x) => x.id === ideId), false, 'out of the outside lists');
    const kept = (await (await fetch(`${base}/api/external/${ideId}`, { headers: h })).json()) as { view: { archived?: boolean } };
    assert.equal(kept.view.archived, true, 'its own page still opens it');
    const { readFile: readSaved } = await import('node:fs/promises');
    const arch = JSON.parse(await readSaved(join(dir, 'home', 'sessions.json'), 'utf8')) as { outsideArchived: Record<string, unknown> };
    assert.ok(arch.outsideArchived[ideId], 'sessions.json keeps what Battuta adds to an outside one (spec 4)');
    assert.equal((await post(`/api/external/${ideId}/unarchive`)).status, 200);
    assert.equal(((await (await fetch(`${base}/api/external`, { headers: h })).json()) as { id: string }[]).some((x) => x.id === ideId), true, 'Deshacer: back in the lists');
    assert.equal(((await (await fetch(`${base}/api/external/${ideId}`, { headers: h })).json()) as { view: { archived?: boolean } }).view.archived, undefined);
    assert.equal((await post(`/api/external/${busyId}/adopt`)).status, 409, 'busy: not now');
    const adopted = (await (await post(`/api/external/${ideId}/adopt`)).json()) as { result: string };
    assert.equal(adopted.result, 'adopted');
    const mine = (await (await fetch(`${base}/api/sessions`, { headers: h })).json()) as { id: string; origin: string; state: string }[];
    assert.deepEqual(mine.map((s) => [s.id, s.origin, s.state]), [[ideId, 'adopted', 'dormant']]);
    assert.equal(((await (await fetch(`${base}/api/external`, { headers: h })).json()) as { id: string }[]).some((x) => x.id === ideId), false, 'no longer outside');
    await post(`/api/sessions/${ideId}/messages`, { text: 'sigue', mode: 'now' });
    await until(() => engine.sessions.length === 1, 'the resumed process');
    assert.equal(engine.sessions[0]!.opts.resume, true);
    assert.equal(engine.sessions[0]!.opts.sessionId, ideId);
    const back = (await (await post(`/api/sessions/${ideId}/release`)).json()) as { command: string };
    assert.equal(back.command, `claude --resume ${ideId}`);
    assert.ok(engine.sessions[0]!.calls.includes('close'));
  } finally {
    await app.close();
    await cleanup();
  }
});

test('«Llevar a la terminal» over HTTP: a Battuta session goes outside, listed with the human ones, and comes back', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const claude = join(dir, 'claude');
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: claude, PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  const base = `http://127.0.0.1:${app.port}`;
  try {
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const get = async <T>(path: string) => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const { id } = (await (await post('/api/sessions', { cwd: work, text: 'hola', permissionMode: 'default' })).json()) as { id: string };
    const { id: busy } = (await (await post('/api/sessions', { cwd: work, text: 'hold on', permissionMode: 'default' })).json()) as { id: string };
    await until(() => app.sessions.view(id)?.summary.state === 'idle' && app.sessions.view(busy)?.summary.state === 'running', 'one done, one working');
    await post(`/api/sessions/${id}/rename`, { name: 'revisar-enlaces' });
    // Its conversation, as Claude Code writes it for an SDK session (the fake engine writes none).
    const { writeFile, utimes } = await import('node:fs/promises');
    const proj = join(claude, 'projects', work.replace(/[^A-Za-z0-9]/g, '-'));
    await mkdir(proj, { recursive: true });
    const file = join(proj, `${id}.jsonl`);
    await writeFile(file, JSON.stringify({ type: 'user', uuid: 'u', parentUuid: null, cwd: work, sessionId: id, entrypoint: 'sdk-ts', message: { role: 'user', content: 'hola' } }) + '\n');
    const old = new Date(Date.now() - 60_000);
    await utimes(file, old, old);
    const mine = await get<{ id: string; handOff: string }[]>('/api/sessions');
    assert.equal(mine.find((s) => s.id === id)!.handOff, 'terminal');

    const refused = await post(`/api/sessions/${busy}/release`);
    assert.equal(refused.status, 409, 'working: not now');
    assert.equal(((await refused.json()) as { error: string }).error, 'busy');
    // The two start at once: told apart by their session id, not by which one started first.
    const proc = (sid: string) => engine.sessions.find((x) => x.opts.sessionId === sid)!;
    assert.equal(proc(busy).calls.includes('close'), false, 'nothing of it was closed');

    const out = (await (await post(`/api/sessions/${id}/release`)).json()) as { command: string };
    assert.equal(out.command, `claude --resume ${id}`);
    assert.ok(proc(id).calls.includes('close'), 'Battuta’s process is closed');
    assert.equal((await get<{ id: string }[]>('/api/sessions')).some((s) => s.id === id), false);
    const v = await get<{ view: { name: string; cwd: string; automatic: boolean; handedOut: boolean; status: string; provider: string | null } }>(`/api/external/${id}`);
    assert.deepEqual([v.view.name, v.view.cwd, v.view.automatic, v.view.handedOut, v.view.status, v.view.provider], ['revisar-enlaces', work, false, true, 'stopped', null]);
    const listed = (await get<{ id: string; automatic: boolean }[]>('/api/external')).find((x) => x.id === id);
    assert.equal(listed?.automatic, false, 'with the human outside sessions, not in «Automáticas»');

    // «Borrar…» on it once stopped: forgotten while in the trash, «De Battuta» again once restored.
    await mkdir(join(claude, 'sessions'), { recursive: true });
    const removed = (await (await post(`/api/external/${id}/remove`)).json()) as { trashId: string };
    assert.ok(removed.trashId);
    const { readFile } = await import('node:fs/promises');
    const saved = JSON.parse(await readFile(join(dir, 'home', 'sessions.json'), 'utf8')) as { handedOut: Record<string, unknown> };
    assert.equal(saved.handedOut[id], undefined, 'no longer remembered while in the trash');
    assert.equal((await post(`/api/trash/${removed.trashId}/restore`)).status, 200);
    const restored = await get<{ view: { name: string; handedOut: boolean } }>(`/api/external/${id}`);
    assert.deepEqual([restored.view.name, restored.view.handedOut], ['revisar-enlaces', true]);

    // «Seguir en Battuta» brings it back, with the same id and name.
    assert.equal(((await (await post(`/api/external/${id}/adopt`)).json()) as { result: string }).result, 'adopted');
    const again = (await get<{ id: string; name: string; origin: string; handOff: string }[]>('/api/sessions')).find((s) => s.id === id)!;
    assert.deepEqual([again.name, again.origin, again.handOff], ['revisar-enlaces', 'battuta', 'terminal'], 'back as it was here');
    // Closed: refused too (it is reopened first).
    await post(`/api/sessions/${id}/close`);
    const closed = await post(`/api/sessions/${id}/release`);
    assert.equal(closed.status, 409);
    assert.equal(((await closed.json()) as { error: string }).error, 'closed');
  } finally {
    await app.close();
    await cleanup();
  }
});
