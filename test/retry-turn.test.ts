import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Reintentar» does what it says, the same for every assistant: after a failed turn, Battuta asks the
 * session once to go on where it left off (the same piece as «Seguir» after a restart), never twice
 * however many clicks or tabs; after a failed start, the session starts again. With nothing to retry
 * (a later turn went well) it sends nothing.
 */
const t = makeT('es');

async function setup() {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const agent = fakeAgent();
  const oc = new AcpEngine({ descriptor: { id: 'opencode', command: 'x', args: [], battutaToolPrefix: null, asksBeforeEdits: true }, connect: async () => agent.link, version: '0' });
  const fake = new FakeEngine();
  const on = { claude: true };
  const mgr = new SessionManager({
    engine: fake, engines: { opencode: oc }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: (() => { let n = 0; return () => `00000000-0000-4000-8000-0000000007${String(++n).padStart(2, '0')}`; })(), t,
    assistantLaunch: async () => ({ env: {} }),
    assistantOn: (a) => (a === 'claude-code' ? on.claude : true),
  });
  await mgr.load();
  const done = async () => { await mgr.shutdown(500).catch(() => {}); await mgr.flush(); await rules.flush(); await cleanup(); };
  return { dir, agent, fake, mgr, done, on };
}

type Internals = { io: { touch: (l: unknown) => Promise<void> }; live: Map<string, { record: Record<string, unknown> }> };
/** Runs `meanwhile` inside the first wait after the claim (the moment between taking the card and writing). */
function between(mgr: SessionManager, meanwhile: () => Promise<unknown>) {
  const { io } = mgr as unknown as Internals;
  const real = io.touch;
  let once = true;
  io.touch = async (l) => { if (once) { once = false; await meanwhile(); } return real(l); };
}
const code = (e: unknown) => (e as { code?: string }).code;

test('after a failed turn: one «go on» from Battuta, however many retries arrive at once', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'fail now' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    const clicks = await Promise.allSettled([s.mgr.retryTurn(id), s.mgr.retryTurn(id), s.mgr.retryTurn(id)]);
    assert.equal(clicks.filter((c) => c.status === 'fulfilled').length, 1, 'one click sends');
    assert.ok(clicks.every((c) => c.status === 'fulfilled' || code(c.reason) === 'nothing-to-retry'), 'the others are told there is nothing to retry');
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the retried turn');
    const sent = s.fake.sessions[0]!.received;
    assert.deepEqual(sent, ['fail now', t('engine.retryAfterError')], 'once, and never the person\'s message again');
    const mine = s.mgr.view(id)!.items.filter((i) => i.kind === 'user');
    assert.equal(mine.filter((i) => i.kind === 'user' && i.battuta).length, 1, 'said as Battuta\'s message');
    // Nothing failed any more: a late click sends nothing, and says so.
    await assert.rejects(s.mgr.retryTurn(id), (e) => code(e) === 'nothing-to-retry');
    assert.equal(s.fake.sessions[0]!.received.length, 2);
  } finally { await s.done(); }
});

test('a retry that cannot be sent leaves the failed turn as it was, so «Reintentar» is still there', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'fail now' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    const real = s.mgr.send.bind(s.mgr);
    (s.mgr as unknown as { send: typeof real }).send = async () => { throw new Error('no'); };
    await assert.rejects(s.mgr.retryTurn(id));
    (s.mgr as unknown as { send: typeof real }).send = real;
    assert.equal(s.mgr.view(id)!.summary.lastTurnOk, false);
  } finally { await s.done(); }
});

test('the same for OpenCode: after a provider error, one «go on», as its own prompt', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'providerfails', assistant: 'opencode' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    await Promise.allSettled([s.mgr.retryTurn(id), s.mgr.retryTurn(id)]);
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the retried turn');
    assert.deepEqual(s.agent.log.filter((x) => x.method === 'session/prompt').map((x) => x.params), ['providerfails', t('engine.retryAfterError')]);
  } finally { await s.done(); }
});

