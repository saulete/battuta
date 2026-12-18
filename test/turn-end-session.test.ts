import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import type { ChatItem } from '../src/shared/chat.ts';
import { SESSION_STEERING } from '../src/engine/acp/extensions.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * How a turn ends, as the session says it (whatever the assistant): a turn taken over by a message is
 * no failure and no «no pudo arrancar»; a real failure says its own cause, once, with the engine's
 * error under «Detalle» and never the answer's words; a model that refused says so; another
 * provider's limit is that provider's, by its name. What other sessions send waits for the turn.
 */
const t = makeT('es');

async function setup(o: { steering?: boolean } = {}) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const agent = fakeAgent({ steering: o.steering });
  const oc = new AcpEngine({ descriptor: { id: 'opencode', command: 'x', args: [], battutaToolPrefix: null, asksBeforeEdits: true, steering: SESSION_STEERING }, connect: async () => agent.link, version: '0' });
  const fake = new FakeEngine();
  const notified: string[] = [];
  const mgr = new SessionManager({
    engine: fake, engines: { opencode: oc }, home: dir, rules, notify: (n) => notified.push(n.body), env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: (() => { let n = 0; return () => `00000000-0000-4000-8000-0000000005${String(++n).padStart(2, '0')}`; })(), t,
    assistantLaunch: async () => ({ env: {} }),
  });
  await mgr.load();
  const done = async () => { await mgr.shutdown(500).catch(() => {}); await mgr.flush(); await rules.flush(); await cleanup(); };
  return { dir, agent, fake, mgr, notified, done };
}

const startups = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: 'notice' }> => i.kind === 'notice' && i.notice === 'startup');
const turns = (items: ChatItem[]) => items.filter((i): i is Extract<ChatItem, { kind: 'turn' }> => i.kind === 'turn');

test('a question closed by writing: the turn is superseded, no error, and the message reaches the assistant once', async () => {
  const s = await setup({ steering: true });
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'askquit', assistant: 'opencode' });
    await until(() => s.mgr.view(id)!.summary.asks.length === 1, 'the question');
    await s.mgr.send(id, 'hello', 'now');
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the turn of the message');
    const v = s.mgr.view(id)!;
    assert.deepEqual(startups(v.items), [], 'no «no pudo arrancar»');
    assert.equal(v.summary.startup ?? null, null);
    assert.ok(!s.notified.includes(t('notify.failed')), 'no «Ha fallado»');
    assert.deepEqual(turns(v.items).map((x) => x.end ?? (x.ok ? 'ok' : 'failed')), ['superseded', 'ok']);
    assert.deepEqual(s.agent.log.filter((x) => x.method === 'session/prompt').map((x) => x.params), ['askquit', 'hello'], 'once, as its own turn');
    assert.deepEqual(s.agent.steered, []);
  } finally { await s.done(); }
});

test('a provider that refuses the request: one notice with its own cause and its name, its error as detail, never the answer', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'providerfails', assistant: 'opencode' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    const v = s.mgr.view(id)!;
    const notes = startups(v.items);
    assert.equal(notes.length, 1, JSON.stringify(notes));
    assert.equal(notes[0]!.code, 'provider-limit');
    assert.equal(notes[0]!.vars?.name, 'OpenCode', 'the provider that serves it, never Claude');
    assert.match(notes[0]!.detail ?? '', /Free usage limit reached/);
    assert.doesNotMatch(notes[0]!.detail ?? '', /Voy a seguir la receta/);
    assert.equal(v.summary.startup?.code, 'provider-limit', 'not overwritten by a second, vaguer one');
    assert.equal(t('startup.state.providerLimit', { name: 'OpenCode' }), 'OpenCode ha llegado a su límite de uso.');
  } finally { await s.done(); }
});

test('a turn that fails for no known reason after the start: «the turn could not finish», never «could not start»', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'brokenturn', assistant: 'opencode' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    const notes = startups(s.mgr.view(id)!.items);
    assert.equal(notes.length, 1, JSON.stringify(notes));
    assert.equal(notes[0]!.code, 'turn-failed');
    assert.match(notes[0]!.detail ?? '', /boom/);
    assert.doesNotMatch(notes[0]!.detail ?? '', /Empiezo/);
  } finally { await s.done(); }
});

