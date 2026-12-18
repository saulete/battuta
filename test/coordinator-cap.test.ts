import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { CoordinatorCap } from '../src/core/coordinator-cap.ts';
import { sendToSessionTool } from '../src/core/coordinator-tools.ts';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { createApp } from '../src/wiring.ts';
import { waitingForSeguir } from '../web/src/coordinator-cap.ts';
import type { SessionSummary } from '../src/shared/api.ts';
import type { SendResult } from '../src/core/sessions.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/** The coordinator's messages, its cap, «Seguir» and the copies (spec 6). */
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

test('the cap: counts up to the max, says when it is reached, starts again; copies are cut and go once', () => {
  let max = 3;
  const cap = new CoordinatorCap(() => max);
  let changes = 0;
  cap.onChange(() => changes++);
  assert.equal(cap.spend('c'), true);
  assert.equal(cap.spend('c'), true);
  assert.equal(cap.spend('c'), true);
  assert.equal(cap.spend('c'), false, 'at the cap nothing is spent');
  assert.deepEqual(cap.view(), { c: { sent: 3, max: 3, reached: true } });
  max = 5;
  assert.equal(cap.reached('c'), false, 'a higher cap in Ajustes lets it go on');
  cap.reset('c');
  assert.deepEqual(cap.view(), {});
  assert.equal(changes, 4);
  cap.copy('c', 'k1', 'uno', 'x'.repeat(5_000));
  cap.copy('c', 'k2', 'dos', 'hola');
  const got = cap.takeCopies('c', (id) => id === 'k1');
  assert.deepEqual(got.map((x) => x.name), ['uno'], 'one no longer answering takes its copy away');
  assert.equal(got[0]!.text.length, 2_001);
  assert.deepEqual(cap.takeCopies('c'), [], 'each copy goes once');
  for (let i = 0; i < 15; i++) cap.copy('c', 'k1', 'uno', `m${i}`);
  assert.deepEqual(cap.takeCopies('c').map((x) => x.text), ['m5', 'm6', 'm7', 'm8', 'm9', 'm10', 'm11', 'm12', 'm13', 'm14']);
  cap.copy('c', 'k1', 'uno', 'a');
  cap.forget('k1');
  assert.deepEqual(cap.takeCopies('c'), [], 'a deleted child takes its copies');
});

const row = (id: string, extra: Partial<SessionSummary> = {}) => ({ id, name: id, status: 'open', origin: 'battuta', state: 'idle', parentId: null, alsoOutside: false, queue: [], ...extra }) as unknown as SessionSummary;

test('send_to_session: only to an open session that answers to it, refused at the cap, never queued unseen', async () => {
  const cap = new CoordinatorCap(() => 2);
  let all: SessionSummary[] = [row('coord')];
  const sent: [string, string, string, string][] = [];
  let copies = [{ name: 'hija', text: 'hazlo en inglés' }];
  const tool = sendToSessionTool({
    me: () => all.find((x) => x.id === 'coord') ?? null, list: () => all,
    send: async (id, text, from, when) => { sent.push([id, text, from, when]); }, cap, takeCopies: () => { const c = copies; copies = []; return c; },
  });
  assert.match(String(await tool.run({ to: 'x', text: 'y' })), /No session answers to you, so nothing was sent/);
  all = [row('coord'), row('hija', { parentId: 'coord' }), row('otra', { parentId: 'coord', state: 'running' }), row('d1', { parentId: 'coord', name: 'doble' } as Partial<SessionSummary>), row('d2', { parentId: 'coord', name: 'doble' } as Partial<SessionSummary>), row('fuera', { parentId: 'coord', alsoOutside: true }), row('ajena', { parentId: 'x' }), row('cerrada', { parentId: 'coord', status: 'closed' } as Partial<SessionSummary>)];
  assert.match(String(await tool.run({})), /Sessions that answer to you:\n- «hija» \(hija\): idle\n- «otra» \(otra\): working\n[\s\S]*- «fuera» \(fuera\): open outside Battuta/);
  assert.doesNotMatch(String(await tool.run({})), /ajena|cerrada/);
  assert.match((await tool.run({ to: 'ajena', text: 'y' }) as { text: string }).text, /No open session answering to you is «ajena»/);
  assert.match((await tool.run({ to: 'doble', text: 'y' }) as { text: string }).text, /More than one session/);
  assert.match((await tool.run({ to: 'fuera', text: 'y' }) as { text: string }).text, /open outside Battuta/);
  assert.equal(sent.length, 0);
  const ok = String(await tool.run({ to: 'hija', text: 'Revisa el README' }));
  assert.match(ok, /Sent to «hija» \(now\)\. 1 of 2 messages left/);
  assert.match(ok, /Meanwhile the user wrote to the sessions that answer to you:\n- To «hija»: hazlo en inglés/);
  assert.deepEqual(sent[0], ['hija', 'Revisa el README', 'coord', 'after'], '«Al acabar» unless asked otherwise');
  assert.match(String(await tool.run({ to: 'otra', text: 'Y tú los tests' })), /\(after its turn\)\. 0 of 2/);
  const refused = await tool.run({ to: 'hija', text: 'otra más' }) as { text: string; isError: boolean };
  assert.equal(refused.isError, true);
  assert.match(refused.text, /The cap is reached: 2 messages .* Nothing was sent\. It waits for the user/);
  assert.equal(sent.length, 2, 'nothing sent at the cap');
  // A send that fails gives the message back to the count.
  const cap2 = new CoordinatorCap(() => 1);
  const failing = sendToSessionTool({ me: () => all[0]!, list: () => all, send: async () => { throw new Error('orphan'); }, cap: cap2, takeCopies: () => [] });
  const r = await failing.run({ to: 'hija', text: 'x' }) as { text: string; isError: boolean };
  assert.equal(r.isError, true);
  assert.match(r.text, /could not take it \(orphan\)/);
  assert.deepEqual(cap2.view(), {}, 'nothing spent');
});

