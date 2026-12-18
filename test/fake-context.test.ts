import { test } from 'node:test';
import assert from 'node:assert/strict';
import { FakeEngine, CLAUDE_COMPACT, OPENCODE_COMPACT } from '../src/engine/fake.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { until } from './until.ts';

/** A fake session with its events, and a way to run a turn to its end. */
async function session(engine: FakeEngine) {
  const events: EngineEvent[] = [];
  const handle = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {} }, {
    onEvent: (e) => events.push(e),
    onPermission: async () => ({ behavior: 'allow' as const, updatedInput: {} }),
    onQuestion: async () => ({ answers: {} }),
  });
  /** Sends `text` and waits for its turn's «idle»; returns the events of that turn. */
  const turn = async (text: string) => {
    const from = events.length;
    handle.send(text);
    await until(() => events.slice(from).some((e) => e.type === 'state' && e.state === 'idle'), `the turn of ${text}`);
    return events.slice(from);
  };
  return { handle, events, turn };
}

test('by default: 42K, 1K more each turn, of 200K, as the fake always said', async () => {
  const s = await session(new FakeEngine());
  assert.deepEqual(await s.handle.contextUsage!(), { used: 42_000, max: 200_000, percent: 21 });
  await s.turn('hola');
  await s.turn('otra');
  assert.deepEqual(await s.handle.contextUsage!(), { used: 44_000, max: 200_000, percent: 22 });
});

test('a test sets the context each turn leaves and the window; a window of 0 is a model that gives no measure', async () => {
  const engine = new FakeEngine();
  engine.context = { ...engine.context, start: 1000, perTurn: 10, max: 500_000, turns: { 2: { used: 410_000 }, 4: { max: 0 } } };
  const s = await session(engine);
  await s.turn('uno');
  assert.equal((await s.handle.contextUsage!())?.used, 1010);
  await s.turn('dos');
  assert.deepEqual(await s.handle.contextUsage!(), { used: 410_000, max: 500_000, percent: 82 });
  await s.turn('tres');
  assert.equal((await s.handle.contextUsage!())?.used, 410_010, 'it grows from what the last turn left');
  await s.turn('cuatro');
  assert.equal(await s.handle.contextUsage!(), null);
});

test('/compact the way Claude Code takes it: the event with the context before, an empty text, the measure down at once', async () => {
  const engine = new FakeEngine();
  engine.context = { ...engine.context, turns: { 1: { used: 410_000 } }, compact: { ...engine.context.compact, leaves: 25_000 } };
  const s = await session(engine);
  await s.turn('trabajo largo');
  const events = await s.turn('/compact');
  assert.deepEqual(events.find((e) => e.type === 'compact'), { type: 'compact', preTokens: 410_000 });
  const said = events.filter((e) => e.type === 'user').map((e) => (e.type === 'user' ? [e.origin, e.text.slice(0, 20)] : null));
  assert.deepEqual(said, [['human', '/compact']], 'its summary and «Compacted» the engine leaves out (normalize.ts)');
  const result = events.find((e) => e.type === 'result');
  assert.equal(result?.type === 'result' && result.ok, true);
  assert.equal(result?.type === 'result' ? result.text : undefined, '');
  assert.equal(events.some((e) => e.type === 'assistant'), false, 'no answer of its own');
  assert.equal((await s.handle.contextUsage!())?.used, 25_000);
  await s.turn('sigue');
  assert.equal((await s.handle.contextUsage!())?.used, 26_000, 'the next turn grows from what the summary left');
});

test('/compact the way OpenCode 2.3 takes it: its event, a result without text, and no measure until the next turn', async () => {
  const engine = new FakeEngine();
  engine.context = { ...engine.context, start: 10_000, compact: { ...OPENCODE_COMPACT, leaves: 6000 } };
  const s = await session(engine);
  await s.turn('uno');
  const events = await s.turn('/compact');
  assert.deepEqual(events.map((e) => e.type), ['state', 'user', 'compact', 'result', 'state']);
  assert.deepEqual(events.find((e) => e.type === 'compact'), { type: 'compact', preTokens: 11_000 }, 'the context it had before');
  const result = events.find((e) => e.type === 'result');
  assert.equal(result?.type === 'result' ? result.text : undefined, null);
  assert.equal(await s.handle.contextUsage!(), null, 'the measure from before the summary is never given as the one of now');
  await s.turn('dos');
  assert.equal((await s.handle.contextUsage!())?.used, 7000);
});

