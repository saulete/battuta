import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { CoordinatorCap } from '../src/core/coordinator-cap.ts';
import { ResumeSlots } from '../src/core/restart-prep.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A prepared restart, the sessions' side: the notice to those working, the marks, the
 * «Detenida por el reinicio» card, and resuming by themselves at the next start, paced and only once.
 */

const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };
type Extra = Partial<ConstructorParameters<typeof SessionManager>[0]>;
const es = makeT('es');
const HOUR = 3_600_000;

async function setup() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const managers: SessionManager[] = [];
  let n = 100;
  let clock = 1_800_000_000_000;
  const make = async (engine: FakeEngine, extra: Extra = {}) => {
    const cap = new CoordinatorCap();
    const mgr = new SessionManager({
      engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0', publish: () => {},
      newId: () => `00000000-0000-4000-8000-000000000${++n}`, t: es, now: () => clock,
      coordination: { spend: (id) => cap.spend(id), takeCopies: (id) => cap.takeCopies(id) }, ...extra,
    });
    await mgr.load();
    managers.push(mgr);
    return { mgr, engine, cap };
  };
  return {
    dir, make, tick: (ms: number) => { clock += ms; },
    file: () => join(dir, 'sessions.json'),
    cleanup: async () => { for (const m of managers) await m.flush(); await rules.flush(); await cleanup(); },
  };
}

const received = (engine: FakeEngine, id: string) => engine.sessions.filter((f) => f.opts.sessionId === id).flatMap((f) => f.received);
const fakeOf = (engine: FakeEngine, id: string) => engine.sessions.filter((f) => f.opts.sessionId === id).at(-1)!;
const holding = () => new FakeEngine({ turns: { 'hold': [{ hold: true }] } });
const resume = (mgr: SessionManager, extra: Partial<Parameters<SessionManager['resumeAfterRestart']>[0]> = {}) =>
  mgr.resumeAfterRestart({ maxAgeMs: 72 * HOUR, max: 8, slots: new ResumeSlots(2), ...extra });

/** Three sessions working; prepared, told to stop, they stop; the restart goes ahead. */
async function threeStopped(s: Awaited<ReturnType<typeof setup>>) {
  let closed = false;
  const one = await s.make(holding(), { inGit: async () => true, closedToNew: () => closed });
  const ids: string[] = [];
  for (const name of ['Uno', 'Dos', 'Tres']) ids.push(await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: `hold ${name}`, name }));
  await settle(40);
  // What the user left «Al acabar» in one of them: it goes after the resumed turn.
  await one.mgr.send(ids[0]!, 'después, revisa los tests', 'after');
  closed = true;
  const marked = await one.mgr.prepareForRestart('r1');
  assert.deepEqual([...marked].sort(), [...ids].sort());
  for (const id of ids) assert.match(received(one.engine, id).at(-1)!, /Battuta va a reiniciarse[\s\S]*commit/);
  for (const id of ids) fakeOf(one.engine, id).release();
  await until(() => ids.every((id) => one.mgr.view(id)!.summary.state === 'idle'), 'the three stopped');
  await one.mgr.restartGoes('r1');
  await one.mgr.shutdown(500);
  return ids;
}

test('a draft\'s trial is not prepared for a restart', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const trial = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold trial', automation: { kind: 'routine', role: 'trial', sessionId: '00000000-0000-4000-8000-000000000061', trialId: 't1' } });
    await settle(40);
    assert.deepEqual(await one.mgr.prepareForRestart('r1'), [], 'it is not told to finish nor marked');
    assert.equal(one.mgr.view(trial)!.summary.interrupted, null);
  } finally { await s.cleanup(); }
});

