import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { QUIET_MS, QUIET_TOOL_MS, FAIL_STREAK } from '../src/core/session-runtime/summary.ts';

/**
 * A session's two measured signals (issue 62): «no news» while a turn has no event for a while and
 * «failing again and again» when tool results keep failing. Made-up sessions with the fake engine
 * and a clock the test moves by hand.
 */
const settle = async (n = 5) => { for (let i = 0; i < n; i++) await new Promise((r) => setImmediate(r)); };

async function setup(script: ConstructorParameters<typeof FakeEngine>[0] = null) {
  const { dir, cleanup } = await tempDir();
  const engine = new FakeEngine(script);
  const published: { type: string; data: any }[] = [];
  let n = 0;
  let now = 1_000_000;
  const rules = new PermissionRules(dir);
  await rules.load();
  const mgr = new SessionManager({
    engine, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: (type, data) => published.push({ type, data }), newId: () => `00000000-0000-4000-8000-00000000000${++n}`,
    t: makeT('es'), now: () => now,
  });
  await mgr.load();
  const start = async (text = 'hold', permissionMode: 'default' | 'plan' = 'default') => {
    const id = await mgr.create({ cwd: dir, permissionMode, text });
    await until(() => { const st = mgr.view(id)?.summary.state; return st === 'running' || st === 'requires_action'; }, 'the turn starts');
    return { id, fake: engine.sessions.at(-1)! };
  };
  return {
    dir, engine, mgr, published, start,
    tick: (ms: number) => { now += ms; },
    cleanup: async () => { await mgr.flush(); await rules.flush(); await cleanup(); },
  };
}

/** The `toolUseId` Battuta kept with the card waiting for the person. */
const pendingToolUseId = (mgr: SessionManager, id: string): string => {
  const live = (mgr as unknown as { live: Map<string, { pending: Map<string, { toolUseId?: string }> }> }).live.get(id)!;
  const found = [...live.pending.values()].map((p) => p.toolUseId).find(Boolean);
  assert.ok(found, 'the pending ask keeps its toolUseId');
  return found;
};

const toolCall = (id: string, command = 'npm test') => ({
  type: 'assistant' as const, messageId: `m-${id}`, parentToolUseId: null,
  blocks: [{ kind: 'tool_use' as const, id, name: 'Bash', input: { command }, toolCall: { kind: 'execute' as const, title: 'Bash', detail: { command } } }],
});
const result = (id: string, text: string, isError: boolean) => ({ type: 'tool-result' as const, toolUseId: id, text, isError });

test('no news: appears at ten minutes in a turn without a tool, clears on a new event, never out of turn', async () => {
  const s = await setup();
  try {
    assert.equal(QUIET_MS, 10 * 60_000);
    assert.equal(QUIET_TOOL_MS, 30 * 60_000);
    assert.equal(FAIL_STREAK, 3);
    const { id, fake } = await s.start();
    const begun = s.mgr.view(id)!.summary;
    assert.equal(begun.quietSince, undefined);
    s.tick(9 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, undefined, 'nine minutes is not enough');
    s.tick(60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, 1_000_000, 'ten minutes without news');
    // A new event (a message, a tool, a result) clears it at once.
    fake.emit({ type: 'state', state: 'running' });
    await settle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, undefined, 'the event takes the signal away');
    assert.equal(s.mgr.view(id)!.summary.state, 'running');
    // Outside a turn it never appears, whatever the time without events.
    fake.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'the turn ends');
    s.tick(60 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, undefined);
  } finally { await s.cleanup(); }
});

test('no news with a tool running waits thirty minutes, not ten', async () => {
  const s = await setup();
  try {
    const { id, fake } = await s.start();
    fake.emit(toolCall('t1'));
    await settle();
    assert.ok(s.mgr.view(id)!.summary.activity, 'a tool is running');
    s.tick(29 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, undefined, 'a long build is not stuck at 29 min');
    s.tick(2 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, 1_000_000, 'at 31 min it is');
  } finally { await s.cleanup(); }
});