test('send_to_session listing notes a daughter with no news or failing tools', async () => {
  const cap = new CoordinatorCap(() => 10);
  const at = 1_000_000;
  const all = [
    row('coord'),
    row('quiet', { parentId: 'coord', state: 'running', quietSince: at }),
    row('failing', { parentId: 'coord', state: 'running', failStreak: 3 }),
  ];
  const tool = sendToSessionTool({
    me: () => all[0]!, list: () => all, now: () => at + 12 * 60_000,
    send: async () => {}, cap, takeCopies: () => [],
  });
  const out = String(await tool.run({}));
  assert.match(out, /- «quiet» \(quiet\): working; no news for 12 min/);
  assert.match(out, /- «failing» \(failing\): working; failing: 3 tool errors in a row/);
  assert.doesNotMatch(out, /«coord» \(coord\): idle; no news|«coord» \(coord\): idle; failing/);
});

test('send_to_session with `when: "now"`: asked of Battuta, and said as it went (into its turn, or why it waits)', async () => {
  const cap = new CoordinatorCap(() => 10);
  const all: SessionSummary[] = [row('coord'), row('hija', { parentId: 'coord', state: 'running' })];
  const whens: string[] = [];
  let next: SendResult = {};
  const tool = sendToSessionTool({
    me: () => all[0]!, list: () => all, cap, takeCopies: () => [],
    send: async (_id, _text, _from, when) => { whens.push(when); return next; },
  });
  assert.match(tool.description, /`when`/);
  const bad = await tool.run({ to: 'hija', text: 'x', when: 'luego' }) as { text: string; isError: boolean };
  assert.equal(bad.isError, true);
  assert.equal(whens.length, 0);
  next = { peerNow: 'joined' };
  assert.match(String(await tool.run({ to: 'hija', text: 'Para', when: 'now' })), /Sent to «hija» \(now, into its running turn\)\. 9 of 10/);
  assert.deepEqual(whens, ['now']);
  const waits: [NonNullable<SendResult['peerNow']>, RegExp][] = [
    ['pending', /\(after its turn: it waits for the user to answer a request, which only the user answers\)/],
    ['once', /\(after its turn: one «now» already went into this stretch of its work\)/],
    ['stopped', /\(held: the user stopped it; it goes when the user decides\)/],
    ['limit', /\(held by the plan limit; it goes by itself when the limit ends\)/],
    ['closing', /\(waits: Battuta is getting ready to restart; it goes if the restart is cancelled, or with the next message it gets after the restart\)/],
  ];
  for (const [peerNow, said] of waits) {
    next = { peerNow };
    assert.match(String(await tool.run({ to: 'hija', text: 'Para', when: 'now' })), said);
  }
  assert.equal(cap.view().coord!.sent, 6, 'each one counts for the cap');
});