test('three working sessions: told to stop, they stop, and at the next start the three go on, with nothing lost', async () => {
  const s = await setup();
  try {
    const ids = await threeStopped(s);
    const two = await s.make(new FakeEngine());
    for (const id of ids) assert.equal(two.mgr.view(id)!.summary.cutBy, 'prepared', 'the card says it was stopped for the restart');
    const done = await resume(two.mgr);
    assert.deepEqual([...done.resumed].sort(), [...ids].sort());
    await until(() => ids.every((id) => received(two.engine, id).length >= 1), 'the three resumed');
    for (const id of ids) assert.match(received(two.engine, id)[0]!, /Battuta se ha reiniciado[\s\S]*si ya habías terminado/);
    await until(() => received(two.engine, ids[0]!).length === 2, 'what the user left, after the resumed turn');
    assert.equal(received(two.engine, ids[0]!)[1], 'después, revisa los tests');
    for (const id of ids) assert.equal(two.mgr.view(id)!.summary.interrupted, null, 'the card went with the message');
    const saved = JSON.parse(await readFile(s.file(), 'utf8')) as { restartDone?: unknown; sessions: { resumeAfterRestart?: unknown }[] };
    assert.equal(saved.restartDone, undefined);
    assert.ok(saved.sessions.every((r) => r.resumeAfterRestart === undefined));
  } finally { await s.cleanup(); }
});

test('the notice says nothing of commits in a folder without git, and shows as Battuta’s in the chat', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding(), { inGit: async () => false });
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    const notice = received(one.engine, id).at(-1)!;
    assert.match(notice, /Battuta va a reiniciarse/);
    assert.doesNotMatch(notice, /commit/);
    const item = one.mgr.view(id)!.items.filter((x) => x.kind === 'user').at(-1) as { origin: string };
    assert.equal(item.origin, 'system');
    fakeOf(one.engine, id).release();
    await settle(20);
    await one.mgr.shutdown(500);
  } finally { await s.cleanup(); }
});

test('the notice does not let go what an earlier restart held from other sessions', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'coordina', name: 'Jefa' });
    await settle(40);
    const child = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold uno', parentId: boss });
    await settle(40);
    await one.mgr.send(child, 'instrucción vieja', 'after', 'Jefa');
    await one.mgr.shutdown(500);
    const two = await s.make(holding());
    // Working again on something of the user's (a command, which lets nothing go), then prepared.
    await two.mgr.send(child, '/hold', 'now');
    await settle(40);
    assert.deepEqual(two.mgr.view(child)!.summary.queue.map((q) => q.heldBy), ['restart']);
    await two.mgr.prepareForRestart('r2');
    assert.match(received(two.engine, child).at(-1)!, /Battuta va a reiniciarse/);
    assert.deepEqual(two.mgr.view(child)!.summary.queue.map((q) => [q.text, q.held, q.heldBy]), [['instrucción vieja', true, 'restart']]);
    fakeOf(two.engine, child).release();
    await settle(20);
    await two.mgr.shutdown(500);
  } finally { await s.cleanup(); }
});

test('a session waiting for the user gets no notice nor an answer, and is asked to ask again', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask algo' });
    await until(() => one.mgr.view(id)!.summary.state === 'requires_action', 'the ask');
    const before = received(one.engine, id).length;
    assert.deepEqual(await one.mgr.prepareForRestart('r1'), [id]);
    assert.equal(received(one.engine, id).length, before, 'no notice');
    assert.equal(one.mgr.view(id)!.summary.asks.length, 1, 'not answered');
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    await resume(two.mgr);
    await until(() => received(two.engine, id).length === 1, 'resumed');
    assert.match(received(two.engine, id)[0]!, /vuelve a pedir/i);
  } finally { await s.cleanup(); }
});

test('cancelled: the marks go, and the sessions that stopped are told to go on', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    fakeOf(one.engine, id).release();
    await until(() => one.mgr.view(id)!.summary.state === 'idle', 'stopped');
    const before = received(one.engine, id).length;
    await one.mgr.cancelRestart('r1');
    await until(() => received(one.engine, id).length === before + 1, 'told to go on');
    assert.match(received(one.engine, id).at(-1)!, /reinicio de Battuta se canceló/);
    await one.mgr.flush();
    const saved = JSON.parse(await readFile(s.file(), 'utf8')) as { sessions: { resumeAfterRestart?: unknown }[] };
    assert.ok(saved.sessions.every((r) => r.resumeAfterRestart === undefined));
  } finally { await s.cleanup(); }
});

