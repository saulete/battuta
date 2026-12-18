import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A session opened without a first message (spec 6, «Editar» of a routine, recipe or skill with no
 * session of its own): nothing starts and nothing is spent; the first message starts a new
 * conversation (never a resume of one that does not exist), also after a restart.
 */
async function manager(dir: string, engine: FakeEngine) {
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  return new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-00000000000${++n}`, t: makeT('es'),
  });
}

test('a waiting Claude Code session keeps its «Cambiar X» row across a restart, and loses it once started', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const a = await manager(dir, new FakeEngine());
    await a.load();
    const id = await a.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Cambio de «informe»' });
    a.noteChangeRow(id, 'Cambiar «informe»');
    await a.flush();
    await a.shutdown(0);
    const second = new FakeEngine();
    const b = await manager(dir, second);
    await b.load();
    const rows = (await b.viewWithHistory(id))!.items.filter((i) => i.kind === 'user');
    assert.deepEqual(rows.map((i) => (i as { text?: string }).text), ['Cambiar «informe»'], 'the row is still there');
    await b.send(id, 'empieza', 'now');
    await until(async () => { await b.flush(); return JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8')).sessions[0].waitingRow === undefined; }, 'gone once started');
    await b.shutdown(0);
  } finally { await cleanup(); }
});

test('a waiting session with nothing of the person\'s goes whole; one with something typed or queued stays', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const m = await manager(dir, new FakeEngine());
    await m.load();
    const empty = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Vacía' });
    assert.equal(await m.dropWaiting(empty), true);
    assert.equal(m.view(empty), null, 'gone, not to the trash');
    const started = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Con mensaje' });
    await m.send(started, 'hola', 'now');
    assert.equal(await m.dropWaiting(started), false, 'a message of the person\'s keeps it');
    assert.ok(m.view(started));
    await m.shutdown(0);
  } finally { await cleanup(); }
});

test('a waiting session whose assistant fails to start keeps the person\'s attempt and the error: never removed as empty', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const engine = new FakeEngine();
    engine.launchFails = true;
    const m = await manager(dir, engine);
    await m.load();
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Cambio de «informe»' });
    m.noteChangeRow(id, 'Cambiar «informe»');
    await m.send(id, 'que corra los lunes', 'now').catch(() => {});
    await until(() => m.view(id)?.summary.status === 'closed', 'closed by the failed start');
    assert.equal(await m.dropWaiting(id), false, 'kept');
    const v = await m.viewWithHistory(id);
    assert.ok(v, 'still there');
    assert.ok(v.items.some((i) => i.kind === 'notice' && (i.notice === 'error' || i.notice === 'startup')), `with the error that says why: ${JSON.stringify(v.items)}`);
    await m.flush();
    assert.equal(JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8')).sessions[0].tried, true, 'marked on disk, for after a restart');
    await m.shutdown(0);
  } finally { await cleanup(); }
});

test('a waiting session whose process ends before its first answer is never removed as empty', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const engine = new FakeEngine();
    const m = await manager(dir, engine);
    await m.load();
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Cambio de «informe»' });
    engine.launchDelayMs = 50;
    void m.send(id, 'que corra los lunes', 'now').catch(() => {});
    await until(() => engine.sessions.length > 0, 'launched');
    engine.sessions[0]!.emit({ type: 'closed', reason: 'error' } as never);
    await until(() => m.view(id)?.summary.status !== 'open' || m.view(id)?.summary.state !== 'running', 'ended');
    assert.equal(await m.dropWaiting(id, { waitMs: 2000 }), false, 'kept');
    assert.ok(m.view(id), 'still there');
    await m.shutdown(0);
  } finally { await cleanup(); }
});

test('a waiting OpenCode session starts nothing until its first message, and keeps its row in Battuta\'s record', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const engine = new FakeEngine();
    const m = await manager(dir, engine);
    await m.load();
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', assistant: 'opencode', name: 'Cambio' });
    m.noteChangeRow(id, 'Cambiar «resumen»');
    assert.equal(m.view(id)?.summary.assistant, 'opencode');
    assert.equal(engine.sessions.length, 0, 'nothing started');
    assert.ok((await m.viewWithHistory(id))!.items.some((i) => i.kind === 'user' && (i as { text?: string }).text === 'Cambiar «resumen»'));
    await m.shutdown(0);
  } finally { await cleanup(); }
});

test('a waiting session opens with no assistant ready: nothing starts until there is one', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const engine = new FakeEngine();
    const rules = new PermissionRules(dir);
    await rules.load();
    const m = new SessionManager({
      engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
      publish: () => {}, newId: () => '00000000-0000-4000-8000-0000000000aa', t: makeT('es'), assistantOn: () => false,
    });
    await m.load();
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Cambio' });
    assert.equal(m.view(id)?.summary.status, 'open');
    assert.equal(engine.sessions.length, 0);
    await m.shutdown(0);
  } finally { await cleanup(); }
});

test('a waiting session starts nothing; its first message starts a new conversation, also after a restart', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const first = new FakeEngine();
    const a = await manager(dir, first);
    await a.load();
    const id = await a.createWaiting({ cwd: dir, permissionMode: 'default', name: 'Cambio de «informe»' });
    assert.equal(first.sessions.length, 0, 'nothing started');
    assert.equal(a.view(id)?.summary.status, 'open');
    assert.equal(a.view(id)?.summary.name, 'Cambio de «informe»');
    await a.flush();
    assert.equal(JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8')).sessions[0].unstarted, true, 'kept as waiting');
    await a.shutdown(0);

    // After a restart it still waits; the first message starts it fresh.
    const second = new FakeEngine();
    const b = await manager(dir, second);
    await b.load();
    assert.equal(second.sessions.length, 0, 'a restart starts nothing');
    await b.send(id, 'empieza', 'now');
    await until(() => second.sessions.some((s) => s.opts.sessionId === id && s.received.includes('empieza')));
    assert.equal(second.sessions.find((s) => s.opts.sessionId === id)!.opts.resume, false, 'a new conversation, not a resume');
    await until(async () => { await b.flush(); return JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8')).sessions[0].unstarted === undefined; }, 'no longer waiting once started');
    await b.shutdown(0);
  } finally { await cleanup(); }
});

test('a waiting session takes the model a new session would: the assistant\'s default from Ajustes (OpenCode never starts without one)', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const rules = new PermissionRules(dir);
    await rules.load();
    const asked: unknown[] = [];
    const m = new SessionManager({
      engine: new FakeEngine(), home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
      publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000001', t: makeT('es'),
      resolveLaunch: (piece) => {
        asked.push(piece);
        return { level: 'normal', source: 'level', model: 'opencode-go/deepseek-v4.1-flash', effort: null, ultracode: false, reservations: ['opencode-go/otro'], skipped: [], usedReservation: false, explicit: false };
      },
    });
    await m.load();
    const id = await m.createWaiting({ cwd: dir, permissionMode: 'default', assistant: 'opencode', name: 'Arreglar «captación»' });
    assert.equal((asked[0] as { type: string; assistant: string }).type, 'session');
    assert.equal((asked[0] as { assistant: string }).assistant, 'opencode');
    await m.flush();
    const saved = JSON.parse(await readFile(join(dir, 'sessions.json'), 'utf8')).sessions[0];
    assert.equal(saved.model, 'opencode-go/deepseek-v4.1-flash', 'the model it will start with');
    assert.deepEqual(saved.modelChain, ['opencode-go/otro'], 'and its reserves');
    await m.shutdown(0);
  } finally { await cleanup(); }
});