test('a model that refused: said as such, no start-up notice', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'refuse', assistant: 'opencode' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn ended');
    const v = s.mgr.view(id)!;
    assert.deepEqual(startups(v.items), []);
    assert.equal(v.summary.startup ?? null, null);
    assert.deepEqual(turns(v.items).map((x) => x.end), ['refused']);
    // A turn not done (a routine fails, it waits in «Te toca»), said in its own words, never a bare «Ha fallado».
    assert.equal(v.summary.lastTurnOk, false);
    assert.equal(v.summary.lastTurnRefused, true);
    assert.ok(s.notified.includes(t('notify.refused')), JSON.stringify(s.notified));
    assert.ok(!s.notified.includes(t('notify.failed')));
    assert.equal(t('notify.refused'), 'El modelo no quiso responder');
  } finally { await s.done(); }
});

test('Claude Code: a turn superseded by a message is no failure; a failed one shows its error words, not its answer', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hi' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the first turn');
    const fs = s.fake.sessions[0]!;
    fs.emit({ type: 'state', state: 'running' });
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'superseded', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    let v = s.mgr.view(id)!;
    assert.deepEqual(startups(v.items), [], 'superseded: nothing to say as a failure');
    assert.notEqual(v.summary.lastTurnOk, false);
    assert.ok(!s.notified.includes(t('notify.failed')));
    fs.emit({ type: 'state', state: 'running' });
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', error: 'Overloaded', text: 'Opción 1… Opción 2…', durationMs: 1, turnCostUsd: 0, usage: null });
    v = s.mgr.view(id)!;
    const notes = startups(v.items);
    assert.equal(notes.length, 1);
    assert.equal(notes[0]!.code, 'turn-failed');
    assert.match(notes[0]!.detail ?? '', /Overloaded/);
    assert.doesNotMatch(notes[0]!.detail ?? '', /Opción/);
  } finally { await s.done(); }
});

test('an error with no result (the process died): the next turn that fails still says so', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hi' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the first turn');
    const first = s.fake.sessions[0]!;
    first.emit({ type: 'state', state: 'running' });
    first.emit({ type: 'error', message: '401 invalid api key' });
    first.emit({ type: 'closed', reason: 'error' });
    await until(() => !s.mgr.view(id)!.summary.state || s.mgr.view(id)!.summary.state !== 'running', 'gone');
    await s.mgr.send(id, 'hold on', 'now');
    await until(() => s.fake.sessions.some((x) => x.received.includes('hold on')), 'the message reached a process');
    const second = s.fake.sessions.find((x) => x.received.includes('hold on'))!;
    // A new process says it started, as a real one does.
    second.emit({ type: 'init', sessionId: 'c2', model: 'm', cwd: s.dir, permissionMode: 'default' });
    second.emit({ type: 'state', state: 'running' });
    second.emit({ type: 'result', ok: false, subtype: 'error_during_execution', error: 'boom', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    const v = s.mgr.view(id)!;
    assert.equal(v.summary.startup?.code, 'turn-failed', 'not the old turn\'s reason');
    assert.equal(startups(v.items).at(-1)?.code, 'turn-failed');
  } finally { await s.done(); }
});

test('a superseded turn does not empty the queue: another session\'s answer waits, and «Parar» still holds it', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold this' });
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'the turn runs');
    const fs = s.fake.sessions[0]!;
    await s.mgr.send(id, 'answer of another', 'after', 'Otra sesión');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 1, 'waits in the queue');
    await s.mgr.send(id, 'mine now', 'now');
    // As Claude Code does: the running turn is cut for the person's message, which runs next.
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'superseded', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!fs.received.includes('answer of another'), 'not handed to the engine while the turn that took over runs');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 1, 'still in the saved queue');
    await s.mgr.interrupt(id);
    await until(() => s.mgr.view(id)!.summary.queue.every((q) => q.held), 'held by the stop');
    assert.equal(s.mgr.view(id)!.summary.queue.length, 1);
    assert.ok(!fs.received.includes('answer of another'));
  } finally { await s.done(); }
});