test('a prepared restart that never went ahead (a crash while preparing) resumes nothing and leaves no mark', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr)).resumed, []);
    assert.equal(received(two.engine, id).length, 0);
    assert.notEqual(two.mgr.view(id)!.summary.interrupted, null, 'its manual card is there');
    await two.mgr.flush();
    const saved = JSON.parse(await readFile(s.file(), 'utf8')) as { sessions: { resumeAfterRestart?: unknown }[] };
    assert.ok(saved.sessions.every((r) => r.resumeAfterRestart === undefined));
  } finally { await s.cleanup(); }
});

test('the marks are cleared before anything is sent: a crash right then leaves the card, and the next start resumes nothing', async () => {
  const s = await setup();
  try {
    const ids = await threeStopped(s);
    const engine = new FakeEngine();
    engine.launchFails = true;
    const two = await s.make(engine);
    // The file as a crash right after the marks were cleared would leave it.
    let atCrash = '';
    const done = await resume(two.mgr, { afterClear: async () => { atCrash = await readFile(s.file(), 'utf8'); } });
    assert.deepEqual(done.resumed, []);
    await two.mgr.flush();
    await writeFile(s.file(), atCrash);
    const three = await s.make(new FakeEngine());
    assert.deepEqual((await resume(three.mgr)).resumed, []);
    for (const id of ids) assert.equal(three.mgr.view(id)!.summary.cutBy, 'prepared', '«Seguir» is still there');
  } finally { await s.cleanup(); }
});

test('too old to resume by itself (closed on Friday, opened on Monday): the cards stay, manual', async () => {
  const s = await setup();
  try {
    const ids = await threeStopped(s);
    s.tick(73 * HOUR);
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr)).resumed, []);
    for (const id of ids) assert.equal(two.mgr.view(id)!.summary.cutBy, 'prepared');
  } finally { await s.cleanup(); }
});

test('at most eight per person; those past it keep their card; those that answer go before their coordinator', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const boss = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold coordina', name: 'Jefa' });
    await settle(20);
    const ids = [boss];
    for (let i = 0; i < 9; i++) { ids.push(await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: `hold ${i}`, parentId: i < 2 ? boss : undefined })); await settle(10); }
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const engine = new FakeEngine();
    const two = await s.make(engine);
    const done = await resume(two.mgr);
    assert.equal(done.resumed.length, 8);
    const left = ids.filter((id) => !done.resumed.includes(id));
    assert.equal(left.length, 2);
    for (const id of left) assert.notEqual(two.mgr.view(id)!.summary.interrupted, null, 'its card stays');
    // The order they start in (two at a time): `resumed` is the order their messages ended, which two
    // started together can swap on a busy machine.
    const started = (id: string) => engine.sessions.findIndex((f) => f.opts.sessionId === id);
    assert.ok(started(boss) > started(ids[1]!) && started(boss) > started(ids[2]!), 'the two that answer to her go first');
    assert.ok(started(ids[1]!) >= 0 && started(ids[2]!) >= 0);
  } finally { await s.cleanup(); }
});

test('resume slots: at most N starting at once, and turns go round the people', async () => {
  const slots = new ResumeSlots(2);
  let running = 0;
  let most = 0;
  const order: string[] = [];
  const job = (who: string) => async () => { running++; most = Math.max(most, running); order.push(who); await new Promise((r) => setTimeout(r, 5)); running--; };
  await Promise.all([slots.run('ana', [job('a1'), job('a2'), job('a3')]), slots.run('luis', [job('l1'), job('l2')])]);
  assert.equal(most, 2);
  assert.deepEqual(order.slice(0, 4), ['a1', 'l1', 'a2', 'l2']);
});

test('Battuta stopping during the wait (Ctrl+C) is not the restart going ahead: nothing written, the plain card', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    const stopping = one.mgr.shutdown(500);
    await one.mgr.restartGoes('r1');
    await stopping;
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr)).resumed, []);
    assert.equal(two.mgr.view(id)!.summary.cutBy, undefined);
    assert.equal(two.mgr.view(id)!.summary.interrupted, 'hold algo', 'the cut turn says what was cut');
  } finally { await s.cleanup(); }
});

