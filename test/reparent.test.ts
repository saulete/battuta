import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine, type FakeScript } from '../src/engine/fake.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { tempDir } from './helpers.ts';
import { coordinatorsFor, coordinatedFor, dependsOn, answeringTo, groupsByProject } from '../web/src/coordination.ts';
import { UNTIL_MS, until } from './until.ts';

/** «Responde a» after the launch (spec 6). */
const settle = async (n = 10) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

async function setup(script?: FakeScript) {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine(script);
  let n = 0;
  const published: { kind: string; data: unknown }[] = [];
  const rules = new PermissionRules(dir);
  await rules.load();
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
    publish: (kind: string, data: unknown) => { published.push({ kind, data }); }, newId: () => `00000000-0000-4000-8000-0000000000${String(++n).padStart(2, '0')}`, t: makeT('es'),
  });
  await mgr.load();
  const fakeOf = (first: string) => engine.sessions.find((x) => x.received[0] === first)!;
  const open = async (text: string, cwd = dir) => { const id = await mgr.create({ cwd, permissionMode: 'default', text }); await settle(); return id; };
  return { dir, engine, mgr, rules, fakeOf, open, published, cleanup: async () => { await settle(30); await mgr.flush(); await rules.flush(); await cleanup(); } };
}

const toCoordinator = (received: string[]) => received.filter((m) => m.startsWith('La sesión'));

test('hooked up later, the coordinator gets the last answer once; let go, it gets nothing more', async () => {
  const s = await setup();
  try {
    const coord = await s.open('coordina');
    const worker = await s.open('trabaja');
    await s.mgr.setParent(worker, coord);
    await settle();
    let v = s.mgr.view(worker)!.summary;
    assert.deepEqual([v.parentId, v.origin], [coord, 'child']);
    const got = toCoordinator(s.fakeOf('coordina').received);
    assert.equal(got.length, 1);
    assert.match(got[0]!, /^La sesión «trabaja» ahora te responde\. Su última respuesta:/);
    // The same coordinator again changes nothing and sends nothing.
    await s.mgr.setParent(worker, coord);
    await settle();
    assert.equal(toCoordinator(s.fakeOf('coordina').received).length, 1);
    // Its next answer arrives as always.
    await s.mgr.send(worker, 'otra cosa', 'now');
    await settle(20);
    assert.equal(toCoordinator(s.fakeOf('coordina').received).length, 2);
    // Let go: back to a plain Battuta session, and its answers stay with it.
    await s.mgr.setParent(worker, null);
    v = s.mgr.view(worker)!.summary;
    assert.deepEqual([v.parentId, v.origin], [null, 'battuta']);
    await s.mgr.send(worker, 'y otra', 'now');
    await settle(20);
    assert.equal(toCoordinator(s.fakeOf('coordina').received).length, 2);
  } finally { await s.cleanup(); }
});

test('the page tree moves at once: the summary event carries the new parentId, and null when let go', async () => {
  const s = await setup();
  try {
    const coord = await s.open('coordina');
    const worker = await s.open('trabaja');
    const lastParent = () => {
      const e = s.published.filter((x) => x.kind === 'session' && (x.data as { id: string }).id === worker).at(-1);
      return (e?.data as { parentId: string | null; origin: string } | undefined);
    };
    await s.mgr.setParent(worker, coord);
    assert.deepEqual([lastParent()?.parentId, lastParent()?.origin], [coord, 'child']);
    await s.mgr.setParent(worker, null);
    assert.deepEqual([lastParent()?.parentId, lastParent()?.origin], [null, 'battuta']);
  } finally { await s.cleanup(); }
});

