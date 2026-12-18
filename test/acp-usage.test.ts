import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AcpTranslator, usageFromAcp } from '../src/engine/acp/translate.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * What an ACP agent says a turn used: its tokens from the `usage` of `session/prompt`'s answer
 * (ACP's unstable field, read without trusting it) and its cost from the session's running total in
 * `usage_update`, counted from what the session had cost before, also after a resume.
 */
const lines = (await readFile(new URL('./fixtures/opencode-2.3-acp.jsonl', import.meta.url), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { result?: { usage?: unknown } });
type Result = Extract<EngineEvent, { type: 'result' }>;

function translator(): { t: AcpTranslator; results: () => Result[] } {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'u');
  return { t, results: () => events.filter((e): e is Result => e.type === 'result') };
}

const spent = (t: AcpTranslator, amount: number, currency = 'USD') => t.update({ sessionUpdate: 'usage_update', used: 10, size: 100, cost: { amount, currency } });

test('the recorded OpenCode answers: its tokens as Battuta keeps them, the thought inside the output', () => {
  assert.deepEqual(usageFromAcp(lines[20]!.result!.usage), { inputTokens: 7073, outputTokens: 360, cacheReadTokens: 26240, cacheCreationTokens: 0, reasoningTokens: 16 });
  assert.deepEqual(usageFromAcp(lines[36]!.result!.usage), { inputTokens: 114, outputTokens: 4, cacheReadTokens: 8448, cacheCreationTokens: 0 }, 'no thought reported: no reasoning field, never a zero');
  assert.deepEqual(usageFromAcp({ inputTokens: 1, outputTokens: 2, totalTokens: 3, cachedWriteTokens: 7 }), { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 7 });
});

test('the recorded counts are the turn\'s own, not the session\'s so far: the second turn has fewer than the first', () => {
  // ACP v1's unstable schema words its fields «across all turns»; OpenCode sends each turn's alone
  // (its translator's `state.usage.turn`), and ACP v2 says «not cumulative». Read as the turn's.
  const [first, second] = [usageFromAcp(lines[20]!.result!.usage)!, usageFromAcp(lines[36]!.result!.usage)!];
  assert.ok(second.inputTokens < first.inputTokens && second.outputTokens < first.outputTokens);
});

test('what is not a count is «not reported», never a zero', () => {
  for (const bad of [undefined, null, 'x', 12, [], {}, { input_tokens: 5, output_tokens: 3 }, { inputTokens: 5 }, { inputTokens: -1, outputTokens: 2 },
    { inputTokens: 1.5, outputTokens: 2 }, { inputTokens: Number.NaN, outputTokens: 2 }, { inputTokens: 1, outputTokens: Infinity }, { inputTokens: '5', outputTokens: 2 }]) {
    assert.equal(usageFromAcp(bad), null, JSON.stringify(bad));
  }
  // An optional count that is not one is left out; the total is never read, the parts are summed.
  assert.deepEqual(usageFromAcp({ inputTokens: 1, outputTokens: 2, totalTokens: 999, thoughtTokens: -3, cachedReadTokens: 'many', cachedWriteTokens: null }), { inputTokens: 1, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 });
});

test('a turn\'s result carries the answer\'s tokens, or none', () => {
  const { t, results } = translator();
  t.startTurn();
  t.endTurn('end_turn', lines[20]!.result!.usage);
  t.startTurn();
  t.endTurn('end_turn');
  t.startTurn();
  t.endTurn('end_turn', { promptTokens: 3 });
  assert.equal(results()[0]!.usage?.inputTokens, 7073);
  assert.equal(results()[1]!.usage, null);
  assert.equal(results()[2]!.usage, null);
});

test('the cost: from nothing in a new conversation, from the kept total after a resume, unknown without it', () => {
  const fresh = translator();
  fresh.t.startTurn(); spent(fresh.t, 0.1); fresh.t.endTurn('end_turn');
  assert.equal(fresh.results()[0]!.turnCostUsd?.toFixed(2), '0.10');
  assert.equal(fresh.results()[0]!.sessionCostUsd, 0.1, 'the running total, to keep for the next resume');

  const resumed = translator();
  resumed.t.resumedAt(0.3);
  resumed.t.startTurn(); spent(resumed.t, 0.45); resumed.t.endTurn('end_turn');
  assert.equal(resumed.results()[0]!.turnCostUsd?.toFixed(2), '0.15', 'only this turn, not the whole conversation again');
  assert.equal(resumed.results()[0]!.costSource, 'provider');

  const unknown = translator();
  unknown.t.resumedAt(null);
  unknown.t.startTurn(); spent(unknown.t, 0.45); unknown.t.endTurn('end_turn');
  assert.equal(unknown.results()[0]!.turnCostUsd, null, 'without what it had cost before: no price, never the whole total');
  assert.equal(unknown.results()[0]!.costSource, 'none');
  assert.equal(unknown.results()[0]!.sessionCostUsd, 0.45);
  unknown.t.startTurn(); spent(unknown.t, 0.5); unknown.t.endTurn('end_turn');
  assert.equal(unknown.results()[1]!.turnCostUsd?.toFixed(2), '0.05', 'the next turn counts from the total it saw');
});

test('a total that went down is no negative cost: the turn has no price', () => {
  const { t, results } = translator();
  t.resumedAt(0.5);
  t.startTurn(); spent(t, 0.45); t.endTurn('end_turn');
  assert.equal(results()[0]!.turnCostUsd, null);
  assert.equal(results()[0]!.costSource, 'none');
});

test('a cost in another currency keeps no running total in dollars', () => {
  const { t, results } = translator();
  t.startTurn(); spent(t, 2, 'EUR'); t.endTurn('end_turn');
  assert.equal(results()[0]!.turnCostUsd, null);
  assert.equal(results()[0]!.costCurrency, 'EUR');
  assert.equal('sessionCostUsd' in results()[0]!, false);
});
