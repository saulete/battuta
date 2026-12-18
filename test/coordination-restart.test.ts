import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { CoordinatorCap } from '../src/core/coordinator-cap.ts';
import { sendToSessionTool } from '../src/core/coordinator-tools.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Responde a» across a restart: the relation is kept, a message from the coordinator
 * starts a session with no process, its answer comes back, and what the restart held between
 * sessions goes, oldest first, with the next message any of them gets (never by itself at start).
 */

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

type Extra = Partial<ConstructorParameters<typeof SessionManager>[0]>;

async function setup() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const managers: SessionManager[] = [];
  let n = 100;
  const make = async (engine: FakeEngine, extra: Extra = {}) => {
    const cap = new CoordinatorCap();
    const mgr: SessionManager = new SessionManager({
      engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
      newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: makeT('es'),
      coordination: { spend: (id) => cap.spend(id), takeCopies: (id) => cap.takeCopies(id) }, ...extra,
    });
    await mgr.load();
    managers.push(mgr);
    /** The coordinator's own send_to_session, wired as Battuta wires it. */
    const tool = (me: string) => sendToSessionTool({
      me: () => mgr.view(me)?.summary ?? null,
      list: () => mgr.list(),
      send: async (id, text, from) => { await mgr.send(id, text, 'after', from); },
      cap,
      takeCopies: () => [],
    });
    return { mgr, tool, engine };
  };
  return {
    dir, make,
    file: () => join(dir, 'sessions.json'),
    cleanup: async () => { for (const m of managers) await m.flush(); await rules.flush(); await cleanup(); },
  };
}

const received = (engine: FakeEngine, id: string) => engine.sessions.filter((f) => f.opts.sessionId === id).flatMap((f) => f.received);
const queueOf = (mgr: SessionManager, id: string) => mgr.view(id)!.summary.queue;
const run = async (t: ReturnType<typeof sendToSessionTool>, args: Record<string, unknown>) => {
  const out = await t.run(args);
  return typeof out === 'string' ? out : out.text;
};

test('after a restart, one message from the coordinator reaches both sessions and both answers come back', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine());
    const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina' });
    await settle(40);
    const a = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', parentId: boss, name: 'Uno' });
    const b = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'dos', parentId: boss, name: 'Dos' });
    await settle(80);
    await one.mgr.shutdown(500);

    const two = await s.make(new FakeEngine());
    for (const id of [boss, a, b]) assert.equal(two.mgr.view(id)!.summary.state, 'dormant', 'no process after the restart');
    assert.equal(two.mgr.view(a)!.summary.parentId, boss, 'the relation is kept');
    const tool = two.tool(boss);
    assert.match(await run(tool, { to: 'Uno', text: 'revisa A' }), /Sent to «Uno»/);
    assert.match(await run(tool, { to: 'Dos', text: 'revisa B' }), /Sent to «Dos»/);
    await until(() => received(two.engine, boss).length === 2, 'both answers at the coordinator');
    assert.deepEqual(received(two.engine, a), ['revisa A']);
    assert.deepEqual(received(two.engine, b), ['revisa B']);
    const answers = received(two.engine, boss).join('\n');
    assert.match(answers, /«Uno» \(que te responde\)[\s\S]*Done: revisa A/);
    assert.match(answers, /«Dos» \(que te responde\)[\s\S]*Done: revisa B/);
  } finally { await s.cleanup(); }
});

/** A coordinator busy when both its sessions answered: the answers wait in its queue, and a restart cuts it. */
async function answersHeldAtCoordinator(s: Awaited<ReturnType<typeof setup>>) {
  const one = await s.make(new FakeEngine({ turns: { 'hold coordina': [{ hold: true }] } }));
  const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold coordina' });
  await settle(40);
  await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'uno', parentId: boss, name: 'Uno' });
  await settle(60);
  await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'dos', parentId: boss, name: 'Dos' });
  await settle(60);
  assert.deepEqual(queueOf(one.mgr, boss).map((q) => q.from), ['Uno', 'Dos'], 'both answers wait for the coordinator');
  await one.mgr.shutdown(500);
  return boss;
}

test('every session finished before the restart: a message of the user to the coordinator lets their held answers go first', async () => {
  const s = await setup();
  try {
    const boss = await answersHeldAtCoordinator(s);
    const two = await s.make(new FakeEngine());
    assert.deepEqual(queueOf(two.mgr, boss).map((q) => [q.from, q.held, q.heldBy]), [['Uno', true, 'restart'], ['Dos', true, 'restart']]);
    await settle(40);
    assert.equal(received(two.engine, boss).length, 0, 'nothing starts by itself at start');

    await two.mgr.send(boss, 'sigue', 'now');
    await until(() => received(two.engine, boss).length === 1, 'one message');
    const [msg] = received(two.engine, boss);
    const at = (x: string) => msg!.indexOf(x);
    assert.ok(at('Done: uno') >= 0 && at('Done: dos') > at('Done: uno') && at('sigue') > at('Done: dos'), `oldest first, the user's last: ${msg}`);
    assert.deepEqual(queueOf(two.mgr, boss), []);
  } finally { await s.cleanup(); }
});

