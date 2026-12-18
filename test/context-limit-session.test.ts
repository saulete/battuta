import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SessionManager, type SessionManagerDeps } from '../src/core/sessions.ts';
import { FakeEngine, OPENCODE_COMPACT, type FakeScript, type FakeSession } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { CAPABILITIES, type CapabilityTable } from '../src/shared/assistants.ts';
import type { ContextLimit } from '../src/shared/context-limit.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Tamaño máximo de conversación» (spec 6), through the session manager and the fake engine: at the
 * end of a turn that leaves the context at 80 % of the person's size or more, Battuta sends the
 * assistant's command to summarise, before anything that waits; the summary is not an answer.
 * The fake's context starts at 390K and each turn adds 10K: the first turn ends at 400K, the 80 %
 * of 500K.
 */
const t = makeT('es');
type Turn = Parameters<NonNullable<SessionManagerDeps['onTurn']>>[0];

interface Setup {
  size?: ContextLimit | null;
  caps?: CapabilityTable;
  limited?: () => number | null;
  closedToNew?: () => boolean;
  home?: string;
  spend?: (id: string) => boolean;
  script?: FakeScript;
}

async function setup(o: Setup = {}) {
  const { dir, cleanup } = await tempDir();
  const home = o.home ?? dir;
  const rules = new PermissionRules(home);
  await rules.load();
  const fake = new FakeEngine(o.script ?? null);
  fake.context = { ...fake.context, start: 390_000, perTurn: 10_000 };
  const oc = new FakeEngine();
  oc.context = { ...oc.context, compact: { ...OPENCODE_COMPACT } };
  const notified: string[] = [];
  const turns: Turn[] = [];
  const spent: string[] = [];
  const timers: { run: () => void; ms: number; cancelled: boolean }[] = [];
  const s = { size: (o.size === undefined ? 500_000 : o.size) as ContextLimit | null, clock: 1000 };
  let n = 0;
  const mgr = new SessionManager({
    engine: fake, engines: { opencode: oc }, home, rules, notify: (x) => notified.push(x.body), env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`, t, now: () => s.clock,
    assistantLaunch: async () => ({ env: {} }),
    onTurn: (x) => turns.push(x),
    ...(o.limited ? { limitedUntil: o.limited } : {}),
    ...(o.closedToNew ? { closedToNew: o.closedToNew } : {}),
    coordination: { spend: (id) => { spent.push(id); return o.spend ? o.spend(id) : true; }, takeCopies: () => [] },
    ...(o.caps ? { capabilities: o.caps } : {}),
    contextLimit: {
      size: () => s.size,
      timer: (run, ms) => { const x = { run, ms, cancelled: false }; timers.push(x); return { cancel: () => { x.cancelled = true; } }; },
    },
  });
  await mgr.load();
  const done = async () => { await mgr.shutdown(500).catch(() => {}); await mgr.flush(); await rules.flush(); await cleanup(); };
  /** The fake session of a Battuta session. */
  const of = (engine: FakeEngine, id: string): FakeSession => engine.sessions.findLast((x) => x.opts.sessionId === id)!;
  /** What the fake process of a session received, in order (nothing before it starts). */
  const got = (id: string, engine: FakeEngine = fake): string[] => engine.sessions.findLast((x) => x.opts.sessionId === id)?.received ?? [];
  const create = (text: string, assistant: 'claude-code' | 'opencode' = 'claude-code') => mgr.create({ cwd: dir, permissionMode: 'default', text, assistant });
  const view = (id: string) => mgr.view(id)!;
  const idle = (id: string, what: string) => until(() => view(id).summary.state === 'idle' && !view(id).summary.queue.some((q) => !q.held), what);
  return { dir, home, fake, oc, mgr, notified, turns, spent, timers, s, done, of, got, create, view, idle };
}

const users = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: 'user' }> => i.kind === 'user').map((i) => i.text);
const turnRows = (items: ChatItem[]) => items.filter((i) => i.kind === 'turn');
const notices = (items: ChatItem[], kind: string) => items.filter((i): i is Extract<ChatItem, { kind: 'notice' }> => i.kind === 'notice' && i.notice === kind);
const infos = (items: ChatItem[]) => notices(items, 'info').map((i) => i.text);
/** The fake really is holding its turn or summary open, so release() reaches it. */
const held = (engine: FakeEngine, id: string) => until(() => engine.sessions.findLast((x) => x.opts.sessionId === id)?.isHeld() === true, 'the fake holding the turn open');
/** A turn kept open, a message queued «Al acabar» behind it, and the turn let go: the queue goes once Battuta is done. */
async function behind(x: Awaited<ReturnType<typeof setup>>, id: string, text = 'después') {
  await until(() => x.view(id).summary.state === 'running', 'the turn runs');
  await x.mgr.send(id, text, 'after');
  await held(x.fake, id);
  x.of(x.fake, id).release();
  await until(() => x.got(id).includes(text), `«${text}» went`);
}

test('just at 80 %: Battuta asks for the summary right after the turn, and the chat shows only its notice', async () => {
  const x = await setup();
  try {
    const id = await x.create('hola');
    await until(() => notices(x.view(id).items, 'compact').length === 1 && x.view(id).summary.state === 'idle', 'summarised');
    assert.deepEqual(x.got(id), ['hola', '/compact']);
    const v = x.view(id);
    assert.deepEqual(users(v.items), ['hola'], 'no «/compact» and no summary in the chat');
    assert.equal(turnRows(v.items).length, 1, 'the summary has no turn row of its own');
    assert.equal(notices(v.items, 'compact')[0]!.text, '400000');
    assert.equal(notices(v.items, 'compact')[0]!.by, 'battuta', 'the notice says Battuta asked');
    assert.equal(v.summary.lastText, 'Done: hola', 'the card keeps the answer');
    assert.equal(v.summary.lastTurnOk, true);
    assert.deepEqual(x.notified, []);
    assert.deepEqual(x.turns.map((u) => u.costUsd), [0.002, 0.0008], 'its spend counts in Uso');
  } finally { await x.done(); }
});

test('below 80 %: nothing; what waits goes as today', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, start: 379_000 };
  try {
    const id = await x.create('hold hola');
    await behind(x, id);
    await x.idle(id, 'quiet');
    assert.deepEqual(x.got(id), ['hold hola', 'después']);
  } finally { await x.done(); }
});

test('without a limit (the default) nothing changes: no measure is waited for, the queue goes at once', async () => {
  const x = await setup({ size: null });
  x.fake.context = { ...x.fake.context, measuring: new Promise(() => {}) };
  try {
    const id = await x.create('hold hola');
    await behind(x, id);
    await x.idle(id, 'quiet');
    assert.deepEqual(x.got(id), ['hold hola', 'después']);
    assert.deepEqual(x.timers, [], 'no measure started');
  } finally { await x.done(); }
});

test('an assistant without contextLimit: nothing, and no notice even with a model that gives no measure', async () => {
  const caps: CapabilityTable = { ...CAPABILITIES, 'claude-code': { ...CAPABILITIES['claude-code'], contextLimit: false } };
  const x = await setup({ caps });
  x.fake.context = { ...x.fake.context, max: 0 };
  try {
    const id = await x.create('hold hola');
    await behind(x, id);
    await x.idle(id, 'quiet');
    assert.deepEqual(x.got(id), ['hold hola', 'después']);
    assert.deepEqual(infos(x.view(id).items), []);
  } finally { await x.done(); }
});

test('a model that gives no measure: one notice in that session, once, and the queue goes', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, max: 0 };
  try {
    const id = await x.create('hold hola');
    await behind(x, id);
    await x.idle(id, 'quiet');
    await x.mgr.send(id, 'otra', 'now');
    await until(() => x.view(id).summary.lastText === 'Done: otra', 'the second turn');
    await x.idle(id, 'quiet again');
    assert.deepEqual(infos(x.view(id).items), [t('engine.contextUnmeasured')], 'said once');
    assert.equal(x.got(id).includes('/compact'), false);
  } finally { await x.done(); }
});

test('«Al acabar» waiting when the turn ends: the summary first, then the message alone and intact', async () => {
  const x = await setup();
  try {
    const id = await x.create('hold hola');
    await behind(x, id, 'y ahora esto');
    await x.idle(id, 'quiet');
    assert.deepEqual(x.got(id), ['hold hola', '/compact', 'y ahora esto']);
    assert.equal(x.view(id).summary.lastText, 'Done: y ahora esto');
  } finally { await x.done(); }
});

test('while it summarises the session reads working; «Enviar ahora», a queued one sent now and another «Al acabar» wait and go after, in order', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, hold: true } };
  try {
    const id = await x.create('hola');
    await until(() => x.got(id).includes('/compact') && x.view(id).summary.state === 'running', 'summarising');
    assert.equal(x.view(id).summary.busySince !== null, true, 'working, as in any turn');
    await x.mgr.send(id, 'primero', 'after');
    await x.mgr.send(id, 'segundo', 'after');
    await x.mgr.send(id, 'ahora', 'now');
    const second = x.view(id).summary.queue.find((q) => q.text === 'segundo')!;
    await x.mgr.sendQueued(id, second.id);
    assert.deepEqual(x.view(id).summary.queue.map((q) => q.text), ['primero', 'segundo', 'ahora'], 'all wait, in their order');
    assert.deepEqual(x.got(id), ['hola', '/compact'], 'nothing reached the process meanwhile');
    await held(x.fake, id);
    x.of(x.fake, id).release();
    await x.idle(id, 'quiet');
    assert.deepEqual(x.got(id), ['hola', '/compact', 'primero\n\nsegundo\n\nahora']);
  } finally { await x.done(); }
});

test('«Detener» stops the summary: no failure said, and the queue is held as after any stopped turn', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, hold: true } };
  try {
    const id = await x.create('hola');
    await until(() => x.got(id).includes('/compact') && x.view(id).summary.state === 'running', 'summarising');
    await x.mgr.send(id, 'luego', 'after');
    await x.mgr.interrupt(id);
    await until(() => x.view(id).summary.state === 'idle', 'stopped');
    await until(() => x.view(id).summary.queue.every((q) => q.held), 'held');
    const v = x.view(id);
    assert.deepEqual(v.summary.queue.map((q) => [q.text, q.held]), [['luego', true]]);
    assert.deepEqual(infos(v.items), [], 'no «No se pudo resumir»');
    assert.deepEqual(x.notified, []);
    assert.equal(v.summary.lastTurnOk, true, 'the last real turn went well');
    assert.deepEqual(x.got(id), ['hola', '/compact'], 'not tried again');
  } finally { await x.done(); }
});

test('a failed, a stopped or a superseded turn is not summarised', async () => {
  const x = await setup();
  try {
    const failed = await x.create('fail');
    await until(() => x.view(failed).summary.lastTurnOk === false, 'failed');
    await x.mgr.send(failed, 'tras el fallo', 'after');
    await until(() => x.got(failed).includes('tras el fallo'), 'the queue went');
    assert.deepEqual(x.got(failed), ['fail', 'tras el fallo']);

    const stopped = await x.create('hold parar');
    await until(() => x.view(stopped).summary.state === 'running', 'running');
    await x.mgr.interrupt(stopped);
    await until(() => x.view(stopped).summary.state === 'idle', 'stopped');
    assert.deepEqual(x.got(stopped), ['hold parar']);

    // Superseded: «now» into a running turn; only the turn that took its place may be summarised.
    const taken = await x.create('hold primero');
    await until(() => x.view(taken).summary.state === 'running', 'running');
    await x.mgr.send(taken, 'en su lugar', 'now');
    await held(x.fake, taken);
    x.of(x.fake, taken).release();
    await x.idle(taken, 'quiet');
    assert.equal(x.got(taken).filter((r) => r === '/compact').length <= 1, true, 'at most one summary');
    assert.equal(x.got(taken).indexOf('/compact') === -1 || x.got(taken).indexOf('/compact') > x.got(taken).indexOf('en su lugar'), true);
  } finally { await x.done(); }
});

test('the plan limit, or Battuta closed to new work: no summary', async () => {
  const limited = await setup({ limited: () => Date.now() + 3_600_000 });
  try {
    const id = await limited.create('hola');
    await until(() => limited.view(id).summary.lastTurnOk === true && limited.view(id).summary.state === 'idle', 'the turn');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(limited.got(id), ['hola']);
  } finally { await limited.done(); }
  let closed = false;
  const shut = await setup({ closedToNew: () => closed });
  try {
    const id = await shut.create('hold hola');
    await until(() => shut.view(id).summary.state === 'running', 'running');
    await held(shut.fake, id);
    closed = true;
    shut.of(shut.fake, id).release();
    await until(() => shut.view(id).summary.state === 'idle', 'quiet');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(shut.got(id), ['hold hola']);
  } finally { await shut.done(); }
});

test('closed during the measure: nothing is summarised, nothing fails; asleep (its process gone): the same', async () => {
  const x = await setup();
  let answer!: () => void;
  x.fake.context = { ...x.fake.context, measuring: new Promise<void>((r) => { answer = r; }) };
  try {
    const id = await x.create('hola');
    await until(() => x.view(id).summary.lastTurnOk === true && x.timers.length === 1, 'measuring');
    await x.mgr.close(id);
    answer();
    await until(() => x.timers[0]!.cancelled, 'the measure answered');
    assert.deepEqual(x.got(id), ['hola']);

    let again!: () => void;
    x.fake.context = { ...x.fake.context, measuring: new Promise<void>((r) => { again = r; }) };
    const other = await x.create('hola otra vez');
    await until(() => x.view(other).summary.lastTurnOk === true && x.timers.length === 2, 'measuring the second');
    await x.of(x.fake, other).handle.close();
    await until(() => x.view(other).summary.state === 'dormant', 'asleep');
    again();
    await until(() => x.timers[1]!.cancelled, 'the second measure answered');
    assert.deepEqual(x.got(other), ['hola otra vez']);
    await x.mgr.send(other, 'despierta', 'now');
    await until(() => x.view(other).summary.lastText === 'Done: despierta', 'the next message wakes it as always');
  } finally { await x.done(); }
});

test('a measure that never answers: after 10 s the queue goes, without a summary', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, measuring: new Promise(() => {}) };
  try {
    const id = await x.create('hold hola');
    await until(() => x.view(id).summary.state === 'running', 'running');
    await x.mgr.send(id, 'después', 'after');
    await held(x.fake, id);
    x.of(x.fake, id).release();
    await until(() => x.timers.length === 1, 'measuring');
    assert.equal(x.timers[0]!.ms, 10_000);
    assert.deepEqual(x.got(id), ['hold hola'], 'the queue waits for the measure');
    x.timers[0]!.run();
    await until(() => x.got(id).includes('después'), 'the queue went');
    assert.deepEqual(x.got(id), ['hold hola', 'después']);
  } finally { await x.done(); }
});

test('still above 80 % after summarising: one notice, no second summary until the next real turn', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, leaves: 450_000 } };
  try {
    const id = await x.create('hola');
    await until(() => infos(x.view(id).items).length === 1, 'the notice');
    await x.idle(id, 'quiet');
    assert.deepEqual(infos(x.view(id).items), [t('engine.contextStillOver')]);
    assert.deepEqual(x.got(id), ['hola', '/compact']);
    await x.mgr.send(id, 'otra', 'now');
    await until(() => x.got(id).length === 4, 'the next real turn and its summary');
    assert.deepEqual(x.got(id), ['hola', '/compact', 'otra', '/compact'], 'at most one per real turn');
  } finally { await x.done(); }
});

test('after a summary the measure is unknown until the assistant reports it again: no notice', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...OPENCODE_COMPACT } };
  try {
    const id = await x.create('hold hola');
    await behind(x, id);
    await x.idle(id, 'quiet');
    assert.deepEqual(x.got(id), ['hold hola', '/compact', 'después']);
    assert.deepEqual(infos(x.view(id).items), []);
  } finally { await x.done(); }
});

test('the summary fails: said once, no «Te toca», not tried again, and the queue goes', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, fails: true } };
  try {
    const id = await x.create('hold hola');
    await behind(x, id);
    await x.idle(id, 'quiet');
    // Not tried again before what waited: the next real turn is measured as any other.
    assert.deepEqual(x.got(id).slice(0, 3), ['hold hola', '/compact', 'después']);
    assert.equal(infos(x.view(id).items)[0], t('engine.contextSummaryFailed'));
    assert.deepEqual(x.notified, []);
    assert.equal(x.view(id).summary.lastTurnOk, true);
  } finally { await x.done(); }
});

test('the summary is no answer: the card, «Para ver» and «último turno» stay as the real turn left them', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, hold: true } };
  try {
    const id = await x.create('hola');
    await held(x.fake, id);
    const before = x.view(id).summary;
    x.s.clock = 9000;
    x.of(x.fake, id).release();
    await until(() => notices(x.view(id).items, 'compact').length === 1 && x.view(id).summary.state === 'idle', 'summarised');
    const after = x.view(id).summary;
    assert.equal(after.lastText, before.lastText);
    assert.equal(after.lastTurnAt, before.lastTurnAt, '«Para ver» unchanged');
    assert.equal(after.updatedAt, before.updatedAt);
    assert.equal(after.lastTurnOk, true);
    assert.equal(x.turns.length, 2);
  } finally { await x.done(); }
});

test('a coordinator summarising when an answer of its session comes: the answer waits and comes after', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, hold: true } };
  try {
    const coordinator = await x.create('hola');
    await until(() => x.got(coordinator).includes('/compact'), 'the coordinator summarises');
    const child = await x.create('hold tarea', 'opencode');
    await x.mgr.setParent(child, coordinator);
    await held(x.oc, child);
    x.of(x.oc, child).release();
    await until(() => x.view(coordinator).summary.queue.length === 1, 'the answer waits');
    assert.deepEqual(x.got(coordinator), ['hola', '/compact']);
    await held(x.fake, coordinator);
    x.of(x.fake, coordinator).release();
    await until(() => x.got(coordinator).length === 3, 'the answer came');
    assert.match(x.got(coordinator)[2]!, /Done: hold tarea/);
  } finally { await x.done(); }
});

test('the summary of a session that answers to another never reaches its coordinator, nor spends its cap', async () => {
  const x = await setup();
  try {
    const coordinator = await x.create('hola', 'opencode');
    await until(() => x.view(coordinator).summary.lastTurnOk === true, 'the coordinator is quiet');
    const child = await x.create('hold tarea');
    await x.mgr.setParent(child, coordinator);
    await held(x.fake, child);
    x.of(x.fake, child).release();
    await until(() => notices(x.view(child).items, 'compact').length === 1 && x.view(child).summary.state === 'idle', 'the child summarised');
    await until(() => x.got(coordinator, x.oc).length === 2, 'the coordinator got the answer');
    // The answer says «hold» (the child's words): the fake keeps that turn open until let go.
    await held(x.oc, coordinator);
    x.of(x.oc, coordinator).release();
    await x.idle(coordinator, 'the coordinator took the answer');
    const got = x.got(coordinator, x.oc).slice(1);
    assert.equal(got.length, 1, JSON.stringify(got));
    assert.match(got[0]!, /Done: hold tarea/);
    assert.deepEqual(x.spent, [coordinator], 'one message spent, the answer');
  } finally { await x.done(); }
});

test('a restart in the middle of the summary: it is no turn in flight, so the next start does not take it for cut', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, hold: true } };
  try {
    const id = await x.create('hola');
    await until(() => x.got(id).includes('/compact') && x.view(id).summary.state === 'running', 'summarising');
    await x.mgr.flush();
    const saved = JSON.parse(await readFile(join(x.home, 'sessions.json'), 'utf8')) as { sessions: { id: string; inFlight?: unknown }[] };
    assert.equal(saved.sessions.find((r) => r.id === id)!.inFlight, undefined);
    const again = await setup({ home: x.home });
    try {
      assert.ok(!again.view(id).summary.interrupted, 'not «Turno cortado»');
      assert.deepEqual(again.fake.sessions, [], 'nothing tries it again');
    } finally { await again.done(); }
  } finally { await x.done(); }
});

test('a change of the setting holds from the next end of a turn', async () => {
  const x = await setup({ size: null });
  try {
    const id = await x.create('hola');
    await until(() => x.view(id).summary.lastTurnOk === true && x.view(id).summary.state === 'idle', 'the turn');
    assert.deepEqual(x.got(id), ['hola']);
    x.s.size = 500_000;
    await x.mgr.send(id, 'otra', 'now');
    await until(() => x.got(id).includes('/compact'), 'summarised at the next end');
    assert.deepEqual(x.got(id), ['hola', 'otra', '/compact']);
  } finally { await x.done(); }
});

test('the assistant summarised by itself during the turn: measured after, so no second summary', async () => {
  const x = await setup({ script: { turns: { 'trabajo largo': [{ event: { type: 'compact', preTokens: 420_000, auto: true } }, { text: 'Hecho' }] } } });
  x.fake.context = { ...x.fake.context, turns: { 1: { used: 60_000 } } };
  try {
    const id = await x.create('trabajo largo');
    await until(() => x.view(id).summary.lastText === 'Hecho', 'the turn');
    await x.mgr.send(id, 'después', 'after');
    await until(() => x.got(id).includes('después'), 'the next one');
    assert.deepEqual(x.got(id), ['trabajo largo', 'después']);
    assert.equal(notices(x.view(id).items, 'compact').length, 1, 'its own notice only');
    assert.equal(notices(x.view(id).items, 'compact')[0]!.auto, true, 'the assistant did it by itself');
    assert.equal(notices(x.view(id).items, 'compact')[0]!.by, undefined, 'not attributed to Battuta');
  } finally { await x.done(); }
});

test('two people: each session takes its own person\'s setting', async () => {
  const a = await setup({ size: 500_000 });
  const b = await setup({ size: null });
  try {
    const ida = await a.create('hola');
    const idb = await b.create('hola');
    await until(() => a.got(ida).includes('/compact'), 'the first person\'s session summarised');
    await until(() => b.view(idb).summary.lastTurnOk === true && b.view(idb).summary.state === 'idle', 'the other\'s turn');
    await new Promise((r) => setImmediate(r));
    assert.deepEqual(b.got(idb), ['hola']);
  } finally { await a.done(); await b.done(); }
});

test('its process ends in the middle of the summary: nothing stays held, and the next message wakes it with what waited', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, hold: true } };
  try {
    const id = await x.create('hola');
    await until(() => x.got(id).includes('/compact') && x.view(id).summary.state === 'running', 'summarising');
    await x.mgr.send(id, 'luego', 'after');
    await x.of(x.fake, id).handle.close();
    await until(() => x.view(id).summary.state === 'dormant', 'its process went');
    await x.mgr.send(id, 'despierta', 'now');
    // The new process: the message, then that turn's own summary (at 80 % again), then what waited.
    await until(() => x.fake.sessions.length === 2 && x.got(id).includes('/compact'), 'the next message and its own summary');
    await held(x.fake, id);
    x.of(x.fake, id).release();
    await until(() => x.got(id).includes('luego'), 'what waited went');
    assert.deepEqual(x.got(id), ['despierta', '/compact', 'luego']);
  } finally { await x.done(); }
});

test('while it summarises, what is not the summary still reaches the chat (a background task\'s notice); the command\'s echo does not', async () => {
  const x = await setup();
  x.fake.context = { ...x.fake.context, compact: { ...x.fake.context.compact, hold: true } };
  try {
    const id = await x.create('hola');
    await until(() => x.got(id).includes('/compact') && x.view(id).summary.state === 'running', 'summarising');
    x.of(x.fake, id).emit({ type: 'user', messageId: 'task-note', text: 'La tarea en segundo plano ha terminado.', origin: 'system', replay: false });
    await held(x.fake, id);
    x.of(x.fake, id).release();
    await until(() => notices(x.view(id).items, 'compact').length === 1 && x.view(id).summary.state === 'idle', 'summarised');
    assert.deepEqual(users(x.view(id).items), ['hola', 'La tarea en segundo plano ha terminado.']);
  } finally { await x.done(); }
});