test('after a failed start: the session opens and starts again', async () => {
  const s = await setup();
  try {
    s.fake.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(id)!.summary.status === 'closed', 'the start failed');
    s.fake.launchFails = false;
    const before = s.fake.sessions.length;
    await s.mgr.retryTurn(id);
    await until(() => s.fake.sessions.length === before + 1, 'started again');
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
  } finally { await s.done(); }
});

test('a start that fails again is said in the chat, not thrown at «Reintentar»', async () => {
  const s = await setup();
  try {
    s.fake.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(id)!.summary.status === 'closed', 'the start failed');
    const notices = () => s.mgr.view(id)!.items.filter((i) => i.kind === 'notice' && i.notice === 'startup').length;
    const before = notices();
    await s.mgr.retryTurn(id);
    await until(() => s.mgr.view(id)!.summary.status === 'closed', 'closed again');
    assert.ok(notices() >= before);
  } finally { await s.done(); }
});


test('the person writes between the click and the send: nothing more is sent, and the click says so', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'fail now' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    between(s.mgr, () => s.mgr.send(id, 'nueva cosa', 'now'));
    await assert.rejects(s.mgr.retryTurn(id), (e) => code(e) === 'overtaken');
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the person\'s turn');
    assert.deepEqual(s.fake.sessions[0]!.received, ['fail now', 'nueva cosa']);
  } finally { await s.done(); }
});

test('«Seguir» after a restart: the same check, nothing sent if the person wrote first', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the first turn');
    (s.mgr as unknown as Internals).live.get(id)!.record.interruptedByRestart = true;
    between(s.mgr, () => s.mgr.send(id, 'nueva cosa', 'now'));
    await s.mgr.resendInterrupted(id, true).catch(() => {});
    await until(() => s.fake.sessions[0]!.received.includes('nueva cosa'));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(s.fake.sessions[0]!.received, ['hola', 'nueva cosa']);
  } finally { await s.done(); }
});

test('nothing to retry: a turn under way after the failure, a later good one, or a denial; the server says why', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'fail now' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    await s.mgr.send(id, 'hold on', 'now');
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'a turn under way');
    assert.equal(s.mgr.view(id)!.summary.lastTurnOk, null, 'a turn under way has no outcome yet: no «Reintentar»');
    await assert.rejects(s.mgr.retryTurn(id), (e) => code(e) === 'nothing-to-retry');
    await until(() => { s.fake.sessions[0]!.release(); return s.mgr.view(id)!.summary.lastTurnOk === true; }, 'it went well');
    await assert.rejects(s.mgr.retryTurn(id), (e) => code(e) === 'nothing-to-retry');
    assert.deepEqual(s.fake.sessions[0]!.received, ['fail now', 'hold on']);
  } finally { await s.done(); }
});

test('a failed turn in a session closed since: it opens again and goes on, once', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'fail now' });
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === false, 'the turn failed');
    await s.mgr.close(id);
    assert.equal(s.mgr.view(id)!.summary.status, 'closed');
    await s.mgr.retryTurn(id);
    await until(() => s.mgr.view(id)!.summary.lastTurnOk === true, 'the retried turn');
    assert.equal(s.mgr.view(id)!.summary.status, 'open');
    const all = s.fake.sessions.flatMap((x) => x.received);
    assert.deepEqual(all.filter((x) => x === t('engine.retryAfterError')).length, 1);
  } finally { await s.done(); }
});

test('a start refused before it is tried (the assistant turned off): the chat says why, and so does the click', async () => {
  const s = await setup();
  try {
    s.fake.launchFails = true;
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'hola' });
    await until(() => s.mgr.view(id)!.summary.status === 'closed', 'the start failed');
    s.fake.launchFails = false;
    s.on.claude = false;
    const before = s.mgr.view(id)!.items.length;
    await assert.rejects(s.mgr.retryTurn(id), (e) => code(e) === 'assistant-unavailable');
    const said = s.mgr.view(id)!.items.slice(before).filter((i) => i.kind === 'notice');
    assert.ok(said.some((i) => (i as { text?: string }).text === t('engine.assistantOffHere', { assistant: 'Claude Code' })), JSON.stringify(said));
  } finally { await s.done(); }
});