test('«Seguir» on the cut coordinator lets the held answers go too', async () => {
  const s = await setup();
  try {
    const boss = await answersHeldAtCoordinator(s);
    const two = await s.make(new FakeEngine());
    assert.equal(two.mgr.view(boss)!.summary.interrupted, 'hold coordina');
    await two.mgr.resendInterrupted(boss, true);
    await until(() => received(two.engine, boss).length === 1, 'one message');
    const [msg] = received(two.engine, boss);
    assert.ok(msg!.indexOf('Done: uno') >= 0 && msg!.indexOf('Done: dos') > msg!.indexOf('Done: uno') && /Battuta se reinició/.test(msg ?? ''), msg ?? '');
  } finally { await s.cleanup(); }
});

/** A session busy when its coordinator wrote to it, and when the user queued something: a restart cuts it. */
async function instructionHeldAtChild(s: Awaited<ReturnType<typeof setup>>) {
  const one = await s.make(new FakeEngine({ turns: { 'hold trabajo': [{ hold: true }] } }));
  const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina', name: 'Jefa' });
  await settle(40);
  const child = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold trabajo', parentId: boss, name: 'Hija' });
  await settle(40);
  await one.mgr.send(child, 'primera instrucción', 'after', 'Jefa');
  await one.mgr.send(child, 'nota de la persona', 'after');
  await one.mgr.send(child, 'segunda instrucción', 'after', 'Jefa');
  return { one, boss, child };
}

test('a new message from the coordinator goes after its instructions the restart held, oldest first; what the user queued stays held', async () => {
  const s = await setup();
  try {
    const { one, boss, child } = await instructionHeldAtChild(s);
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    const tool = two.tool(boss);
    const list = await run(tool, {});
    assert.match(list, /«Hija»[^\n]*turn cut by a restart/);
    assert.match(list, /«Hija»[^\n]*2 earlier messages held by the restart/);
    const sent = await run(tool, { to: 'Hija', text: 'tercera instrucción' });
    assert.match(sent, /2 earlier messages held by the restart went first/);
    await until(() => received(two.engine, child).length === 1, 'one message');
    assert.deepEqual(received(two.engine, child), ['primera instrucción\n\nsegunda instrucción\n\ntercera instrucción']);
    assert.deepEqual(queueOf(two.mgr, child).map((q) => [q.text, q.held, q.heldBy]), [['nota de la persona', true, 'restart']], 'the user decides on their own message');
  } finally { await s.cleanup(); }
});

test('what «Detener» held, or an older Battuta held without a reason, does not go with the coordinator’s message', async () => {
  const s = await setup();
  try {
    const { one, boss, child } = await instructionHeldAtChild(s);
    await one.mgr.interrupt(child);
    await settle(40);
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    await run(two.tool(boss), { to: 'Hija', text: 'tercera instrucción' });
    await until(() => received(two.engine, child).length === 1, 'one message');
    assert.deepEqual(received(two.engine, child), ['tercera instrucción']);
    assert.equal(queueOf(two.mgr, child).length, 3);
    assert.ok(queueOf(two.mgr, child).every((q) => q.held && q.heldBy !== 'restart'));
  } finally { await s.cleanup(); }
});

test('after a crash, what waited is held by the restart; with no sign of a cut turn the list says idle, not cut', async () => {
  const s = await setup();
  try {
    const { one, boss, child } = await instructionHeldAtChild(s);
    await one.mgr.flush();
    const crashed = JSON.parse(await readFile(s.file(), 'utf8')) as { sessions: Record<string, unknown>[]; queues: Record<string, { held: boolean }[]> };
    await one.mgr.shutdown(500);
    // As a crash leaves it: the queue as it was, and no trace of the turn in flight.
    for (const r of crashed.sessions) delete r.inFlight;
    assert.ok(crashed.queues[child]!.every((q) => !q.held));
    await writeFile(s.file(), JSON.stringify(crashed));

    const two = await s.make(new FakeEngine());
    assert.equal(two.mgr.view(child)!.summary.interrupted, null);
    assert.deepEqual(queueOf(two.mgr, child).map((q) => q.heldBy), ['restart', 'restart', 'restart']);
    const list = await run(two.tool(boss), {});
    assert.match(list, /«Hija»[^\n]*idle/);
    assert.doesNotMatch(list, /turn cut/);
    await run(two.tool(boss), { to: 'Hija', text: 'tercera instrucción' });
    await until(() => received(two.engine, child).length === 1, 'one message');
    assert.deepEqual(received(two.engine, child), ['primera instrucción\n\nsegunda instrucción\n\ntercera instrucción']);
  } finally { await s.cleanup(); }
});

