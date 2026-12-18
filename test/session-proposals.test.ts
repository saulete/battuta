import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SessionProposals, ProposalStoreError, proposeSessionTool } from '../src/core/session-proposals.ts';
import { applyChat, type ChatInput, type ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** propose_session (spec 6): a session proposes another that answers to it; the user launches it or not. */
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const store = () => { let n = 0; return new SessionProposals({ newId: () => `p${++n}`, now: () => 1 }); };

test('the store: checks the proposal, keeps the newest 20 per session, and one launch per proposal', async () => {
  const s = store();
  assert.equal(s.propose('a', '/p', { prompt: '   ' }), 'empty-prompt');
  assert.equal(s.propose('a', '/p', { prompt: 3 }), 'invalid');
  assert.equal(s.propose('a', '/p', { prompt: 'x', where: 'elsewhere' }), 'invalid');
  const p = s.propose('a', '/p', { prompt: '  Revisa los tests  ', name: '  revisar   tests ', where: 'worktree', why: ' porque sí ' });
  assert.ok(typeof p !== 'string');
  assert.deepEqual(p.draft, { prompt: 'Revisa los tests', name: 'revisar tests', where: 'worktree', why: 'porque sí' });
  for (let i = 0; i < 25; i++) s.propose('a', '/p', { prompt: `n${i}` });
  s.propose('b', '/p', { prompt: 'other session' });
  assert.equal(s.list().filter((x) => x.sessionId === 'a').length, 20);
  assert.equal(s.proposal(p.id), null, 'the oldest went');
  // A launch that fails leaves it waiting; one that works takes it; a second click finds nothing.
  const last = s.list().find((x) => x.sessionId === 'b')!;
  await assert.rejects(s.accept(last.id, async () => { throw new Error('boom'); }), /boom/);
  assert.ok(s.proposal(last.id));
  let launches = 0;
  const [one, two] = await Promise.allSettled([s.accept(last.id, async () => { launches++; await sleep(5); return 'new'; }), s.accept(last.id, async () => { launches++; return 'again'; })]);
  assert.equal(one.status, 'fulfilled');
  assert.equal(two.status, 'rejected');
  assert.equal(launches, 1);
  assert.equal(s.proposal(last.id), null);
  assert.throws(() => s.discard('nope'), /not-found/);
});

test('the store: a discard during a launch that then fails keeps it out; a deleted proposer takes its own', async () => {
  const s = store();
  let changes = 0;
  s.onChange(() => changes++);
  const p = s.propose('a', '/p', { prompt: 'uno' }) as { id: string };
  s.propose('a', '/p', { prompt: 'dos' });
  s.propose('b', '/p', { prompt: 'tres' });
  let fail!: (e: Error) => void;
  const launching = s.accept(p.id, () => new Promise((_, reject) => { fail = reject; }));
  assert.throws(() => s.discard(p.id), /not-found/, 'it is being launched');
  fail(new Error('boom'));
  await assert.rejects(launching, /boom/);
  assert.equal(s.proposal(p.id), null, 'discarded meanwhile: it does not come back');
  const before = changes;
  s.dropForSession('a');
  assert.deepEqual(s.list().map((x) => x.sessionId), ['b']);
  assert.equal(changes, before + 1);
  s.dropForSession('nobody');
  assert.equal(changes, before + 1, 'nothing changed, nothing published');
});

test('what is kept on disk, and brought back with its id and date through the same checks as a proposal', () => {
  const s = store();
  const p = s.propose('a', '/p', { prompt: 'Revisa los tests', name: 'revisar', where: 'worktree', why: 'en paralelo', model: 'claude/opus' });
  assert.ok(typeof p !== 'string');
  assert.deepEqual(s.stored(), [{ kind: 'session', id: p.id, sessionId: 'a', projectPath: '/p', createdAt: 1, draft: p.draft }]);
  const again = store();
  const n = again.restore([
    { kind: 'session', id: 'kept', sessionId: 'a', projectPath: '/p', createdAt: 7, draft: { prompt: '  Revisa  ', name: 'revisar', model: 'claude/opus' } },
    // What a session could not have proposed is not brought back.
    { kind: 'session', id: 'empty', sessionId: 'a', projectPath: '/p', createdAt: 7, draft: { prompt: '   ' } },
    { kind: 'session', id: 'bad-model', sessionId: 'a', projectPath: '/p', createdAt: 7, draft: { prompt: 'x', model: 'no model at all' } },
    { kind: 'session', id: 'odd', sessionId: 'a', projectPath: '/p', createdAt: 7, draft: { prompt: 'x', where: 'elsewhere' } },
  ]);
  assert.equal(n, 1);
  assert.deepEqual(again.list(), [{ id: 'kept', sessionId: 'a', projectPath: '/p', createdAt: 7, draft: { prompt: 'Revisa', name: 'revisar', model: 'claude/opus' } }]);
  // One already waiting with that id is not doubled.
  assert.equal(again.restore([{ kind: 'session', id: 'kept', sessionId: 'a', projectPath: '/p', createdAt: 7, draft: { prompt: 'otra' } }]), 0);
  assert.equal(again.list().length, 1);
});

test('taken for «Lanzar», it is off the disk at once; a launch that fails puts it back', async () => {
  const s = store();
  const p = s.propose('a', '/p', { prompt: 'x' });
  assert.ok(typeof p !== 'string');
  const seen: number[] = [];
  // What goes to disk (the page's list is published as before).
  s.onStored(() => seen.push(s.stored().length));
  let during = -1;
  await assert.rejects(s.accept(p.id, async () => { during = s.stored().length; throw new Error('boom'); }), /boom/);
  assert.equal(during, 0, 'not on disk while it is launched');
  assert.deepEqual(seen, [0, 1], 'written when taken, and when it came back');
  assert.equal(s.stored().length, 1);
  seen.length = 0;
  await s.accept(p.id, async () => 'made');
  assert.deepEqual(seen, [0], 'one write: taken, and it stays out');
});

test('the order is fixed: the write that takes it off the disk ends before the launch starts; one that fails launches nothing', async () => {
  const log: string[] = [];
  let fail = true;
  let n = 0;
  const s = new SessionProposals({
    newId: () => `p${++n}`, now: () => 1,
    persist: async () => { log.push('write starts'); await sleep(5); if (fail) { log.push('write fails'); throw new Error('EACCES'); } log.push('write done'); },
  });
  const p = s.propose('a', '/p', { prompt: 'x' });
  assert.ok(typeof p !== 'string');
  await assert.rejects(s.accept(p.id, async () => { log.push('launch'); return 'made'; }), ProposalStoreError);
  assert.deepEqual(log, ['write starts', 'write fails'], 'nothing launched');
  assert.ok(s.proposal(p.id), 'it still waits');
  fail = false;
  log.length = 0;
  await s.accept(p.id, async () => { log.push('launch'); return 'made'; });
  assert.deepEqual(log, ['write starts', 'write done', 'launch']);
  assert.equal(s.proposal(p.id), null);
});

test('the tool: only an open Battuta session proposes; its card goes in its own chat', async () => {
  const s = store();
  const notes: { id: string; input: ChatInput }[] = [];
  const note = (id: string, input: ChatInput) => notes.push({ id, input });
  const routine = proposeSessionTool(s, 'run', () => ({ projectPath: '/p', open: true, routine: true }), note);
  const refused = (await routine.run({ prompt: 'x' })) as { text: string; isError: boolean };
  assert.equal(refused.isError, true);
  assert.match(refused.text, /Only an open session of Battuta/);
  const closed = proposeSessionTool(s, 'c', () => ({ projectPath: '/p', open: false, routine: false }), note);
  assert.equal(((await closed.run({ prompt: 'x' })) as { isError: boolean }).isError, true);
  const tool = proposeSessionTool(s, 'coord', () => ({ projectPath: '/p', open: true, routine: false }), note);
  assert.match(((await tool.run({ prompt: '' })) as { text: string }).text, /`prompt` is empty/);
  const ok = await tool.run({ prompt: 'Escribe las pruebas', name: 'pruebas' });
  assert.equal(typeof ok, 'string');
  assert.equal(notes.length, 1);
  assert.equal(notes[0]!.id, 'coord');
  assert.equal(s.list()[0]!.projectPath, '/p');
  // The chat: waiting, then launched with the new session's id.
  let items: ChatItem[] = applyChat([], notes[0]!.input);
  items = applyChat(items, { type: 'session-proposal-done', id: s.list()[0]!.id, outcome: 'launched', sessionId: 'new-1' });
  assert.deepEqual(items.map((i) => i.kind === 'session-proposal' && [i.status, i.sessionId]), [['launched', 'new-1']]);
});

test('Lanzar makes a session of the project that answers to the proposer; Descartar and a closed proposer', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH }, port: 0, webRoot: dir, engine });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const master = { 'x-battuta-token': app.token, 'content-type': 'application/json' };
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: master, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown, headers: Record<string, string> = h) => fetch(`${base}${path}`, { method: 'POST', headers, body: JSON.stringify(body) });
    type V = { summary: { state: string; status: string; parentId: string | null; origin: string; projectPath: string; name: string }; items: ChatItem[] };
    const get = async (id: string) => (await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as V;
    const list = async () => (await (await fetch(`${base}/api/session-proposals`, { headers: h })).json()) as { id: string; sessionId: string }[];
    const { id: coord } = (await (await post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
    await until(async () => (await get(coord)).summary.state === 'idle', 'coordinator idle');
    // The coordinator's process calls Battuta's tool, as the SDK would.
    const tool = engine.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!.find((t) => t.name === 'propose_session')!;
    assert.equal(typeof (await tool.run({ prompt: 'Escribe las pruebas del carrito', name: 'pruebas-carrito' })), 'string');
    const [p] = await list();
    assert.equal(p!.sessionId, coord);
    assert.equal((await get(coord)).items.filter((i) => i.kind === 'session-proposal').length, 1);
    // A bad body, then «Lanzar».
    assert.equal((await post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'nope' })).status, 400);
    const r = await post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'default' });
    assert.equal(r.status, 201);
    const { sessionId } = (await r.json()) as { sessionId: string };
    const made = (await get(sessionId)).summary;
    assert.deepEqual([made.parentId, made.origin, made.projectPath, made.name], [coord, 'child', (await get(coord)).summary.projectPath, 'pruebas-carrito']);
    const card = (await get(coord)).items.find((i) => i.kind === 'session-proposal') as Extract<ChatItem, { kind: 'session-proposal' }>;
    assert.deepEqual([card.status, card.sessionId], ['launched', sessionId]);
    assert.deepEqual(await list(), []);
    assert.equal((await post(`/api/session-proposals/${p!.id}/accept`, { permissionMode: 'default' })).status, 404, 'one launch per proposal');
    // «Descartar».
    await tool.run({ prompt: 'otra' });
    const [q] = await list();
    assert.equal((await post(`/api/session-proposals/${q!.id}/discard`, {})).status, 204);
    assert.equal(((await get(coord)).items.filter((i) => i.kind === 'session-proposal').at(-1) as { status: string }).status, 'discarded');
    // A closed proposer: nothing is launched and it keeps waiting, for when it is reopened.
    await tool.run({ prompt: 'una más' });
    const [w] = await list();
    await until(async () => (await get(coord)).summary.state === 'idle', 'coordinator idle again');
    assert.equal((await post(`/api/sessions/${coord}/close`, {})).status < 300, true);
    await until(async () => (await get(coord)).summary.status === 'closed', 'closed');
    const refused = await post(`/api/session-proposals/${w!.id}/accept`, { permissionMode: 'default' });
    assert.deepEqual([refused.status, ((await refused.json()) as { error: string }).error], [409, 'coordinator-closed']);
    assert.equal((await list()).length, 1);
  } finally {
    await app.close();
    await cleanup();
  }
});