test('a cut with nothing known behind it: «stopped» with an outcome (false), unless a message went «now» into that turn', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hi' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the first turn');
    const fs = s.fake.sessions[0]!;
    fs.emit({ type: 'state', state: 'running' });
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'stopped', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    let v = s.mgr.view(id)!;
    assert.equal(turns(v.items).at(-1)!.end, 'stopped');
    assert.equal(v.summary.lastTurnOk, false, 'an outcome, so a routine run ends');
    assert.deepEqual(startups(v.items), []);
    assert.ok(!s.notified.includes(t('notify.failed')));
    // A message written «now» into the running turn: the same cut is that message taking its place.
    await s.mgr.send(id, 'hold it', 'now');
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'its turn runs');
    await s.mgr.send(id, 'instead', 'now');
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'stopped', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    v = s.mgr.view(id)!;
    assert.equal(turns(v.items).at(-1)!.end, 'superseded');
    assert.notEqual(v.summary.lastTurnOk, false);
  } finally { await s.done(); }
});

test('a superseded turn is not the end of the work: no relaunch, no turn-end hook, the turn that took over goes on', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold this' });
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'the turn runs');
    const fs = s.fake.sessions[0]!;
    const live = (s.mgr as unknown as { live: Map<string, { relaunch: unknown; onTurnEnd?: () => void }> }).live.get(id)!;
    // Another provider chosen mid-turn (it asks for a new process) and something waiting for the turn's end.
    live.relaunch = 'provider';
    let ended = 0;
    live.onTurnEnd = () => { ended++; };
    await s.mgr.send(id, 'mine now', 'now');
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'superseded', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    await new Promise((r) => setTimeout(r, 50));
    assert.ok(!fs.calls.includes('close'), 'the process that runs the new turn is not let go');
    assert.equal(ended, 0, 'the work has not ended');
  } finally { await s.done(); }
});

test('the turn that took over dies with its process: an outcome (false), and the queue is free again', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold this' });
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'the turn runs');
    const fs = s.fake.sessions[0]!;
    await s.mgr.send(id, 'mine now', 'now');
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'superseded', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    assert.equal(s.mgr.view(id)!.summary.lastTurnOk, null);
    fs.emit({ type: 'closed', reason: 'error' });
    assert.equal(s.mgr.view(id)!.summary.lastTurnOk, false, 'a routine run ends');
    const live = (s.mgr as unknown as { live: Map<string, { successorPending?: boolean }> }).live.get(id)!;
    assert.equal(live.successorPending, undefined);
  } finally { await s.done(); }
});

test('the session let go while the turn that took over runs: no queue left stuck, an outcome', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hold this' });
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'the turn runs');
    const fs = s.fake.sessions[0]!;
    await s.mgr.send(id, 'mine now', 'now');
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'superseded', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    await s.mgr.close(id);
    const live = (s.mgr as unknown as { live: Map<string, { successorPending?: boolean; lastTurnOk: boolean | null }> }).live.get(id)!;
    assert.equal(live.successorPending, undefined);
    assert.equal(live.lastTurnOk, false);
  } finally { await s.done(); }
});

test('a turn the person stopped stays «stopped», even when the engine says it was cut like a superseded one', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hi' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the first turn');
    const fs = s.fake.sessions[0]!;
    fs.emit({ type: 'state', state: 'running' });
    await s.mgr.interrupt(id);
    fs.emit({ type: 'result', ok: false, subtype: 'error_during_execution', end: 'superseded', text: null, durationMs: 1, turnCostUsd: 0, usage: null });
    const last = turns(s.mgr.view(id)!.items).at(-1)!;
    assert.equal(last.end, 'stopped', '«Turno parado», not «sustituido»');
  } finally { await s.done(); }
});

test('what another session or Battuta sends waits for the turn; the person\'s «Ahora» goes now', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hi' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the first turn');
    const fs = s.fake.sessions[0]!;
    await s.mgr.send(id, 'answer of another', 'after', 'Otra sesión');
    await until(() => fs.received.includes('answer of another'));
    await until(() => s.mgr.view(id)!.summary.state === 'idle');
    await s.mgr.send(id, 'mine', 'now');
    await until(() => fs.received.includes('mine'));
    assert.deepEqual(fs.whens, ['now', 'after', 'now'], 'the first message, the other session\'s, the person\'s');
  } finally { await s.done(); }
});