test('hooked up while it works: nothing now, its answer arrives once when the turn ends', async () => {
  const s = await setup();
  try {
    const coord = await s.open('coordina');
    const worker = await s.open('hold this');
    assert.equal(s.mgr.view(worker)!.summary.state, 'running');
    await s.mgr.setParent(worker, coord);
    await settle();
    assert.deepEqual(toCoordinator(s.fakeOf('coordina').received), [], 'the coordinator is not woken now');
    s.fakeOf('hold this').release();
    await settle(30);
    const got = toCoordinator(s.fakeOf('coordina').received);
    assert.equal(got.length, 1, 'woken once');
    assert.match(got[0]!, /ha terminado/);
  } finally { await s.cleanup(); }
});

test('hooked up while it waits for the user: nothing now either', async () => {
  const s = await setup();
  try {
    const coord = await s.open('coordina');
    const worker = await s.open('ask first');
    assert.equal(s.mgr.view(worker)!.summary.state, 'requires_action');
    await s.mgr.setParent(worker, coord);
    await settle();
    assert.deepEqual(toCoordinator(s.fakeOf('coordina').received), []);
  } finally { await s.cleanup(); }
});

test('no cycles: not to itself, not to one that already depends on it, directly or through others', async () => {
  const s = await setup();
  try {
    const a = await s.open('a');
    const b = await s.open('b');
    const c = await s.open('c');
    await assert.rejects(s.mgr.setParent(a, a), /cycle/);
    await s.mgr.setParent(b, a);
    await s.mgr.setParent(c, b);
    await assert.rejects(s.mgr.setParent(a, b), /cycle/);
    await assert.rejects(s.mgr.setParent(a, c), /cycle/);
    assert.equal(s.mgr.view(a)!.summary.parentId, null, 'unchanged after a refusal');
    // Moving a branch elsewhere is fine: c now answers to a directly.
    await s.mgr.setParent(c, a);
    assert.equal(s.mgr.view(c)!.summary.parentId, a);
  } finally { await s.cleanup(); }
});

test('any project, still never a routine run nor a closed one', async () => {
  const s = await setup();
  try {
    const other = join(s.dir, 'other');
    await mkdir(other);
    const a = await s.open('a');
    const far = await s.open('far', other);
    // A session of another project: allowed, and its answer reaches the coordinator there.
    await s.mgr.setParent(a, far);
    assert.deepEqual([s.mgr.view(a)!.summary.parentId, s.mgr.view(a)!.summary.origin], [far, 'child']);
    await s.mgr.send(a, 'desde el otro proyecto', 'now');
    await settle(20);
    const told = toCoordinator(s.fakeOf('far').received);
    assert.equal(told.length, 2, 'the attach and the answer crossed to the other project');
    assert.match(told[1]!, /^La sesión «a» \(que te responde\) ha terminado:/);
    // A cycle across projects is refused as within one.
    await assert.rejects(s.mgr.setParent(far, a), /cycle/);
    await assert.rejects(s.mgr.setParent(a, 'nope'), /not-found/);
    const run = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'run', routineId: 'r1' });
    await settle();
    await assert.rejects(s.mgr.setParent(run, a), /routine-run/);
    await assert.rejects(s.mgr.setParent(a, run), /routine-run/);
    const closed = await s.open('closed');
    await s.mgr.close(closed);
    await assert.rejects(s.mgr.setParent(a, closed), /closed/);
    await assert.rejects(s.mgr.setParent(closed, a), /closed/);
    await settle(20);
  } finally { await s.cleanup(); }
});

test('the page offers no session that would close a cycle', () => {
  const row = (id: string, parentId: string | null = null, extra: Record<string, unknown> = {}) =>
    ({ id, parentId, projectPath: '/p', status: 'open', origin: 'battuta', state: 'idle', ...extra }) as Parameters<typeof dependsOn>[0];
  const all = [row('a'), row('b', 'a'), row('c', 'b'), row('d'), row('run', null, { origin: 'routine' }), row('far', null, { projectPath: '/q' }), row('gone', null, { status: 'closed' })];
  const ids = (xs: { id: string }[]) => xs.map((x) => x.id);
  assert.equal(dependsOn(all[2]!, 'a', all), true);
  assert.equal(dependsOn(all[0]!, 'c', all), false);
  // a can answer to d and to far, of another project: b and c depend on it.
  assert.deepEqual(ids(coordinatorsFor(all[0]!, all)), ['d', 'far']);
  // a can coordinate b, c and d; c cannot coordinate a or b, which it depends on. far too.
  assert.deepEqual(ids(coordinatedFor(all[0]!, all)), ['b', 'c', 'd', 'far']);
  assert.deepEqual(ids(coordinatedFor(all[2]!, all)), ['d', 'far']);
  // A loop already in the data does not hang the walk.
  const loop = [row('x', 'y'), row('y', 'x')];
  assert.equal(dependsOn(loop[0]!, 'z', loop), false);
});

