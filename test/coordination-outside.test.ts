import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { CoordinatorCap } from '../src/core/coordinator-cap.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Responde a» with a coordinator that is not only Battuta's (spec 6): open also outside Battuta, or
 * ending outside it. The answer of a session that answers to it is never lost: it waits in the
 * coordinator's queue, held «outside», and goes by itself once the coordinator is Battuta's alone again.
 */

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

type Reg = { pid: number; sessionId: string; alive: boolean }[];

async function setup() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const managers: SessionManager[] = [];
  let n = 100;
  const box = { reg: [] as Reg };
  const make = async (engine: FakeEngine, cap = new CoordinatorCap()) => {
    const mgr = new SessionManager({
      engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
      newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'),
      registry: async () => box.reg,
      coordination: { spend: (id) => cap.spend(id), takeCopies: (id) => cap.takeCopies(id) },
    });
    await mgr.load();
    managers.push(mgr);
    return { mgr, engine, cap };
  };
  return {
    dir, make, box,
    cleanup: async () => { for (const m of managers) await m.flush(); await rules.flush(); await cleanup(); },
  };
}

const received = (engine: FakeEngine, id: string) => engine.sessions.filter((f) => f.opts.sessionId === id).flatMap((f) => f.received);
const queueOf = (mgr: SessionManager, id: string) => mgr.view(id)!.summary.queue;
const held = (mgr: SessionManager, id: string) => queueOf(mgr, id).map((q) => [q.from, q.held, q.heldBy]);
/** Lets the held turn of `id` end. */
const finish = (engine: FakeEngine, id: string) => { for (const x of engine.sessions) if (x.opts.sessionId === id) x.release(); };

/**
 * A coordinator with its process and sessions that answer to it, working (`names`); `before` runs
 * next; then the same conversation is opened outside Battuta too. They answer when `finish` lets them.
 */
async function alsoOutside(s: Awaited<ReturnType<typeof setup>>, names: string[], o: { cap?: CoordinatorCap; boss?: string; before?: (mgr: SessionManager, boss: string) => Promise<void> } = {}) {
  const engine = new FakeEngine();
  const one = await s.make(engine, o.cap);
  const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: o.boss ?? 'coordina' });
  await until(() => received(engine, boss).length === 1, 'the coordinator\'s first message');
  if (!o.boss) await until(() => one.mgr.view(boss)!.summary.state === 'idle', 'the coordinator\'s first turn ends');
  const kids: string[] = [];
  for (const name of names) {
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: `hold ${name}`, parentId: boss, name });
    await until(() => one.mgr.view(id)!.summary.state === 'running', `${name} works`);
    kids.push(id);
  }
  await o.before?.(one.mgr, boss);
  s.box.reg = [{ pid: 1, sessionId: boss, alive: true }, { pid: 2, sessionId: boss, alive: true }];
  await one.mgr.checkOrphans();
  assert.equal(one.mgr.view(boss)!.summary.alsoOutside, true);
  return { ...one, boss, kids };
}

test('a coordinator open also outside Battuta: the answer waits in its queue and goes once the other process is gone', async () => {
  const s = await setup();
  try {
    const { mgr, engine, boss, kids: [uno] } = await alsoOutside(s, ['Uno']);
    finish(engine, uno!);
    await until(() => queueOf(mgr, boss).length === 1, 'the answer waits at the coordinator');
    assert.deepEqual(held(mgr, boss), [['Uno', true, 'outside']]);
    assert.match(queueOf(mgr, boss)[0]!.text, /«Uno» \(que te responde\)[\s\S]*Done: hold Uno/);
    assert.equal(received(engine, boss).length, 1, 'nothing goes into a coordinator open outside');

    s.box.reg = [{ pid: 1, sessionId: boss, alive: true }];
    await mgr.checkOrphans();
    await until(() => received(engine, boss).length === 2, 'the answer reaches the coordinator');
    assert.match(received(engine, boss)[1]!, /«Uno» \(que te responde\)[\s\S]*Done: hold Uno/);
    assert.deepEqual(queueOf(mgr, boss), []);
  } finally { await s.cleanup(); }
});

test('a coordinator ending outside Battuta: the answer waits, and the coordinator starts with it once that process ends', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine());
    const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina' });
    await until(() => one.mgr.view(boss)!.summary.state === 'idle', 'the coordinator\'s first turn');
    const uno = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', parentId: boss, name: 'Uno' });
    await until(() => received(one.engine, boss).length === 2 && one.mgr.view(boss)!.summary.state === 'idle', 'its first answer reached the coordinator');
    await one.mgr.shutdown(500);

    s.box.reg = [{ pid: 4242, sessionId: boss, alive: true }];
    const two = await s.make(new FakeEngine());
    assert.equal(two.mgr.view(boss)!.summary.orphanPid, 4242);
    await two.mgr.send(uno, 'otra vez', 'now');
    await until(() => queueOf(two.mgr, boss).length === 1, 'the answer waits at the coordinator');
    assert.deepEqual(held(two.mgr, boss), [['Uno', true, 'outside']]);
    assert.equal(received(two.engine, boss).length, 0);

    s.box.reg = [];
    await two.mgr.checkOrphans();
    await until(() => received(two.engine, boss).length === 1, 'the coordinator starts with the answer');
    assert.match(received(two.engine, boss)[0]!, /«Uno» \(que te responde\)[\s\S]*Done: otra vez/);
    assert.deepEqual(queueOf(two.mgr, boss), []);
  } finally { await s.cleanup(); }
});