test('the summary is not published on every event for these signals, only when one appears or goes', async () => {
  const s = await setup();
  try {
    const { id, fake } = await s.start();
    await settle();
    const count = () => s.published.filter((p) => p.type === 'session' && p.data.id === id).length;
    const before = count();
    for (let i = 0; i < 5; i++) fake.emit({ type: 'state', state: 'running' });
    await settle();
    assert.equal(count(), before, 'unchanged summaries are not published');
    s.tick(10 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(count(), before + 1, 'the quiet signal is published once when it appears');
    s.mgr.hibernateIdle();
    assert.equal(count(), before + 1, 'still the same summary: no new publication');
    fake.emit({ type: 'state', state: 'running' });
    await settle();
    assert.equal(count(), before + 2, 'the new event publishes the summary once without the signal');
    assert.equal(s.mgr.view(id)!.summary.quietSince, undefined);
  } finally { await s.cleanup(); }
});

test('failing again and again: three real tool errors in a row; a good result resets; blocked and benign do not count', async () => {
  const s = await setup();
  try {
    const { id, fake } = await s.start();
    const streak = () => s.mgr.view(id)!.summary.failStreak;
    fake.emit(toolCall('t1'));
    fake.emit(result('t1', 'boom', true));
    fake.emit(toolCall('t2'));
    fake.emit(result('t2', 'boom', true));
    await settle();
    assert.equal(streak(), undefined, 'two is not three');
    fake.emit(toolCall('t3'));
    fake.emit(result('t3', 'boom', true));
    await settle();
    assert.equal(streak(), 3, 'three real tool errors');
    // A good result starts again.
    fake.emit(toolCall('ok'));
    fake.emit(result('ok', 'done', false));
    await settle();
    assert.equal(streak(), undefined, 'a good result clears it');
    // Blocked by the harness and a benign exit 1 are neither counted nor a good result.
    fake.emit(toolCall('b1'));
    fake.emit(result('b1', '<tool_use_error>Blocked: sin permiso</tool_use_error>', true));
    fake.emit(toolCall('b2'));
    fake.emit(result('b2', 'Exit code 1', true));
    fake.emit(toolCall('r1'));
    fake.emit(result('r1', 'boom', true));
    fake.emit(toolCall('r2'));
    fake.emit(result('r2', 'boom', true));
    await settle();
    assert.equal(streak(), undefined, 'blocked and benign do not count');
    fake.emit(toolCall('r3'));
    fake.emit(result('r3', 'boom', true));
    await settle();
    assert.equal(streak(), 3, 'the third real error counts');
  } finally { await s.cleanup(); }
});

test('no news never appears while something waits for the person', async () => {
  const s = await setup();
  try {
    const { id } = await s.start('quiz');
    await until(() => s.mgr.view(id)!.summary.asks.length === 1, 'the question card');
    assert.equal(s.mgr.view(id)!.summary.state, 'requires_action');
    s.tick(40 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, undefined, 'waiting for the person is not no news');
    await s.mgr.close(id);
  } finally { await s.cleanup(); }
});

test('no news keeps thirty minutes while any tool is running, not only the last one asked', async () => {
  const s = await setup();
  try {
    const { id, fake } = await s.start();
    fake.emit(toolCall('slow', 'npm test'));
    fake.emit(toolCall('read', 'cat README.md'));
    fake.emit(result('read', 'README.md', false));
    await settle();
    assert.equal(s.mgr.view(id)!.summary.activity, null, 'the last one asked ended');
    s.tick(15 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, undefined, 'the long build is still running');
    s.tick(16 * 60_000);
    s.mgr.hibernateIdle();
    assert.equal(s.mgr.view(id)!.summary.quietSince, 1_000_000, 'at 31 min it is');
  } finally { await s.cleanup(); }
});

test('a permission denied by Battuta does not count as a tool failure; real errors still do', async () => {
  const s = await setup({ turns: {
    'deny three': [
      { permission: { toolName: 'Bash', input: { command: 'rm a' } } },
      { permission: { toolName: 'Bash', input: { command: 'rm b' } } },
      { permission: { toolName: 'Bash', input: { command: 'rm c' } } },
      { hold: true },
    ],
  } });
  try {
    const { id, fake } = await s.start('deny three');
    for (let i = 0; i < 3; i++) {
      await until(() => s.mgr.view(id)!.summary.asks.length === 1, `permission ${i + 1}`);
      const card = s.mgr.view(id)!.summary.asks[0]!;
      const toolUseId = pendingToolUseId(s.mgr, id);
      await s.mgr.answer(id, card.id, { kind: 'permission', decision: 'deny' });
      fake.emit(result(toolUseId, 'The user denied this action.', true));
    }
    await settle();
    assert.equal(s.mgr.view(id)!.summary.failStreak, undefined, 'three denials are not three errors');
    for (let i = 0; i < 3; i++) {
      fake.emit(toolCall(`real${i}`));
      fake.emit(result(`real${i}`, 'boom', true));
    }
    await settle();
    assert.equal(s.mgr.view(id)!.summary.failStreak, 3, 'three real errors still count');
    fake.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'the turn ends');
  } finally { await s.cleanup(); }
});