test('a failed last turn is not sent on attaching, as the turn end never sends it', async () => {
  const s = await setup({ turns: { falla: [{ text: 'API Error 529' }, { fail: true }] } });
  try {
    const coord = await s.open('coordina');
    const worker = await s.open('falla');
    assert.equal(s.mgr.view(worker)!.summary.lastTurnOk, false);
    await s.mgr.setParent(worker, coord);
    await settle(20);
    assert.deepEqual(toCoordinator(s.fakeOf('coordina').received), []);
  } finally { await s.cleanup(); }
});

test('a message just written counts as working: the coordinator is woken once, by the new answer', async () => {
  const s = await setup();
  try {
    const coord = await s.open('coordina');
    const worker = await s.open('trabaja');
    await s.mgr.send(worker, 'otra cosa', 'now');
    await s.mgr.setParent(worker, coord);
    await settle(30);
    const got = toCoordinator(s.fakeOf('coordina').received);
    assert.equal(got.length, 1, 'woken once');
    assert.match(got[0]!, /ha terminado/);
  } finally { await s.cleanup(); }
});

test('moved from one coordinator to another: the new one gets the last answer, the old one nothing more', async () => {
  const s = await setup();
  try {
    const one = await s.open('coordina');
    const two = await s.open('otra coordinadora');
    const worker = await s.open('trabaja');
    await s.mgr.setParent(worker, one);
    await settle();
    await s.mgr.setParent(worker, two);
    await settle();
    assert.equal(toCoordinator(s.fakeOf('coordina').received).length, 1);
    assert.equal(toCoordinator(s.fakeOf('otra coordinadora').received).length, 1);
    await s.mgr.send(worker, 'otra cosa', 'now');
    await settle(20);
    assert.equal(toCoordinator(s.fakeOf('coordina').received).length, 1);
    assert.equal(toCoordinator(s.fakeOf('otra coordinadora').received).length, 2);
  } finally { await s.cleanup(); }
});