async function manager(dir: string, engine: FakeEngine, cap: CoordinatorCap, rules: PermissionRules, start = 0) {
  let n = start;
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000002${String(++n).padStart(2, '0')}`, t: makeT('es'),
    coordination: { spend: (id) => cap.spend(id), takeCopies: (id) => cap.takeCopies(id) },
  });
  await mgr.load();
  return mgr;
}

test('Battuta\'s forwarding counts too: at the cap an answer is held «cap» in her queue, through a restart, until «Seguir»', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const rules = new PermissionRules(dir);
  await rules.load();
  const cap = new CoordinatorCap(() => 2);
  let mgr = await manager(dir, engine, cap, rules);
  try {
    const coord = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'coordina' });
    await settle(20);
    const child = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'trabaja', parentId: coord });
    await settle(30);
    const told = () => engine.sessions.flatMap((x) => x.received).filter((m) => m.startsWith('La sesión «trabaja»'));
    assert.equal(told().length, 1, 'the first answer went');
    await mgr.send(child, 'otra', 'now');
    await settle(30);
    assert.equal(told().length, 2);
    await mgr.send(child, 'y otra', 'now');
    await settle(30);
    assert.equal(told().length, 2, 'the third waits: the cap is 2');
    let q = mgr.view(coord)!.summary.queue;
    assert.deepEqual(q.map((x) => [x.held, x.heldBy]), [[true, 'cap']]);
    assert.match(q[0]!.text, /^La sesión «trabaja» \(que te responde\) ha terminado:/);
    // A Stop with something of the user's waiting «Al acabar»: that one is held «stop», the cap's stays «cap».
    await mgr.send(coord, 'hold this', 'now');
    await settle(20);
    await mgr.send(coord, 'luego esto', 'after');
    await mgr.interrupt(coord);
    await settle(30);
    q = mgr.view(coord)!.summary.queue;
    assert.deepEqual(q.map((x) => [x.held, x.heldBy === 'cap']).sort(), [[true, false], [true, true]], 'both held, and Stop never takes the cap\'s hold');
    await mgr.discardQueued(coord, q.find((x) => x.heldBy !== 'cap')!.id);
    // A restart: the counter starts at zero, the held answer stays held, and the card still shows.
    await settle(30);
    await mgr.flush();
    const before = engine.sessions.length;
    const cap2 = new CoordinatorCap(() => 2);
    mgr = await manager(dir, engine, cap2, rules, 50);
    q = mgr.view(coord)!.summary.queue;
    assert.deepEqual(q.map((x) => [x.held, x.heldBy]), [[true, 'cap']], 'kept on disk, still held');
    assert.deepEqual(waitingForSeguir(mgr.list(), cap2.view()).map((w) => [w.s.id, w.held]), [[coord, 1]], 'Te toca still shows «Seguir»');
    cap2.reset(coord);
    assert.equal(mgr.view(coord)!.summary.queue.length, 1, 'a reset counter does not let it go by itself');
    // «Seguir».
    mgr.releaseCapHolds(coord);
    await until(() => mgr.view(coord)!.summary.queue.length === 0, 'held answer sent');
    await settle(30);
    // The process started after the restart is the one that gets it: the answer to «y otra», shown as the session's.
    assert.ok(engine.sessions.slice(before).flatMap((x) => x.received).some((m) => m.includes('ha terminado:') && m.includes('Done: y otra')), 'the held answer went');
    const shown = mgr.view(coord)!.items.filter((i) => i.kind === 'user' && i.text.includes('Done: y otra'));
    assert.deepEqual(shown.map((i) => i.kind === 'user' && i.fromName), ['trabaja'], '«Mensaje de la sesión trabaja», not «Tú»');
    assert.deepEqual(waitingForSeguir(mgr.list(), cap2.view()), []);
  } finally { await settle(30); await mgr.flush(); await rules.flush(); await cleanup(); }
});

test('taking part: writing from the box (to it or to one that answers) and answering a question start again; a permission does not; copies go with the next answer', async () => {
  const { dir, cleanup } = await tempDir();
  const work = join(dir, 'work');
  await mkdir(work);
  const engine = new FakeEngine();
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8' }, port: 0, webRoot: dir, engine });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const master = { 'x-battuta-token': app.token, 'content-type': 'application/json' };
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: master, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    type V = { summary: { state: string; asks: { id: string; ask: string }[]; queue: unknown[] }; items: { kind: string; text?: string }[] };
    const get = async (id: string) => (await (await fetch(`${base}/api/sessions/${id}`, { headers: h })).json()) as V;
    const capView = async () => (await (await fetch(`${base}/api/coordination`, { headers: h })).json()) as Record<string, { sent: number }>;
    const idle = (id: string) => until(async () => (await get(id)).summary.state === 'idle', 'idle');
    const { id: coord } = (await (await post('/api/sessions', { cwd: work, text: 'coordina', permissionMode: 'default' })).json()) as { id: string };
    await idle(coord);
    const { id: child } = (await (await post('/api/sessions', { cwd: work, text: 'trabaja', permissionMode: 'default', parentId: coord })).json()) as { id: string };
    await idle(child);
    await until(async () => (await capView())[coord]?.sent === 1, 'one forwarded');
    // The coordinator's own tool counts too.
    const tool = engine.sessions.find((x) => x.received[0] === 'coordina')!.opts.tools!.find((t) => t.name === 'send_to_session')!;
    await idle(coord);
    assert.match(String(await tool.run({ to: 'trabaja', text: 'sigue' })), /Sent to «trabaja»/);
    await until(async () => (await capView())[coord]?.sent === 3, 'tool message and its answer counted');
    // Writing from the box to the child: back to zero, and a copy waits for the coordinator.
    await idle(child);
    assert.equal((await post(`/api/sessions/${child}/messages`, { text: 'hazlo en inglés', mode: 'now' })).status, 202);
    // The copy in the words the coordinator gets (the app runs in English here), never a phrase copied by hand.
    const en = makeT('en');
    const copy = en('engine.userWroteToChildren', { list: en('engine.userWroteToChild', { name: 'trabaja', text: 'hazlo en inglés' }) });
    await until(async () => (await get(coord)).items.some((i) => i.kind === 'user' && (i.text ?? '').includes(copy)), 'copy with the next answer');
    assert.equal((await capView())[coord]?.sent, 1, 'zero after writing, then that answer');
    // A permission's yes does not count; a question's answer does. Sent by the coordinator, so the box does not reset it first.
    await idle(child);
    await idle(coord);
    assert.match(String(await tool.run({ to: 'trabaja', text: 'ask' })), /Sent to/);
    await until(async () => (await get(child)).summary.asks.length === 1, 'permission ask');
    const before = (await capView())[coord]!.sent;
    const perm = (await get(child)).summary.asks[0]!;
    assert.equal((await post(`/api/sessions/${child}/asks/${perm.id}`, { kind: 'permission', decision: 'allow' })).status, 200);
    await until(async () => (await capView())[coord]?.sent === before + 1, 'its answer counted on top: the permission did not reset it');
    // (The fake coordinator now asks too: the forwarded answer carries the script word. It need not be idle.)
    await idle(child);
    assert.match(String(await tool.run({ to: 'trabaja', text: 'quiz' })), /Sent to/);
    await until(async () => (await get(child)).summary.asks.length === 1, 'question ask');
    assert.ok((await capView())[coord]!.sent >= 2);
    const quiz = (await get(child)).summary.asks[0]!;
    assert.equal((await post(`/api/sessions/${child}/asks/${quiz.id}`, { kind: 'question', answers: {} })).status, 200);
    await until(async () => (await capView())[coord]?.sent === 1, 'reset by the answer, then its answer forwarded');
    await idle(child);
    // Writing to the coordinator itself counts too; «Seguir» answers 204 and starts again.
    assert.ok(((await capView())[coord]?.sent ?? 0) >= 1, 'something counted before writing to it');
    assert.equal((await post(`/api/sessions/${coord}/messages`, { text: 'hola', mode: 'after' })).status, 202);
    assert.equal((await capView())[coord], undefined, 'reset at once by writing to the coordinator');
    await idle(child);
    assert.match(String(await tool.run({ to: 'trabaja', text: 'una más' })), /Sent to/);
    assert.ok(((await capView())[coord]?.sent ?? 0) >= 1);
    assert.equal((await post(`/api/coordination/${coord}/continue`, {})).status, 204);
    assert.equal((await capView())[coord], undefined, '«Seguir» starts it again');
    assert.equal((await post('/api/coordination/nope/continue', {})).status, 404);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('the cap is the coordinator’s, across projects too: an answer from another project counts and, at the cap, waits', async () => {
  const { dir, cleanup } = await tempDir();
  const other = join(dir, 'otro');
  await mkdir(other, { recursive: true });
  const engine = new FakeEngine();
  const rules = new PermissionRules(dir);
  await rules.load();
  const cap = new CoordinatorCap(() => 1);
  const mgr = await manager(dir, engine, cap, rules);
  try {
    const coord = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'coordina' });
    await settle(20);
    const child = await mgr.create({ cwd: other, permissionMode: 'default', text: 'trabaja', parentId: coord });
    await settle(30);
    assert.equal(mgr.view(child)!.summary.projectPath, other, 'each one in its project');
    const told = () => engine.sessions.flatMap((x) => x.received).filter((m) => m.startsWith('La sesión «trabaja»'));
    assert.equal(told().length, 1, 'the first answer crossed and counted');
    assert.deepEqual(cap.view()[coord], { sent: 1, max: 1, reached: true });
    await mgr.send(child, 'otra', 'now');
    await settle(30);
    assert.equal(told().length, 1, 'the second waits at the cap, as within one project');
    assert.deepEqual(mgr.view(coord)!.summary.queue.map((x) => [x.held, x.heldBy]), [[true, 'cap']]);
    assert.deepEqual(waitingForSeguir(mgr.list(), cap.view()).map((w) => [w.s.id, w.held]), [[coord, 1]], 'Te toca offers «Seguir»');
  } finally {
    await settle(20);
    await mgr.flush();
    await rules.flush();
    await cleanup();
  }
});