test('plan «Pedir cambios» does not count as a tool failure', async () => {
  const s = await setup({ turns: {
    'plan three': [
      { permission: { toolName: 'ExitPlanMode', input: { plan: '1. Read' } } },
      { permission: { toolName: 'ExitPlanMode', input: { plan: '1. Read' } } },
      { permission: { toolName: 'ExitPlanMode', input: { plan: '1. Read' } } },
      { hold: true },
    ],
  } });
  try {
    const { id, fake } = await s.start('plan three', 'plan');
    for (let i = 0; i < 3; i++) {
      await until(() => s.mgr.view(id)!.summary.asks.length === 1, `plan card ${i + 1}`);
      const card = s.mgr.view(id)!.summary.asks[0]!;
      assert.equal(card.ask, 'plan');
      const toolUseId = pendingToolUseId(s.mgr, id);
      await s.mgr.answer(id, card.id, { kind: 'plan', decision: 'revise', message: 'cambia esto' });
      fake.emit(result(toolUseId, 'User rejected the plan.', true));
    }
    await settle();
    assert.equal(s.mgr.view(id)!.summary.failStreak, undefined, 'three plan revisions are not three errors');
    fake.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'the turn ends');
  } finally { await s.cleanup(); }
});

test('a new turn starts the failing count again and ending it clears the signal', async () => {
  const s = await setup();
  try {
    const { id, fake } = await s.start();
    const streak = () => s.mgr.view(id)!.summary.failStreak;
    for (let i = 0; i < 3; i++) {
      fake.emit(toolCall(`t${i}`));
      fake.emit(result(`t${i}`, 'boom', true));
    }
    await settle();
    assert.equal(streak(), 3);
    fake.release();
    await until(() => s.mgr.view(id)!.summary.state === 'idle', 'the first turn ends');
    assert.equal(streak(), undefined, 'the end of the turn clears it');
    await s.mgr.send(id, 'hold', 'now');
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'the second turn starts');
    const again = s.engine.sessions.at(-1)!;
    again.emit(toolCall('n1'));
    again.emit(result('n1', 'boom', true));
    again.emit(toolCall('n2'));
    again.emit(result('n2', 'boom', true));
    await settle();
    assert.equal(streak(), undefined, 'two in the new turn are not three');
    again.emit(toolCall('n3'));
    again.emit(result('n3', 'boom', true));
    await settle();
    assert.equal(streak(), 3);
  } finally { await s.cleanup(); }
});