test('OpenCode\'s way with instructions after the command is a summary too, and one without the event says nothing', async () => {
  const engine = new FakeEngine();
  engine.context = { ...engine.context, compact: { ...OPENCODE_COMPACT } };
  const s = await session(engine);
  const events = await s.turn('/compact keep the plan');
  assert.deepEqual(events.find((e) => e.type === 'compact'), { type: 'compact', preTokens: 42_000 });
  // An engine cannot be made silent about it by its own way: the contract is the event. The fake can
  // still play one that says nothing, for a test of what Battuta does without it (an old engine).
  const quiet = new FakeEngine();
  quiet.context = { ...quiet.context, compact: { ...CLAUDE_COMPACT, event: false } };
  const q = await session(quiet);
  assert.equal((await q.turn('/compact')).some((e) => e.type === 'compact'), false);
});

test('a summary held until the test lets it go: it keeps running, then ends as it would; stopped, it fails and leaves the measure', async () => {
  const engine = new FakeEngine();
  engine.context = { ...engine.context, start: 300_000, compact: { ...engine.context.compact, hold: true } };
  const s = await session(engine);
  const from = s.events.length;
  s.handle.send('/compact');
  await until(() => s.events.slice(from).some((e) => e.type === 'state' && e.state === 'running'), 'the summary runs');
  await new Promise((r) => setImmediate(r));
  assert.equal(s.events.slice(from).some((e) => e.type === 'result'), false, 'held');
  engine.sessions[0]!.release();
  await until(() => s.events.slice(from).some((e) => e.type === 'result'), 'the summary ends');
  assert.deepEqual(s.events.slice(from).find((e) => e.type === 'compact'), { type: 'compact', preTokens: 300_000 });

  const again = s.events.length;
  s.handle.send('/compact');
  await until(() => s.events.slice(again).some((e) => e.type === 'state' && e.state === 'running'), 'the second summary runs');
  await s.handle.interrupt();
  await until(() => s.events.slice(again).some((e) => e.type === 'state' && e.state === 'idle'), 'stopped');
  const result = s.events.slice(again).find((e) => e.type === 'result');
  assert.equal(result?.type === 'result' && result.ok, false);
  assert.equal(s.events.slice(again).some((e) => e.type === 'compact'), false, 'a stopped summary summarises nothing');
  assert.equal((await s.handle.contextUsage!())?.used, 20_000, 'what the first one left');
});

test('a slow measure answers only when the test lets it', async () => {
  const engine = new FakeEngine();
  let answer!: () => void;
  engine.context = { ...engine.context, measuring: new Promise<void>((r) => { answer = r; }) };
  const s = await session(engine);
  let got: unknown = 'none';
  void s.handle.contextUsage!().then((u) => { got = u; });
  await new Promise((r) => setImmediate(r));
  assert.equal(got, 'none', 'still measuring');
  answer();
  await until(() => got !== 'none', 'the measure');
  assert.deepEqual(got, { used: 42_000, max: 200_000, percent: 21 });
});

test('a summary that fails: a failed result, no event, and the measure as it was', async () => {
  const engine = new FakeEngine();
  engine.context = { ...engine.context, compact: { ...engine.context.compact, fails: true } };
  const s = await session(engine);
  const events = await s.turn('/compact');
  const result = events.find((e) => e.type === 'result');
  assert.equal(result?.type === 'result' && result.ok, false);
  assert.equal(events.some((e) => e.type === 'compact'), false);
  assert.equal((await s.handle.contextUsage!())?.used, 42_000);
});

test('a held summary whose process is closed says nothing more: no result, as a process that is gone', async () => {
  const engine = new FakeEngine();
  engine.context = { ...engine.context, compact: { ...engine.context.compact, hold: true } };
  const s = await session(engine);
  const from = s.events.length;
  s.handle.send('/compact');
  await until(() => s.events.slice(from).some((e) => e.type === 'state' && e.state === 'running'), 'the summary runs');
  await s.handle.close();
  await until(() => s.events.some((e) => e.type === 'closed'), 'closed');
  await new Promise((r) => setImmediate(r));
  assert.equal(s.events.slice(from).some((e) => e.type === 'result' || e.type === 'compact'), false);
});
