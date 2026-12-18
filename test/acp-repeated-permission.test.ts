import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { RepeatedAsks, REPEAT_MAX, REPEAT_MS, decisionOf } from '../src/engine/acp/repeated-asks.ts';
import type { EngineEvent, PermissionMode } from '../src/shared/events.ts';
import type { PermissionRequest } from '../src/engine/engine.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { until } from './until.ts';

/**
 * OpenCode 2.3 asks the same permission twice, with the same `toolCallId`: one action is one
 * card, one version in Historial and one notice, and both requests get the same answer.
 */
const descriptor = { id: 'fake-acp', command: 'none', args: [], battutaToolPrefix: null, asksBeforeEdits: true };

async function run(word: string, o: { answer?: 'allow' | 'deny'; mode?: PermissionMode } = {}) {
  const agent = fakeAgent();
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0' });
  const events: EngineEvent[] = [];
  const asked: PermissionRequest[] = [];
  const before: string[] = [];
  const h = await engine.launch({
    sessionId: 's1', cwd: '/w', resume: false, permissionMode: o.mode ?? 'default', env: {},
    // Nothing passes the checks, and Historial says each file left out is worth a notice (it decides).
    checkedPaths: async () => null,
    beforeTool: async (_n, _i, view, unchecked) => { before.push(view?.title ?? ''); return { missed: (unchecked ?? []).map((path) => ({ path, why: 'outside' as const })) }; },
    say: (k, v) => `${k}:${v?.file ?? ''}`,
  }, {
    onEvent: (e) => events.push(e),
    // The card waits a little, so a copy 4 ms later comes while the first is still unanswered.
    onPermission: async (r) => { asked.push(r); await new Promise((res) => setTimeout(res, 40)); return o.answer === 'deny' ? { behavior: 'deny', message: 'no' } : { behavior: 'allow' }; },
    onQuestion: async () => ({ deny: 'x' }),
  });
  try {
    h.send(word);
    await until(() => events.some((e) => e.type === 'result'), `the turn of «${word}» to end`);
    const notices = events.filter((e) => e.type === 'notice').map((e) => (e as { text: string }).text);
    return { cards: asked.map((r) => r.toolUseId), before, notices, answers: agent.answers };
  } finally { await h.close(100); }
}

test('the same permission asked twice 4 ms apart is one card, one Historial version and one notice; both get the answer', async () => {
  const r = await run('twice');
  assert.deepEqual(r.cards, ['d1']);
  assert.equal(r.before.length, 1);
  assert.deepEqual(r.notices, ['engine.historyNotKeptOutside:d1.md']);
  assert.deepEqual(r.answers, ['once', 'once']);
});

test('a copy of a denied permission is denied too, never allowed', async () => {
  const r = await run('twice', { answer: 'deny' });
  assert.deepEqual(r.cards, ['d1']);
  assert.deepEqual(r.before, []);
  assert.deepEqual(r.answers, ['no', 'no']);
});

test('a copy that comes after the answer gets the same answer, with no new card', async () => {
  assert.deepEqual((await run('twicelater')).cards, ['d2']);
  const denied = await run('twicelater', { answer: 'deny' });
  assert.deepEqual(denied.cards, ['d2']);
  assert.deepEqual(denied.answers, ['no', 'no']);
});

test('in «Saltarse los permisos» the copy leaves no second notice', async () => {
  const r = await run('twice', { mode: 'bypassPermissions' });
  assert.deepEqual(r.cards, []);
  assert.equal(r.before.length, 1);
  assert.deepEqual(r.notices, ['engine.historyNotKeptOutside:d1.md']);
  assert.deepEqual(r.answers, ['once', 'once']);
});

test('two different calls still ask twice', async () => {
  const r = await run('twoasks');
  assert.deepEqual(r.cards.sort(), ['d3', 'd4']);
  assert.equal(r.before.length, 2);
  assert.equal(r.notices.length, 2);
  assert.deepEqual(r.answers, ['once', 'once']);
});

test('«Permitir siempre» chosen on the first request allows the copy; any reject denies it', () => {
  const options = [{ optionId: 'once', kind: 'allow_once' }, { optionId: 'always', kind: 'allow_always' }, { optionId: 'no', kind: 'reject_once' }, { optionId: 'never', kind: 'reject_always' }];
  const chose = (optionId: string) => decisionOf(options, { outcome: { outcome: 'selected', optionId } }, false);
  assert.equal(chose('always'), 'allow');
  assert.equal(chose('once'), 'allow');
  assert.equal(chose('no'), 'reject');
  assert.equal(chose('never'), 'reject');
  assert.equal(chose('unknown'), 'reject', 'an option it did not offer is no allow');
  assert.equal(decisionOf(options, { outcome: { outcome: 'cancelled' } }, false), 'reject', 'no «once» option: not allowed');
  assert.equal(decisionOf(options, { outcome: { outcome: 'cancelled' } }, true), null, 'stopped: nothing decided');
});

test('an answer is kept for two minutes and no longer', async () => {
  let now = 0;
  const asks = new RepeatedAsks<string>(() => now);
  asks.set('a', Promise.resolve('allow'));
  await Promise.resolve();
  now = REPEAT_MS - 1;
  assert.equal(await asks.get('a'), 'allow');
  now = REPEAT_MS;
  assert.equal(asks.get('a'), undefined);
  assert.equal(asks.size, 0, 'dropped, not only hidden');
});

test('one still waiting is kept however long it waits; a stopped one is not kept', async () => {
  let now = 0;
  const asks = new RepeatedAsks<string>(() => now);
  let answer!: (v: string | null) => void;
  asks.set('a', new Promise((r) => { answer = r; }));
  now = REPEAT_MS * 10;
  assert.ok(asks.get('a'), 'still waiting');
  answer(null);
  await new Promise((r) => setImmediate(r));
  assert.equal(asks.get('a'), undefined);
});

test('the answers kept have a cap: the oldest goes first', async () => {
  const asks = new RepeatedAsks<string>(() => 0);
  for (let i = 0; i <= REPEAT_MAX; i++) asks.set(`id${i}`, Promise.resolve('allow'));
  assert.equal(asks.size, REPEAT_MAX);
  assert.equal(asks.get('id0'), undefined);
  assert.ok(asks.get(`id${REPEAT_MAX}`));
});