test('the copies of what the user wrote to the session go inside the answer kept; at the cap it is held by the cap', async () => {
  const s = await setup();
  try {
    const cap = new CoordinatorCap(() => 2);
    const { mgr, engine, boss, kids: [uno, dos] } = await alsoOutside(s, ['Uno', 'Dos'], { cap });
    cap.copy(boss, uno!, 'Uno', 'mira también el README');
    finish(engine, uno!);
    await until(() => queueOf(mgr, boss).length === 1, 'the answer waits at the coordinator');
    assert.deepEqual(held(mgr, boss), [['Uno', true, 'outside']]);
    assert.match(queueOf(mgr, boss)[0]!.text, /mira también el README/);
    assert.deepEqual(cap.takeCopies(boss), [], 'each copy goes once');
    assert.equal(cap.view()[boss]?.sent, 1, 'the answer kept is counted');

    cap.spend(boss);
    finish(engine, dos!);
    await until(() => queueOf(mgr, boss).length === 2, 'the second answer waits too');
    assert.deepEqual(held(mgr, boss), [['Uno', true, 'outside'], ['Dos', true, 'cap']]);
  } finally { await s.cleanup(); }
});

test('an answer held by the cap and let go with «Seguir» while the coordinator is outside goes once it is back', async () => {
  const s = await setup();
  try {
    const cap = new CoordinatorCap(() => 1);
    const { mgr, engine, boss, kids: [uno] } = await alsoOutside(s, ['Uno'], { cap });
    cap.spend(boss);
    finish(engine, uno!);
    await until(() => queueOf(mgr, boss).length === 1, 'the answer waits at the coordinator');
    assert.deepEqual(held(mgr, boss), [['Uno', true, 'cap']]);
    mgr.releaseCapHolds(boss);
    assert.deepEqual(held(mgr, boss), [['Uno', false, undefined]]);

    s.box.reg = [{ pid: 1, sessionId: boss, alive: true }];
    await mgr.checkOrphans();
    await until(() => received(engine, boss).length === 2, 'the answer reaches the coordinator');
    assert.match(received(engine, boss)[1]!, /Done: hold Uno/);
  } finally { await s.cleanup(); }
});

test('an answer the restart held goes before a newer one kept while the coordinator ended outside', async () => {
  const s = await setup();
  try {
    const { mgr, engine, boss, kids: [uno] } = await alsoOutside(s, ['Uno']);
    finish(engine, uno!);
    await until(() => queueOf(mgr, boss).length === 1, 'the first answer waits at the coordinator');
    await mgr.shutdown(500);

    s.box.reg = [{ pid: 2, sessionId: boss, alive: true }];
    const two = await s.make(new FakeEngine());
    assert.equal(two.mgr.view(boss)!.summary.orphanPid, 2);
    assert.deepEqual(held(two.mgr, boss), [['Uno', true, 'restart']]);
    await two.mgr.send(uno!, 'otra vez', 'now');
    await until(() => queueOf(two.mgr, boss).length === 2, 'the second answer waits too');
    assert.deepEqual(held(two.mgr, boss), [['Uno', true, 'restart'], ['Uno', true, 'outside']]);

    s.box.reg = [];
    await two.mgr.checkOrphans();
    await until(() => received(two.engine, boss).length === 1, 'the coordinator starts with the answers');
    const [msg] = received(two.engine, boss);
    assert.ok(msg!.indexOf('Done: hold Uno') >= 0 && msg!.indexOf('Done: otra vez') > msg!.indexOf('Done: hold Uno'), `oldest first, in one message: ${msg}`);
    assert.deepEqual(queueOf(two.mgr, boss), []);
  } finally { await s.cleanup(); }
});

test('what the coordinator\'s turn leaves waiting is held «stop» while it is open outside; the answer keeps its own reason', async () => {
  const s = await setup();
  try {
    const { mgr, engine, boss, kids: [uno] } = await alsoOutside(s, ['Uno'], {
      boss: 'hold coordina',
      before: async (m, id) => { await m.send(id, 'luego esto', 'after'); },
    });
    finish(engine, uno!);
    await until(() => queueOf(mgr, boss).length === 2, 'the answer waits behind the user\'s message');
    finish(engine, boss);
    await until(() => queueOf(mgr, boss)[0]?.heldBy === 'stop', 'the user\'s message is held by the stop');
    assert.deepEqual(held(mgr, boss), [[undefined, true, 'stop'], ['Uno', true, 'outside']]);
  } finally { await s.cleanup(); }
});

test('after a restart the answer kept for an outside coordinator is held by the restart: never by itself, first with the next message', async () => {
  const s = await setup();
  try {
    const { mgr, engine, boss, kids: [uno] } = await alsoOutside(s, ['Uno']);
    finish(engine, uno!);
    await until(() => queueOf(mgr, boss).length === 1, 'the answer waits at the coordinator');
    await mgr.shutdown(500);

    s.box.reg = [];
    const two = await s.make(new FakeEngine());
    assert.deepEqual(held(two.mgr, boss), [['Uno', true, 'restart']]);
    await settle(40);
    assert.equal(received(two.engine, boss).length, 0, 'nothing starts by itself at start');
    await two.mgr.send(boss, 'sigue', 'now');
    await until(() => received(two.engine, boss).length === 1, 'one message');
    const [msg] = received(two.engine, boss);
    assert.ok(msg!.indexOf('Done: hold Uno') >= 0 && msg!.indexOf('sigue') > msg!.indexOf('Done: hold Uno'), `the answer first: ${msg}`);
  } finally { await s.cleanup(); }
});