test('a card dealt with before its turn to resume («Seguir», or the session closed) is left alone', async () => {
  const s = await setup();
  try {
    const ids = await threeStopped(s);
    const two = await s.make(new FakeEngine());
    const done = await resume(two.mgr, { afterClear: async () => { await two.mgr.resendInterrupted(ids[0]!, true); await two.mgr.close(ids[1]!); } });
    assert.deepEqual(done.resumed, [ids[2]]);
    await until(() => received(two.engine, ids[0]!).length >= 1, 'its own «Seguir»');
    await settle(40);
    assert.equal(received(two.engine, ids[0]!).filter((m) => /Battuta se ha reiniciado/.test(m)).length, 1, 'one message, the prepared one');
    assert.equal(two.mgr.view(ids[1]!)!.summary.status, 'closed', 'not reopened');
  } finally { await s.cleanup(); }
});

test('answered during the wait: it is no longer asked to ask again', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask algo' });
    await until(() => one.mgr.view(id)!.summary.state === 'requires_action', 'the ask');
    await one.mgr.prepareForRestart('r1');
    await one.mgr.answer(id, one.mgr.view(id)!.summary.asks[0]!.id, { kind: 'permission', decision: 'allow' });
    one.mgr.followRestart('r1');
    await until(() => one.mgr.view(id)!.summary.state === 'idle', 'its turn ended');
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    await resume(two.mgr);
    await until(() => received(two.engine, id).length === 1, 'resumed');
    assert.match(received(two.engine, id)[0]!, /Battuta se ha reiniciado/);
    assert.doesNotMatch(received(two.engine, id)[0]!, /pregunta se perdió/);
  } finally { await s.cleanup(); }
});

test('a «Seguir» that cannot start keeps «Detenida por un reinicio», not a plain cut', async () => {
  const s = await setup();
  try {
    const ids = await threeStopped(s);
    const engine = new FakeEngine();
    engine.launchFails = true;
    const two = await s.make(engine);
    await assert.rejects(two.mgr.resendInterrupted(ids[2]!, true));
    assert.equal(two.mgr.view(ids[2]!)!.summary.cutBy, 'prepared');
  } finally { await s.cleanup(); }
});

test('cancelled while the notices go out: a late notice never lands', async () => {
  const s = await setup();
  try {
    let gitAnswers: (v: boolean) => void = () => {};
    const one = await s.make(holding(), { inGit: () => new Promise<boolean>((r) => { gitAnswers = r; }) });
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    const before = received(one.engine, id).length;
    const preparing = one.mgr.prepareForRestart('r1');
    await settle(5);
    await one.mgr.cancelRestart('r1');
    gitAnswers(true);
    await preparing;
    await settle(20);
    assert.equal(received(one.engine, id).length, before);
    fakeOf(one.engine, id).release();
    await settle(20);
  } finally { await s.cleanup(); }
});

test('a restart that did not restart after going ahead leaves no card, mark nor tag behind', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    fakeOf(one.engine, id).release();
    await until(() => one.mgr.view(id)!.summary.state === 'idle', 'stopped');
    await one.mgr.restartGoes('r1');
    assert.equal(one.mgr.view(id)!.summary.cutBy, 'prepared');
    await one.mgr.cancelRestart('r1');
    assert.equal(one.mgr.view(id)!.summary.cutBy, undefined);
    assert.equal(one.mgr.view(id)!.summary.interrupted, null);
  } finally { await s.cleanup(); }
});

test('what an earlier, unprepared restart held from the user is not sent by resuming: it still waits for the user', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold uno' });
    await settle(40);
    await one.mgr.send(id, 'vieja', 'after');
    await one.mgr.shutdown(500);
    let closed = false;
    const two = await s.make(holding(), { closedToNew: () => closed });
    await two.mgr.send(id, '/hold', 'now');
    await settle(40);
    closed = true;
    await two.mgr.prepareForRestart('r1');
    await two.mgr.send(id, 'nueva', 'after');
    fakeOf(two.engine, id).release();
    await until(() => two.mgr.view(id)!.summary.state === 'idle', 'stopped');
    await two.mgr.restartGoes('r1');
    await two.mgr.shutdown(500);
    const three = await s.make(new FakeEngine());
    await resume(three.mgr);
    await until(() => received(three.engine, id).length === 2, 'the resumed turn and what was left before it');
    assert.equal(received(three.engine, id)[1], 'nueva');
    assert.deepEqual(three.mgr.view(id)!.summary.queue.map((q) => [q.text, q.heldBy]), [['vieja', 'restart']]);
  } finally { await s.cleanup(); }
});

