import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Usage } from '../src/core/usage.ts';
import { tempDir } from './helpers.ts';

/**
 * One measure for every assistant: each turn says its assistant and where its cost comes from;
 * the lines written before do not, and are read as they were, without rewriting the file.
 */
const at = (s: string) => new Date(s).getTime();
const now = at('2026-11-16T12:00:00');
const used = { inputTokens: 100, outputTokens: 50, cacheReadTokens: 800, cacheCreationTokens: 50 };
const none = { tokens: 0, sessions: 0 };

async function withUsage(lines: object[], f: (u: Usage, dir: string) => Promise<void>, bind?: Parameters<Usage['bind']>[0]) {
  const t = await tempDir();
  try {
    if (lines.length) await writeFile(join(t.dir, 'usage.jsonl'), lines.map((l) => JSON.stringify(l)).join('\n') + '\n');
    const u = new Usage(t.dir, () => now);
    await u.load();
    if (bind) u.bind(bind);
    await f(u, t.dir);
  } finally { await t.cleanup(); }
}

const old = (o: object) => ({ at: at('2026-11-16T09:00:00'), sessionId: 'a', projectPath: '/w/x', model: 'opus', costUsd: 0.5, tokens: 1000, ...o });

test('a new turn is written with its assistant and where its cost comes from', async () => {
  await withUsage([], async (u, dir) => {
    await u.turn({ at: at('2026-11-16T10:00:00'), sessionId: 'o', projectPath: '/w/x', assistant: 'opencode', model: 'opencode/big-pickle', provider: 'opencode', costUsd: 0, costSource: 'provider', usage: used });
    await u.turn({ at: at('2026-11-16T10:30:00'), sessionId: 'c', projectPath: '/w/x', assistant: 'claude-code', model: 'opus', provider: 'claude', costUsd: 0.2, costSource: 'claude', usage: used });
    const lines = (await readFile(join(dir, 'usage.jsonl'), 'utf8')).trim().split('\n').map((l) => JSON.parse(l));
    assert.equal(lines[0].assistant, 'opencode');
    assert.equal(lines[0].costSource, 'provider');
    assert.equal(lines[1].assistant, 'claude-code');
    assert.equal('provider' in lines[1], false, 'Claude\'s account stays without provider, as before');
  });
});

test('a line from before is Claude Code\'s, unless the session is another assistant\'s; one no longer known is Claude Code\'s', async () => {
  const assistants: Record<string, string> = { archived: 'opencode', claude: 'claude-code' };
  await withUsage([
    old({ sessionId: 'claude' }),
    old({ sessionId: 'archived', model: 'opencode/big-pickle', provider: 'opencode', costUsd: 0, tokens: 0 }),
    old({ sessionId: 'gone' }),
  ], async (u) => {
    const v = u.view('today', none);
    assert.deepEqual(v.byAssistant.map((r) => [r.key, r.turns]).sort(), [['claude-code', 2], ['opencode', 1]]);
  }, { assistantOf: (id) => assistants[id] });
});

test('before the sessions are known, a line from before waits: it is read again when they are', async () => {
  await withUsage([old({ sessionId: 'oc', provider: 'opencode', model: 'opencode/big-pickle', costUsd: 0, tokens: 0 })], async (u) => {
    assert.deepEqual(u.view('today', none).byAssistant.map((r) => r.key), ['claude-code']);
    u.bind({ assistantOf: () => 'opencode' });
    assert.deepEqual(u.view('today', none).byAssistant.map((r) => r.key), ['opencode'], 'resolved when summed, not when loaded');
  });
});

test('two people: each one\'s Uso asks its own sessions', async () => {
  const t = await tempDir();
  try {
    const line = JSON.stringify(old({ sessionId: 'same-id' })) + '\n';
    const homes = [join(t.dir, 'ana'), join(t.dir, 'bea')];
    const { mkdir } = await import('node:fs/promises');
    for (const h of homes) { await mkdir(h, { recursive: true }); await writeFile(join(h, 'usage.jsonl'), line); }
    const ana = new Usage(homes[0]!, () => now); await ana.load(); ana.bind({ assistantOf: () => 'opencode' });
    const bea = new Usage(homes[1]!, () => now); await bea.load(); bea.bind({ assistantOf: () => undefined });
    assert.deepEqual(ana.view('today', none).byAssistant.map((r) => r.key), ['opencode']);
    assert.deepEqual(bea.view('today', none).byAssistant.map((r) => r.key), ['claude-code'], 'never the other person\'s register');
  } finally { await t.cleanup(); }
});