test('after a restart, the last answer comes from the conversation', async () => {
  const s = await setup();
  let again: SessionManager | null = null;
  try {
    const coord = await s.open('coordina');
    const worker = await s.open('trabaja');
    await s.mgr.flush();
    const history: EngineEvent[] = [
      { type: 'user', messageId: 'u1', text: 'trabaja', origin: 'human', replay: true },
      { type: 'assistant', messageId: 'a1', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Hecho: la respuesta de ayer.' }] },
    ];
    again = new SessionManager({
      engine: s.engine, home: s.dir, rules: s.rules, notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
      publish: () => {}, newId: () => '00000000-0000-4000-8000-000000000999', t: makeT('es'), history: async (id) => (id === worker ? history : []),
    });
    await again.load();
    await again.setParent(worker, coord);
    // The answer goes to the coordinator in the background: what it says arrives when it arrives.
    const told = () => again!.view(coord)!.items.filter((i) => i.kind === 'user' && i.text.startsWith('La sesión'));
    await until(() => told().length === 1);
    assert.equal(told().length, 1);
    assert.match((told()[0] as { text: string }).text, /ahora te responde\. Su última respuesta:\s+Hecho: la respuesta de ayer\./);
  } finally {
    await again?.flush().catch(() => {});
    await s.cleanup();
  }
});

test('back from the terminal: it keeps its coordinator only if that closes no cycle', async () => {
  const s = await setup();
  try {
    const a = await s.open('a');
    const x = await s.open('x');
    const b = await s.open('b');
    await s.mgr.setParent(x, a);
    await s.mgr.setParent(b, x);
    // x is woken by b's last answer: «Llevar a la terminal» waits for that turn.
    await settle(30);
    await s.mgr.release(x);
    // With x away, a can answer to b: the walk from b no longer finds x.
    await s.mgr.setParent(a, b);
    await s.mgr.adopt({ id: x, cwd: s.dir, name: 'x' });
    const v = s.mgr.view(x)!.summary;
    assert.deepEqual([v.parentId, v.origin], [null, 'battuta'], 'a -> b -> x -> a would be a loop of paid turns');
    // Without a cycle it comes back still answering to its coordinator.
    const c = await s.open('c');
    const y = await s.open('y');
    await s.mgr.setParent(y, c);
    await s.mgr.release(y);
    await s.mgr.adopt({ id: y, cwd: s.dir, name: 'y' });
    assert.deepEqual([s.mgr.view(y)!.summary.parentId, s.mgr.view(y)!.summary.origin], [c, 'child']);
  } finally { await s.cleanup(); }
});

test('back from the trash: same rule, so no cycle comes back either', async () => {
  const s = await setup();
  try {
    const a = await s.open('a');
    const x = await s.open('x');
    const b = await s.open('b');
    await s.mgr.setParent(x, a);
    await s.mgr.setParent(b, x);
    // b's last answer reaches x and its turn ends first: a message during a close would resume x
    // afterwards.
    const fx = s.fakeOf('x');
    const answeredX = () => toCoordinator(fx.received).length === 1 && s.mgr.view(x)!.summary.state === 'idle';
    for (const end = Date.now() + UNTIL_MS; !answeredX() && Date.now() < end;) await new Promise((r) => setTimeout(r, 5));
    assert.ok(answeredX(), 'b’s answer reached x');
    await s.mgr.close(x);
    await settle(20);
    await s.mgr.flush();
    const saved = JSON.parse(await readFile(join(s.dir, 'sessions.json'), 'utf8')) as { sessions: { id: string }[] };
    const record = saved.sessions.find((r) => r.id === x)!;
    await s.mgr.remove(x);
    await s.mgr.setParent(a, b);
    const back = await s.mgr.restoreRecord(record);
    assert.equal(back, x);
    assert.deepEqual([s.mgr.view(x)!.summary.parentId, s.mgr.view(x)!.summary.origin], [null, 'battuta']);
  } finally { await s.cleanup(); }
});

test('the context panel lists who answers to a session: no archived ones, open ones first, the most recent activity on top', () => {
  const row = (id: string, parentId: string | null, status: 'open' | 'closed' | 'archived', createdAt: number, lastTurnAt: number) => ({ id, parentId, status, createdAt, lastTurnAt });
  const all = [row('late', 'c', 'open', 3, 30), row('gone', 'c', 'archived', 1, 99), row('done', 'c', 'closed', 0, 40), row('early', 'c', 'open', 2, 20), row('else', 'x', 'open', 1, 1), row('c', null, 'open', 0, 0)];
  assert.deepEqual(answeringTo('c', all).map((x) => x.id), ['late', 'early', 'done'], 'newest open first; a just-closed one stays below');
  assert.deepEqual(answeringTo('early', all), []);
});

test('a launch with «Responde a» asks the same of the coordinator, before and after its awaits', async () => {
  const s = await setup();
  try {
    const coord = await s.open('coordina');
    const launch = (parentId: string, extra: Record<string, unknown> = {}) => s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'nueva', parentId, ...extra });
    await assert.rejects(launch('nope'), /not-found/);
    await assert.rejects(launch(coord, { routineId: 'r1' }), /routine-run/);
    // Of another project: it is made, works in its own folder, and answers there.
    const other = join(s.dir, 'other');
    await mkdir(other);
    const far = await s.mgr.create({ cwd: other, permissionMode: 'default', text: 'lejos', parentId: coord });
    await settle(20);
    const v = s.mgr.view(far)!.summary;
    assert.deepEqual([v.projectPath, v.parentId, v.origin], [other, coord, 'child']);
    // Being closed: refused at once.
    const closing = s.mgr.close(coord);
    await assert.rejects(launch(coord), /closed/);
    await closing;
    await assert.rejects(launch(coord), /closed/);
    // Only the one made on purpose, of the other project; each refused launch made nothing.
    assert.deepEqual(s.mgr.list().filter((x) => x.parentId === coord).map((x) => x.id), [far]);
  } finally { await s.cleanup(); }
});