test('an older Battuta reading the new fields keeps every record and message (it only drops what it does not know)', async () => {
  const { SessionRecordSchema, QueuedSchema, SessionsFileSchema } = await import('../src/core/sessions-file.ts');
  const record = {
    id: '00000000-0000-4000-8000-000000000001', projectPath: '/p', cwd: '/p', name: 'x', nameSource: 'user', permissionMode: 'default',
    status: 'open', origin: 'battuta', totalCostUsd: 0, createdAt: 1, updatedAt: 1, interruptedByRestart: true,
    stoppedForRestart: true, resumeAfterRestart: { id: 'r1', asking: true },
  };
  const older = SessionRecordSchema.omit({ stoppedForRestart: true, resumeAfterRestart: true }).safeParse(record);
  assert.ok(older.success, 'not set aside');
  assert.equal((older.data as Record<string, unknown>).interruptedByRestart, true, 'its plain «Turno cortado» card');
  assert.ok(QueuedSchema.omit({ battuta: true, afterResume: true }).safeParse({ id: 'q', text: 't', held: true, heldBy: 'restart', createdAt: 1, battuta: true, afterResume: true }).success);
  assert.ok(SessionsFileSchema.omit({ restartDone: true }).safeParse({ version: 1, sessions: [], restartDone: { id: 'r1', at: 1 } }).success);
});

test('not resumed (too old): what the user left loses its tag and waits for them, also at a later restart', async () => {
  const s = await setup();
  try {
    const ids = await threeStopped(s);
    s.tick(13 * HOUR);
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr, { maxAgeMs: 12 * HOUR })).resumed, []);
    assert.deepEqual(two.mgr.view(ids[0]!)!.summary.queue.map((q) => [q.text, q.heldBy, q.afterResume]), [['después, revisa los tests', 'restart', undefined]]);
  } finally { await s.cleanup(); }
});

test('one that started asking after the notice is asked to ask again', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine({ turns: { 'hold luego ask': [{ hold: true }, { permission: { toolName: 'Bash', input: { command: 'ls' } } }] } }));
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold luego ask' });
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    fakeOf(one.engine, id).release();
    await until(() => one.mgr.view(id)!.summary.state === 'requires_action', 'it asks');
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    await resume(two.mgr);
    await until(() => received(two.engine, id).length === 1, 'resumed');
    assert.match(received(two.engine, id)[0]!, /vuelve a pedir/i);
  } finally { await s.cleanup(); }
});

test('a session still starting when the restart is prepared is marked, and told once its process is up', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await settle(40);
    await one.mgr.shutdown(500);
    const engine = new FakeEngine({ turns: { 'hold': [{ hold: true }] } });
    engine.launchDelayMs = 50;
    const two = await s.make(engine);
    const sending = two.mgr.send(id, 'hold sigue', 'now');
    await until(() => two.mgr.view(id)!.summary.state === 'starting', 'starting');
    assert.equal(engine.sessions.length, 0, 'no process yet');
    assert.deepEqual(await two.mgr.prepareForRestart('r1'), [id]);
    await sending;
    await until(() => received(engine, id).length === 2, 'its message, then the notice');
    assert.equal(received(engine, id)[0], 'hold sigue');
    assert.match(received(engine, id)[1]!, /Battuta va a reiniciarse/);
    fakeOf(engine, id).release();
    await settle(20);
  } finally { await s.cleanup(); }
});

test('after a deploy, one waiting for the user is not marked: it keeps its card for when someone is there', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask algo' });
    await until(() => one.mgr.view(id)!.summary.state === 'requires_action', 'the ask');
    assert.deepEqual(await one.mgr.prepareForRestart('r1', { markAsking: false }), [id], 'marked, in case it is answered meanwhile');
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr)).resumed, []);
    assert.notEqual(two.mgr.view(id)!.summary.interrupted, null, 'its card');
  } finally { await s.cleanup(); }
});