test('where an old line\'s cost comes from: a price, a flat rate, unknown; an old OpenCode 0 on its own provider is free', async () => {
  await withUsage([
    old({ sessionId: 'c1' }),
    old({ sessionId: 'c2', provider: 'ollama-cloud', costUsd: null }),
    old({ sessionId: 'c3', provider: 'deepseek', costUsd: null }),
    old({ sessionId: 'o1', provider: 'opencode', model: 'opencode/big-pickle', costUsd: 0, tokens: 0 }),
    old({ sessionId: 'o2', provider: 'openai', model: 'openai/gpt-6', costUsd: 0, tokens: 0 }),
    old({ sessionId: 'o3', provider: 'openai', model: 'openai/gpt-6', costUsd: 0.3, tokens: 0 }),
  ], async (u) => {
    const v = u.view('today', none);
    const row = (k: string) => v.bySession.find((r) => r.key === k)!;
    assert.equal(row('c1').unpriced, 0);
    assert.equal(row('c2').plan, 1, 'a flat-rate provider\'s turn without a price is «cuota fija»');
    assert.equal(row('c3').unpriced, 1, 'Claude Code on a model without a price');
    assert.equal(row('o1').unpriced, 0, 'OpenCode\'s free model: 0 $');
    assert.equal(row('o2').unpriced, 1, 'OpenCode\'s 0 on another provider: no price known');
    assert.equal(row('o3').unpriced, 0);
    assert.equal(row('o3').costUsd, 0.3);
    for (const k of ['o1', 'o2', 'o3']) assert.equal(row(k).untokened, 1, `${k}: OpenCode\'s old turns did not report tokens`);
    assert.equal(row('c1').untokened, 0, 'an old Claude line has its total, only not split');
  }, { assistantOf: (id) => (id.startsWith('o') ? 'opencode' : 'claude-code'), flatRate: (p) => p === 'ollama-cloud' });
});

test('a short question is its own row per caller, never a session; its spend counts over the window', async () => {
  await withUsage([], async (u) => {
    const short = (o: object) => u.turn({
      at: at('2026-11-16T10:00:00'), sessionId: '', projectPath: '', assistant: 'direct', model: 'gpt-6', provider: 'openai',
      costUsd: 0.02, costSource: 'provider', usage: used, kind: 'short', caller: 'mail', ...o,
    });
    await short({});
    await short({});
    await short({ caller: 'automation', costUsd: 0, costSource: 'plan', provider: 'ollama' });
    await short({ at: at('2026-11-15T09:00:00') });
    await short({ caller: 'mail', costUsd: null, costSource: 'none' });
    await u.turn({ at: at('2026-11-16T11:00:00'), sessionId: 's1', projectPath: '/w/x', assistant: 'opencode', model: 'openai/gpt-6', provider: 'openai', costUsd: 0.1, costSource: 'provider', usage: used });

    const v = u.view('today', none);
    assert.deepEqual(v.byShort?.map((r) => [r.key, r.turns]), [['mail', 3], ['automation', 1]], 'one row per caller');
    assert.deepEqual(v.bySession.map((r) => r.key), ['s1'], 'a short question is never a session');
    assert.deepEqual(v.byProject.map((r) => r.key), ['/w/x'], 'nor a project of its own');
    assert.deepEqual(v.byAssistant.map((r) => [r.key, r.turns]).sort(), [['direct', 4], ['opencode', 1]]);
    assert.equal(v.totals.turns, 5);

    const since = at('2026-11-15T12:00:00');
    assert.deepEqual(u.spentSince('mail', since), { costUsd: 0.04, tokens: 3000, unpriced: true });
    assert.deepEqual(u.spentSince('automation', since), { costUsd: 0, tokens: 1000, unpriced: false }, 'a flat rate: no cost, tokens count');
    assert.deepEqual(u.spentSince('nobody', since), { costUsd: 0, tokens: 0, unpriced: false });
    assert.deepEqual(u.spentSince('mail', at('2026-11-16T11:00:00')), { costUsd: 0, tokens: 0, unpriced: false }, 'the window moves: the 10:00 lines are behind');
    assert.deepEqual(u.spentSince('mail', at('2026-11-16T09:00:00')), { costUsd: 0.04, tokens: 3000, unpriced: true }, 'and takes them again from before');
  });
});

test('an old short question of a flat-rate provider is read as «cuota fija», without a figure; another provider\'s cost stays, and the file too', async () => {
  const short = { sessionId: '', projectPath: '', assistant: 'direct', kind: 'short', provider: 'opencode-go', model: 'deepseek' };
  await withUsage([
    old({ ...short, caller: 'failed', costSource: 'none', costUsd: null, ok: false }),
    old({ ...short, caller: 'priced', costSource: 'provider', costUsd: 0.5 }),
    old({ ...short, caller: 'paid', provider: 'openrouter', costSource: 'provider', costUsd: 0.25 }),
  ], async (u, dir) => {
    const before = await readFile(join(dir, 'usage.jsonl'), 'utf8');
    const v = u.view('today', none);
    const row = (k: string) => { const r = v.byShort!.find((x) => x.key === k)!; return [r.costUsd, r.plan, r.unpriced]; };
    assert.deepEqual(row('failed'), [0, 1, 0]);
    assert.deepEqual(row('priced'), [0, 1, 0]);
    assert.deepEqual(row('paid'), [0.25, 0, 0]);
    assert.equal(v.totals.costUsd, 0.25);
    assert.equal(u.spentSince('priced', at('2026-11-16T00:00:00')).costUsd, 0, 'nor does it count for a cap in dollars');
    assert.equal(await readFile(join(dir, 'usage.jsonl'), 'utf8'), before);
  }, { flatRate: (p) => p === 'opencode-go' });
});