test('a coordinator that closes while the launch waits: refused after the awaits, nothing made', async () => {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine();
  const rules = new PermissionRules(dir);
  await rules.load();
  let n = 0;
  // The project lookup is the last await of create(): held there while the coordinator closes.
  let hold: Promise<void> | null = null;
  let reached: (() => void) | null = null;
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: { PATH: '/bin' }, claudePath: undefined, appVersion: '0.0.1',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-0000000001${String(++n).padStart(2, '0')}`, t: makeT('es'),
    projectOf: async (cwd) => { if (hold) { reached?.(); await hold; } return cwd; },
  });
  await mgr.load();
  try {
    const coord = await mgr.create({ cwd: dir, permissionMode: 'default', text: 'coordina' });
    await settle(10);
    let release!: () => void;
    hold = new Promise<void>((r) => { release = r; });
    const there = new Promise<void>((r) => { reached = r; });
    const launching = mgr.create({ cwd: dir, permissionMode: 'default', text: 'nueva', parentId: coord });
    await there;
    hold = null;
    await mgr.close(coord);
    release();
    await assert.rejects(launching, /closed/);
    assert.equal(mgr.list().filter((x) => x.parentId === coord).length, 0);
  } finally { await settle(30); await mgr.flush(); await rules.flush(); await cleanup(); }
});


test('the menus group by project with the own one first', () => {
  const row = (id: string, projectPath: string, parentId: string | null = null) =>
    ({ id, name: id, projectPath, parentId, status: 'open', origin: 'battuta', state: 'idle', alsoOutside: false, createdAt: 1 }) as const;
  const all = [row('b', '/w/b'), row('mine', '/w/a'), row('other', '/w/c'), row('self', '/w/a')];
  const groups = groupsByProject('/w/a', all);
  assert.deepEqual(groups.map((g) => g.path), ['/w/a', '/w/b', '/w/c'], 'the own project first, then (with the same activity) by path');
  assert.deepEqual(groups[0]!.items.map((x) => x.id), ['mine', 'self']);
  // Every open session of any project can be picked, never one that would close a cycle.
  assert.deepEqual(coordinatorsFor(all[3]!, all).map((x) => x.id), ['b', 'mine', 'other']);
  const chain = [...all, row('deep', '/w/d', 'b')];
  assert.equal(coordinatorsFor(chain[1]!, chain).some((x) => x.id === 'deep'), true, 'another project is no reason to hide it');
});

test('a closed coordinator gets no answer from another project either: nothing wakes it up', async () => {
  const s = await setup();
  try {
    const other = join(s.dir, 'other');
    await mkdir(other);
    const coord = await s.open('coordina');
    const far = await s.open('trabaja', other);
    await s.mgr.setParent(far, coord);
    await settle(20);
    const before = toCoordinator(s.fakeOf('coordina').received).length;
    await s.mgr.close(coord);
    assert.equal(s.mgr.view(coord)!.summary.status, 'closed');
    await s.mgr.send(far, 'mientras estaba cerrada', 'now');
    await settle(30);
    assert.equal(s.mgr.view(coord)!.summary.status, 'closed', 'not reopened, as within one project');
    assert.equal(toCoordinator(s.fakeOf('coordina').received).length, before, 'and not woken');
  } finally { await s.cleanup(); }
});