test('after a deploy, one answered during the wait is told to stop and resumed as one working', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine({ turns: { 'ask y sigue': [{ permission: { toolName: 'Bash', input: { command: 'ls' } } }, { hold: true }] } }));
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask y sigue' });
    await until(() => one.mgr.view(id)!.summary.state === 'requires_action', 'the ask');
    await one.mgr.prepareForRestart('r1', { markAsking: false });
    await one.mgr.answer(id, one.mgr.view(id)!.summary.asks[0]!.id, { kind: 'permission', decision: 'allow' });
    await until(() => one.mgr.view(id)!.summary.state === 'running', 'working again');
    one.mgr.followRestart('r1');
    await until(() => /Battuta va a reiniciarse/.test(received(one.engine, id).at(-1) ?? ''), 'told to stop');
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr)).resumed, [id]);
  } finally { await s.cleanup(); }
});

test('a deploy taking over a prepared restart: one still waiting for the user keeps its card, not resumed', async () => {
  const s = await setup();
  try {
    const one = await s.make(new FakeEngine());
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask algo' });
    await until(() => one.mgr.view(id)!.summary.state === 'requires_action', 'the ask');
    assert.deepEqual(await one.mgr.prepareForRestart('r1'), [id]);
    one.mgr.restartAdopted('r1');
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr)).resumed, []);
    assert.notEqual(two.mgr.view(id)!.summary.interrupted, null, 'its card');
  } finally { await s.cleanup(); }
});

test('a routine’s run is neither told nor marked', async () => {
  const s = await setup();
  try {
    const one = await s.make(holding());
    const run = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold rutina', routineId: 'rut-1' });
    await settle(40);
    const before = received(one.engine, run).length;
    assert.deepEqual(await one.mgr.prepareForRestart('r1'), []);
    assert.equal(received(one.engine, run).length, before);
    fakeOf(one.engine, run).release();
    await settle(20);
  } finally { await s.cleanup(); }
});

// What the session proposed and nobody answered is lost with the restart; the message that
// resumes it says which, so it proposes them again if still needed, in the same turn.
const lostOf = (map: Record<string, string[]>) => ({ lostProposalsOf: (id: string) => map[id] ?? [] });
type Saved = { sessions: { lostProposals?: unknown }[] };

test('a resumed session is told, in the same message, which of its proposals were lost unanswered', async () => {
  const s = await setup();
  try {
    let closed = false;
    const lost: Record<string, string[]> = {};
    const one = await s.make(holding(), { inGit: async () => true, closedToNew: () => closed, ...lostOf(lost) });
    const a = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold uno', name: 'Uno' });
    const b = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold dos', name: 'Dos' });
    await settle(40);
    closed = true;
    await one.mgr.prepareForRestart('r1');
    for (const id of [a, b]) fakeOf(one.engine, id).release();
    await until(() => [a, b].every((id) => one.mgr.view(id)!.summary.state === 'idle'), 'stopped');
    lost[a] = ['textos', '/battuta:resumen'];
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(500);
    const two = await s.make(new FakeEngine());
    await resume(two.mgr);
    await until(() => [a, b].every((id) => received(two.engine, id).length >= 1), 'resumed');
    const msg = received(two.engine, a)[0]!;
    assert.match(msg, /Battuta se ha reiniciado/);
    assert.ok(msg.includes(es('engine.lostProposalsMany', { list: '«textos», «/battuta:resumen»' })), msg);
    assert.equal(received(two.engine, b)[0], es('engine.resumeAfterPrepared'), 'nothing lost: the message as before');
    await two.mgr.flush();
    const saved = JSON.parse(await readFile(s.file(), 'utf8')) as Saved;
    assert.ok(saved.sessions.every((r) => r.lostProposals === undefined), 'said once: it goes with the message');
  } finally { await s.cleanup(); }
});