test('totals and rows say how many turns have no price and how many did not report tokens', async () => {
  await withUsage([], async (u) => {
    const t = (o: object) => u.turn({ at: at('2026-11-16T10:00:00'), sessionId: 's', projectPath: '/w/x', assistant: 'opencode', model: 'openai/gpt-6', provider: 'openai', costUsd: 0.1, costSource: 'provider', usage: used, ...o });
    await t({});
    await t({ costUsd: null, costSource: 'none' });
    await t({ costUsd: null, costSource: 'none', usage: null });
    await t({ costUsd: null, costSource: 'plan', provider: 'ollama-cloud' });
    const v = u.view('today', none);
    assert.deepEqual(v.totals, { costUsd: 0.1, tokens: 3000, turns: 4, unpriced: 2, untokened: 1, plan: 1 });
    assert.equal(v.series[0]!.untokened, 1, 'the day says it too');
    const s = u.series('s', 30);
    assert.deepEqual(s.map((p) => p.unreported ?? false), [false, false, true, false], 'a turn without tokens is marked, not a zero column');
    assert.deepEqual(s.map((p) => p.unpriced ?? 0), [0, 1, 1, 0], 'and one without a known price');
    assert.equal(v.series[0]!.unpriced, 2, 'the day counts them');
  });
});

test('Uso filters by assistant and provider, and says which there are in the period', async () => {
  await withUsage([], async (u) => {
    const t = (o: object) => u.turn({ at: at('2026-11-16T10:00:00'), sessionId: 's', projectPath: '/w/x', assistant: 'claude-code', model: 'opus', provider: 'claude', costUsd: 0.1, costSource: 'claude', usage: used, ...o });
    await t({});
    await t({ sessionId: 'r', provider: 'openrouter', costSource: 'provider' });
    await t({ sessionId: 'o', assistant: 'opencode', provider: 'openrouter', costSource: 'provider', projectPath: '/w/y' });
    await t({ sessionId: 'f', assistant: 'opencode', provider: 'opencode', costUsd: 0, costSource: 'provider' });
    const all = u.view('today', none);
    assert.deepEqual(all.choices, [
      { assistant: 'claude-code', provider: 'claude' }, { assistant: 'claude-code', provider: 'openrouter' },
      { assistant: 'opencode', provider: 'opencode' }, { assistant: 'opencode', provider: 'openrouter' },
    ]);
    assert.equal(u.view('today', none, [], { assistant: 'opencode' }).totals.turns, 2);
    assert.equal(u.view('today', none, [], { provider: 'openrouter' }).totals.turns, 2, 'a provider across assistants');
    assert.equal(u.view('today', none, [], { assistant: 'opencode', provider: 'openrouter' }).totals.turns, 1);
    const y = u.view('today', none, [], { project: '/w/y' });
    assert.equal(y.totals.turns, 1);
    assert.deepEqual(y.choices, [{ assistant: 'opencode', provider: 'openrouter' }], 'the choices of that project');
    const filtered = u.view('today', none, [], { assistant: 'opencode' });
    assert.equal(filtered.choices.length, 4, 'the choices do not shrink with the assistant or provider chosen');
    assert.deepEqual(all.byAssistant.map((r) => r.key), ['claude-code', 'opencode']);
  });
});

test('a turn that failed before using anything is neither unpriced nor unreported; nor is a Claude Code turn without counts', async () => {
  await withUsage([old({ sessionId: 'c-old-failed', costUsd: null, tokens: 0 })], async (u) => {
    await u.turn({ at: at('2026-11-16T10:00:00'), sessionId: 'c', projectPath: '/w/x', assistant: 'claude-code', model: 'opus', costUsd: null, costSource: 'none', usage: null, ok: false });
    await u.turn({ at: at('2026-11-16T10:00:00'), sessionId: 'o', projectPath: '/w/x', assistant: 'opencode', model: 'openai/gpt-6', provider: 'openai', costUsd: null, costSource: 'none', usage: null, ok: false });
    await u.turn({ at: at('2026-11-16T10:00:00'), sessionId: 'o', projectPath: '/w/x', assistant: 'opencode', model: 'openai/gpt-6', provider: 'openai', costUsd: null, costSource: 'none', usage: null, ok: true });
    const v = u.view('today', none);
    assert.equal(v.totals.untokened, 1, 'only the good OpenCode turn without tokens');
    assert.equal(v.totals.unpriced, 1);
    assert.deepEqual(u.series('o', 30).map((p) => p.unreported ?? false), [false, true]);
  }, { assistantOf: (id) => (id === 'o' ? 'opencode' : 'claude-code') });
});