test('with the plan limit reached, what the restart lets go is held by the limit, with the new message after it', async () => {
  const s = await setup();
  try {
    const { one, boss, child } = await instructionHeldAtChild(s);
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine(), { limitedUntil: () => Date.now() + 3_600_000 });
    await two.mgr.send(child, 'tercera instrucción', 'after', 'Jefa');
    await settle(60);
    assert.deepEqual(received(two.engine, child), []);
    assert.deepEqual(queueOf(two.mgr, child).filter((q) => q.heldBy === 'limit').map((q) => q.text), ['primera instrucción', 'segunda instrucción', 'tercera instrucción']);
    void boss;
  } finally { await s.cleanup(); }
});

test('the list tells the coordinator how each session is: working, waiting for the user, idle', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine({ turns: { 'hold largo': [{ hold: true }] } }));
    const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina' });
    await settle(40);
    await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold largo', parentId: boss, name: 'Larga' });
    await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'corta', parentId: boss, name: 'Corta' });
    await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask', parentId: boss, name: 'Pide' });
    await settle(80);
    const list = await run(one.tool(boss), {});
    assert.match(list, /«Larga»[^\n]*working/);
    assert.match(list, /«Corta»[^\n]*idle/);
    assert.match(list, /«Pide»[^\n]*waiting for the user/);
  } finally { await s.cleanup(); }
});

test('a command the user sends goes alone: what the restart held from other sessions waits for the next message', async () => {
  const s = await setup();
  try {
    const { one, child } = await instructionHeldAtChild(s);
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    await two.mgr.send(child, '/compact', 'now');
    await until(() => received(two.engine, child).length === 1, 'the command');
    assert.deepEqual(received(two.engine, child), ['/compact']);
    assert.deepEqual(queueOf(two.mgr, child).map((q) => q.heldBy), ['restart', 'restart', 'restart']);
  } finally { await s.cleanup(); }
});

test('two messages at once: the second waits behind what the first let go, all in one message, in order', async () => {
  const s = await setup();
  try {
    const boss = await answersHeldAtCoordinator(s);
    const two = await s.make(new FakeEngine());
    await Promise.all([two.mgr.send(boss, 'respuesta tres', 'after', 'Tres'), two.mgr.send(boss, 'del usuario', 'after')]);
    await until(() => received(two.engine, boss).length >= 1, 'a message');
    await settle(40);
    assert.equal(received(two.engine, boss).length, 1, 'one message');
    const [msg] = received(two.engine, boss);
    const order = ['Done: uno', 'Done: dos', 'respuesta tres', 'del usuario'].map((x) => msg!.indexOf(x));
    assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!)), msg ?? '');
  } finally { await s.cleanup(); }
});

test('an answer and, at once, a message of the user «now»: what the restart held still goes before the user’s', async () => {
  const s = await setup();
  try {
    const boss = await answersHeldAtCoordinator(s);
    const two = await s.make(new FakeEngine());
    await Promise.all([two.mgr.send(boss, 'respuesta tres', 'after', 'Tres'), two.mgr.send(boss, 'del usuario', 'now')]);
    await until(() => received(two.engine, boss).join('\n').includes('del usuario'), 'the user’s message');
    const all = received(two.engine, boss).join('\n');
    const order = ['Done: uno', 'Done: dos', 'respuesta tres', 'del usuario'].map((x) => all.indexOf(x));
    assert.ok(order.every((at, i) => at >= 0 && (i === 0 || at > order[i - 1]!)), all);
  } finally { await s.cleanup(); }
});

test('a process that cannot start: nothing goes, what the restart held is held again and still goes first next time', async () => {
  const s = await setup();
  try {
    const { one, boss, child } = await instructionHeldAtChild(s);
    await one.mgr.shutdown(500);
    const engine = new FakeEngine();
    engine.launchFails = true;
    const two = await s.make(engine);
    const tool = two.tool(boss);
    assert.match(await run(tool, { to: 'Hija', text: 'tercera instrucción' }), /could not take it/);
    assert.deepEqual(queueOf(two.mgr, child).map((q) => [q.text, q.heldBy]), [['primera instrucción', 'restart'], ['nota de la persona', 'restart'], ['segunda instrucción', 'restart']]);
    engine.launchFails = false;
    // A failed launch closes the session (as before): writing to it opens it again.
    await two.mgr.send(child, 'tercera instrucción', 'after', 'Jefa');
    await until(() => received(engine, child).length === 1, 'one message');
    assert.deepEqual(received(engine, child), ['primera instrucción\n\nsegunda instrucción\n\ntercera instrucción']);
  } finally { await s.cleanup(); }
});

test('under the plan limit the coordinator is told its message waits for the limit, not that it went', async () => {
  const s = await setup();
  try {
    const { one, boss } = await instructionHeldAtChild(s);
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine(), { limitedUntil: () => Date.now() + 3_600_000 });
    const out = await run(two.tool(boss), { to: 'Hija', text: 'tercera instrucción' });
    assert.match(out, /held by the plan limit/);
    assert.match(out, /2 earlier messages held by the restart wait first/);
  } finally { await s.cleanup(); }
});