test('one waiting for the user and one cut by the stop are told too; after a close, as well', async () => {
  const s = await setup();
  try {
    const lost: Record<string, string[]> = {};
    const one = await s.make(holding(), lostOf(lost));
    const asking = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'ask algo' });
    const working = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await until(() => one.mgr.view(asking)!.summary.state === 'requires_action', 'the ask');
    await settle(40);
    await one.mgr.prepareForRestart('r1', { kind: 'close' });
    lost[asking] = ['informe'];
    lost[working] = ['tests'];
    await one.mgr.restartGoes('r1', 'close');
    // Still working: cut by the stop, as «Cerrar ya» does.
    await one.mgr.shutdown(200);
    const two = await s.make(new FakeEngine());
    await resume(two.mgr);
    await until(() => [asking, working].every((id) => received(two.engine, id).length >= 1), 'resumed');
    assert.ok(received(two.engine, asking)[0]!.includes(es('engine.lostProposalsOne', { list: '«informe»' })), received(two.engine, asking)[0] ?? '');
    assert.match(received(two.engine, asking)[0]!, /se cerró/);
    assert.ok(received(two.engine, working)[0]!.includes(es('engine.lostProposalsOne', { list: '«tests»' })), received(two.engine, working)[0] ?? '');
  } finally { await s.cleanup(); }
});

test('«Seguir» says it too, also after one that could not start; a cancelled restart keeps nothing', async () => {
  const s = await setup();
  try {
    const lost: Record<string, string[]> = {};
    const one = await s.make(holding(), lostOf(lost));
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    await one.mgr.prepareForRestart('r0');
    lost[id] = ['textos'];
    // Went ahead and then did not restart (an update that failed): undone as a cancel.
    await one.mgr.restartGoes('r0');
    await one.mgr.flush();
    assert.deepEqual((JSON.parse(await readFile(s.file(), 'utf8')) as Saved).sessions.map((r) => r.lostProposals), [['textos']], 'noted when it went ahead');
    await one.mgr.cancelRestart('r0');
    await one.mgr.flush();
    let saved = JSON.parse(await readFile(s.file(), 'utf8')) as Saved;
    assert.ok(saved.sessions.every((r) => r.lostProposals === undefined), 'cancelled: nothing kept');
    // Ctrl+C with a proposal waiting: the cut card, and its «Seguir» names the proposal.
    await one.mgr.shutdown(200);
    const engine = new FakeEngine();
    engine.launchFails = true;
    const two = await s.make(engine);
    await assert.rejects(two.mgr.resendInterrupted(id, true));
    await two.mgr.flush();
    saved = JSON.parse(await readFile(s.file(), 'utf8')) as Saved;
    assert.deepEqual(saved.sessions.map((r) => r.lostProposals), [['textos']], 'a failed «Seguir» keeps it');
    await two.mgr.shutdown(200);
    const three = await s.make(new FakeEngine());
    await three.mgr.resendInterrupted(id, true);
    await until(() => received(three.engine, id).length === 1, 'sent');
    assert.ok(received(three.engine, id)[0]!.includes(es('engine.lostProposalsOne', { list: '«textos»' })));
  } finally { await s.cleanup(); }
});

test('a card of an earlier restart keeps the names it lost through a later stop, and «Seguir» says them', async () => {
  const s = await setup();
  try {
    const lost: Record<string, string[]> = {};
    const one = await s.make(holding(), lostOf(lost));
    const id = await one.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold algo' });
    await settle(40);
    await one.mgr.prepareForRestart('r1');
    fakeOf(one.engine, id).release();
    await until(() => one.mgr.view(id)!.summary.state === 'idle', 'stopped');
    lost[id] = ['textos'];
    await one.mgr.restartGoes('r1');
    await one.mgr.shutdown(200);
    // Not resumed (too old): the card stays; another stop with nothing waiting in memory.
    s.tick(13 * HOUR);
    const two = await s.make(new FakeEngine());
    assert.deepEqual((await resume(two.mgr, { maxAgeMs: 12 * HOUR })).resumed, []);
    await two.mgr.shutdown(200);
    const three = await s.make(new FakeEngine());
    await three.mgr.resendInterrupted(id, true);
    await until(() => received(three.engine, id).length === 1, 'sent');
    assert.ok(received(three.engine, id)[0]!.includes(es('engine.lostProposalsOne', { list: '«textos»' })), received(three.engine, id)[0] ?? '');
  } finally { await s.cleanup(); }
});
