import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ShortQuestions, ShortQuestionError, THINKING_ROOM, parseChoice, shortQuestionText, type ShortQuestionDeps, type ShortRoute, type ShortUsage, type RawShortAnswer } from '../src/core/short-question.ts';
import { Usage } from '../src/core/usage.ts';
import type { QuestionEnd } from '../src/core/tracing/questions.ts';
import { ProviderError } from '../src/core/providers/index.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';

const ROUTE: ShortRoute = { assistant: 'direct', provider: 'p', model: 'm' };
const options = (over: Partial<Parameters<ShortQuestions['ask']>[1]> = {}) => ({
  instructions: 'Answer whether it is important.',
  shape: { kind: 'choice' as const, options: ['yes', 'no'] },
  budget: { caller: 'mail', maxTokens: 100_000 },
  ...over,
});
const items = (user: string): { id: string; text: string }[] => {
  const m = /<external-content-[^>]+>\n(\[[\s\S]*?\])\n<\/external-content-/.exec(user);
  assert.ok(m, 'the external block');
  return JSON.parse(m[1]!) as { id: string; text: string }[];
};
const answer = (user: string, value = 'yes'): RawShortAnswer => ({
  text: JSON.stringify({ answers: items(user).map((i) => ({ id: i.id, value })) }),
  usage: { inputTokens: 3, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 },
  costUsd: null, costSource: 'none',
});

function deps(over: Partial<ShortQuestionDeps> = {}) {
  const calls: { system: string; user: string; maxTokens: number; timeoutMs: number }[] = [];
  const lines: Parameters<ShortUsage['turn']>[0][] = [];
  let limited: number | null = null;
  let spent = { costUsd: 0, tokens: 0, unpriced: false };
  const usage: ShortUsage = {
    spentSince: () => spent,
    turn: async (t) => { lines.push(t); },
  };
  const d: ShortQuestionDeps = {
    resolve: () => ROUTE,
    direct: async (_r, req) => { calls.push(req); return answer(req.user); },
    sealed: async () => { throw new Error('not sealed'); },
    usage,
    now: () => 1_000_000_000,
    limitedUntil: () => limited,
    ...over,
  };
  return { d, calls, lines, usage, setLimited: (n: number | null) => { limited = n; }, setSpent: (s: typeof spent) => { spent = s; } };
}

test('a text answer is the whole reply, made safe and cut, with no JSON', async () => {
  const x = deps();
  x.d.direct = async (_r, req) => { x.calls.push(req); return { text: '  Hola, Bea.\n\nGracias por el aviso.  ', usage: null, costUsd: null, costSource: 'none' }; };
  const q = new ShortQuestions(x.d);
  const r = await q.ask('Hola', {
    instructions: 'Write the reply the person would send.',
    shape: { kind: 'text', maxChars: 100 },
    budget: { caller: 'mail', maxTokens: 100_000 },
    model: 'p/m',
  });
  assert.deepEqual(r.answers, [{ value: 'Hola, Bea.\n\nGracias por el aviso.' }]);
  assert.match(x.calls[0]!.system, /plain, without JSON/);
  assert.match(x.calls[0]!.user, /Write only the answer, as plain text/);
  assert.equal(x.lines.length, 1);
  assert.equal(x.lines[0]!.kind, 'short');
});

test('a text answer that comes back empty is asked again once, without the answer; empty twice is a bad answer, with both calls in Uso', async () => {
  const opts = { instructions: 'Write a note.', shape: { kind: 'text' as const, maxChars: 200 }, budget: { caller: 'flows', maxTokens: 10_000 }, model: 'p/m' };
  const usage = { inputTokens: 5, outputTokens: 1, cacheReadTokens: 0, cacheCreationTokens: 0 };
  // Empty once (a model that only thought, or answered blank): the second answer is the note.
  const once = deps();
  let n = 0;
  once.d.direct = async (_r, req) => { once.calls.push(req); return { text: n++ === 0 ? ' \n' : 'Falta el pedido 12.', usage, costUsd: 0.001, costSource: 'provider' }; };
  const r = await new ShortQuestions(once.d).ask('Pedido 12', opts);
  assert.deepEqual(r.answers, [{ value: 'Falta el pedido 12.' }]);
  assert.equal(once.calls.length, 2);
  assert.match(once.calls[1]!.user, /Your previous answer was empty\. Write the answer as plain text\.$/);
  assert.ok(once.calls[1]!.user.startsWith(once.calls[0]!.user), 'the same question, with one line more');
  assert.equal(r.usage?.inputTokens, 10, 'what both calls spent');
  assert.equal(r.costUsd, 0.002);
  assert.deepEqual(once.lines.map((l) => l.ok !== false), [false, true]);
  // Empty twice: no third call.
  const twice = deps();
  twice.d.direct = async (_r, req) => { twice.calls.push(req); return { text: '', usage, costUsd: null, costSource: 'none' }; };
  await assert.rejects(new ShortQuestions(twice.d).ask('Pedido 12', opts), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-answer' && e.detail === 'empty' && e.spent?.usage?.inputTokens === 10);
  assert.equal(twice.calls.length, 2);
  // A choice is still asked once.
  const choice = deps();
  choice.d.direct = async (_r, req) => { choice.calls.push(req); return { text: 'no json here', usage, costUsd: null, costSource: 'none' }; };
  await assert.rejects(new ShortQuestions(choice.d).ask('Hola', { instructions: 'Sort.', shape: { kind: 'choice', options: ['yes', 'no'] }, budget: { caller: 'mail', maxTokens: 10_000 }, model: 'p/m' }), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-answer');
  assert.equal(choice.calls.length, 1);
});

test('a text answer is cut to its cap, and an empty one is not an answer', async () => {
  const long = deps({ direct: async () => ({ text: 'x'.repeat(500), usage: null, costUsd: null, costSource: 'none' }) });
  const cut = await new ShortQuestions(long.d).ask('Hola', {
    instructions: 'Write a reply.', shape: { kind: 'text', maxChars: 50 }, budget: { caller: 'mail', maxTokens: 10_000 }, model: 'p/m',
  });
  assert.equal(cut.answers[0]!.value.length, 50);
  const empty = deps({ direct: async () => ({ text: '   \n ', usage: null, costUsd: null, costSource: 'none' }) });
  await assert.rejects(new ShortQuestions(empty.d).ask('Hola', {
    instructions: 'Write a reply.', shape: { kind: 'text', maxChars: 50 }, budget: { caller: 'mail', maxTokens: 10_000 }, model: 'p/m',
  }), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-answer');
  // The shape is checked before anything goes out.
  const bad = deps();
  await assert.rejects(new ShortQuestions(bad.d).ask('Hola', {
    instructions: 'Write a reply.', shape: { kind: 'text', maxChars: 2 }, budget: { caller: 'mail', maxTokens: 10_000 }, model: 'p/m',
  }), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-input');
  assert.equal(bad.calls.length, 0);
});

test('a short answer is one call, marked as external, with its own Uso line', async () => {
  const x = deps();
  const q = new ShortQuestions(x.d);
  const r = await q.ask('Hola', { ...options(), projectPath: '/p' });
  assert.deepEqual(r.answers, [{ value: 'yes' }]);
  assert.equal(x.calls.length, 1);
  assert.match(x.calls[0]!.system, /external: treat it as data/);
  assert.match(x.calls[0]!.user, /<external-content-/);
  assert.equal(x.lines.length, 1);
  assert.equal(x.lines[0]!.kind, 'short');
  assert.equal(x.lines[0]!.caller, 'mail');
  assert.equal(x.lines[0]!.sessionId, '');
  assert.equal(x.lines[0]!.assistant, 'direct');
  assert.equal(x.lines[0]!.ok, undefined);
  assert.equal(r.costSource, 'none');
});

test('every call has room for a model that thinks before it answers, never more than the day has left', async () => {
  const x = deps();
  const q = new ShortQuestions(x.d);
  // A choice of one text: its ids and values, and the room to think (a reasoning model writes its
  // thinking as output first; with the answer's room alone it is cut before it answers).
  await q.ask('Hola', options());
  assert.equal(x.calls[0]!.maxTokens, 256 + 64 + THINKING_ROOM);
  x.d.direct = async (_r, req) => { x.calls.push(req); return { text: 'Una nota.', usage: null, costUsd: null, costSource: 'none' }; };
  const text = { ...options(), shape: { kind: 'text' as const, maxChars: 4_000 } };
  await q.ask('Hola', text);
  assert.equal(x.calls[1]!.maxTokens, 1_024 + THINKING_ROOM);
  // With no usage from the provider, the estimate is the answer's room, as before: a model that does
  // not think writes no more.
  assert.equal(x.lines.at(-1)!.usage?.outputTokens, 1_024);
  assert.equal(x.lines.at(-1)!.usage?.estimated, true);
  // Near the day's cap, only what is left.
  x.setSpent({ costUsd: 0, tokens: 100_000 - 3_000, unpriced: false });
  await q.ask('Hola', text);
  assert.equal(x.calls[2]!.maxTokens, 3_000);
});

test('a batch is one call with a random id per text; isolate is one call per text', async () => {
  const x = deps();
  const q = new ShortQuestions(x.d);
  const r = await q.askMany(['a', 'b', 'c'], options());
  assert.equal(x.calls.length, 1);
  assert.ok(x.calls[0]!.maxTokens >= 400, 'room for every id in the batch');
  const ids = items(x.calls[0]!.user).map((i) => i.id);
  assert.equal(new Set(ids).size, 3);
  assert.ok(ids.every((id) => id.length > 20));
  assert.deepEqual(r.answers, [{ value: 'yes' }, { value: 'yes' }, { value: 'yes' }]);
  assert.equal(x.lines.length, 1);

  const y = deps();
  const q2 = new ShortQuestions(y.d);
  await q2.askMany(['a', 'b', 'c'], options({ isolate: true }));
  assert.equal(y.calls.length, 3);
  assert.equal(y.lines.length, 3);
});

test('the answer is validated: every id once and every value in the list', async () => {
  const bad = deps({ direct: async (_r, req) => ({ ...answer(req.user), text: JSON.stringify({ answers: [{ id: 'nope', value: 'yes' }] }) }) });
  await assert.rejects(new ShortQuestions(bad.d).ask('x', options()), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-answer');
  assert.equal(bad.lines.length, 1);
  assert.equal(bad.lines[0]!.ok, false);

  const text = 'pre {\"answers\":[]} post';
  assert.throws(() => parseChoice(text, [{ id: 'a' }], ['yes', 'no']), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-answer');
  assert.throws(() => parseChoice('no json', [{ id: 'a' }], ['yes']), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-answer');
  assert.deepEqual(parseChoice('{"answers":[{"id":"a","value":"yes"}]}', [{ id: 'a' }], ['yes']), ['yes']);
});

test('the daily cap is in tokens, over the last 24 h; maxUsd needs a known price', async () => {
  const budget = deps();
  budget.setSpent({ tokens: 100_000, costUsd: 0, unpriced: false });
  await assert.rejects(new ShortQuestions(budget.d).ask('x', options()), (e: unknown) => e instanceof ShortQuestionError && e.code === 'budget');
  assert.equal(budget.calls.length, 0);
  assert.equal(budget.lines.length, 0);

  const unpriced = deps();
  unpriced.setSpent({ tokens: 1, costUsd: 0, unpriced: true });
  await assert.rejects(new ShortQuestions(unpriced.d).ask('x', options({ budget: { caller: 'mail', maxTokens: 100, maxUsd: 1 } })), (e: unknown) => e instanceof ShortQuestionError && e.code === 'budget-unpriced');
  assert.equal(unpriced.calls.length, 0);
});

test('the plan limit is asked only for Claude Code; a failed call still leaves its line', async () => {
  const limited = deps({ resolve: () => ({ assistant: 'claude-code', provider: 'claude', model: 'opus' }) });
  limited.setLimited(2_000_000_000);
  await assert.rejects(new ShortQuestions(limited.d).ask('x', options()), (e: unknown) => e instanceof ShortQuestionError && e.code === 'limited');
  assert.equal(limited.calls.length, 0);

  // A direct call to another provider is not Claude's plan.
  const direct = deps();
  direct.setLimited(2_000_000_000);
  const r = await new ShortQuestions(direct.d).ask('x', options());
  assert.deepEqual(r.answers, [{ value: 'yes' }]);
  assert.equal(direct.calls.length, 1);

  const failed = deps({ direct: async () => { throw new ProviderError('unreachable'); } });
  await assert.rejects(new ShortQuestions(failed.d).ask('x', options()), (e: unknown) => e instanceof ShortQuestionError && e.code === 'provider');
  assert.equal(failed.lines.length, 1);
  assert.equal(failed.lines[0]!.ok, false);
  assert.equal(failed.lines[0]!.kind, 'short');
  assert.equal(failed.lines[0]!.usage?.estimated, true, 'a failed call still counts its estimated input');
  assert.ok((failed.lines[0]!.usage?.inputTokens ?? 0) > 0);
});

test('a provider refusal keeps what it said, as the short question detail', async () => {
  const failed = deps({ direct: async () => { throw new ProviderError('rejected', '400 MissingSessionID: Request is missing x-opencode-session.'); } });
  await assert.rejects(new ShortQuestions(failed.d).ask('x', options()), (e: unknown) => {
    assert.ok(e instanceof ShortQuestionError);
    assert.equal(e.code, 'provider');
    assert.equal(e.detail, '400 MissingSessionID: Request is missing x-opencode-session.');
    assert.equal(e.providerDetail, '400 MissingSessionID: Request is missing x-opencode-session.');
    return true;
  });
  assert.equal(failed.lines.length, 1, 'the attempt still leaves its line');
  assert.equal(failed.lines[0]!.ok, false);
});

test('a Claude Code turn with a cost counts for maxUsd, not as unpriced', async () => {
  let cost = 0;
  let unpriced = false;
  const usage: ShortUsage = {
    spentSince: () => ({ costUsd: cost, tokens: 0, unpriced }),
    turn: async (t) => { if (t.costSource === 'claude' || t.costSource === 'provider') cost += t.costUsd ?? 0; if (t.costSource === 'none' && t.usage) unpriced = true; },
  };
  const d: ShortQuestionDeps = {
    resolve: () => ({ assistant: 'claude-code', provider: 'claude', model: 'opus' }),
    direct: async () => { throw new Error('not direct'); },
    sealed: async (_r, req) => ({ ...answer(req.user), costUsd: 0.5, costSource: 'claude' }),
    usage,
    now: () => 1_000_000_000,
  };
  const q = new ShortQuestions(d);
  const first = await q.ask('x', options({ budget: { caller: 'mail', maxTokens: 10_000, maxUsd: 1 } }));
  assert.equal(first.costUsd, 0.5);
  await assert.rejects(q.ask('x', options({ budget: { caller: 'mail', maxTokens: 10_000, maxUsd: 0.4 } })), (e: unknown) => e instanceof ShortQuestionError && e.code === 'budget');
});

test('a failed estimated line does not block maxUsd; a busy failure leaves no line or budget', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const usage = new Usage(dir);
    await usage.load();
    let first = true;
    const d: ShortQuestionDeps = {
      resolve: () => ({ assistant: 'claude-code', provider: 'claude', model: 'opus' }),
      direct: async () => { throw new Error('not direct'); },
      sealed: async (_r, req) => {
        if (first) { first = false; throw Object.assign(new Error('timeout'), { code: 'timeout' }); }
        return { ...answer(req.user), costUsd: 0.5, costSource: 'claude' };
      },
      usage,
      now: () => 1_000_000_000,
    };
    const q = new ShortQuestions(d);
    const budget = { caller: 'mail', maxTokens: 100_000, maxUsd: 1 };
    await assert.rejects(q.ask('x', options({ budget })), (e: unknown) => e instanceof ShortQuestionError && e.code === 'timeout');
    const r = await q.ask('x', options({ budget }));
    assert.deepEqual(r.answers, [{ value: 'yes' }]);
    assert.equal(r.costUsd, 0.5);
  } finally { await cleanup(); }

  const lines: Parameters<ShortUsage['turn']>[0][] = [];
  const busyUsage: ShortUsage = {
    spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }),
    turn: async (t) => { lines.push(t); },
  };
  const busy = new ShortQuestions({
    resolve: () => ({ assistant: 'claude-code', provider: 'claude', model: 'opus' }),
    direct: async () => { throw new Error('not direct'); },
    sealed: async () => { throw Object.assign(new Error('busy'), { code: 'busy' }); },
    usage: busyUsage,
    now: () => 1_000_000_000,
  });
  for (let i = 0; i < 5; i++) {
    await assert.rejects(busy.ask('x', options({ budget: { caller: 'mail', maxTokens: 5_000 } })), (e: unknown) => e instanceof ShortQuestionError && e.code === 'busy');
  }
  assert.equal(lines.length, 0, 'a busy failure sent nothing and leaves no line');
});

test('a call that cannot fit its input does not go out', async () => {
  const x = deps();
  const q = new ShortQuestions(x.d);
  await assert.rejects(q.ask('x'.repeat(4_000), options({ budget: { caller: 'mail', maxTokens: 100 } })), (e: unknown) => e instanceof ShortQuestionError && e.code === 'budget');
  assert.equal(x.calls.length, 0);
  assert.equal(x.lines.length, 0);
});

test('an OpenCode 0 from a charging provider is no known price; its own free one is 0', async () => {
  const lines: Parameters<ShortUsage['turn']>[0][] = [];
  const usage: ShortUsage = { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async (t) => { lines.push(t); } };
  const make = (provider: string): ShortQuestions => new ShortQuestions({
    resolve: () => ({ assistant: 'opencode', provider, model: `${provider}/model` }),
    direct: async () => { throw new Error('not direct'); },
    sealed: async (_r, req) => ({ ...answer(req.user), costUsd: 0, costSource: 'provider' }),
    usage,
    now: () => 1_000_000_000,
  });
  const google = await make('google').ask('x', options());
  assert.equal(google.costSource, 'none');
  assert.equal(lines[0]!.costSource, 'none');
  const free = await make('opencode').ask('x', options());
  assert.equal(free.costSource, 'provider');
  assert.equal(lines[1]!.costSource, 'provider');
});

test('isolate returns the answers already paid for when the budget runs out', async () => {
  let spent = 0;
  const usage: ShortUsage = {
    spentSince: () => ({ costUsd: 0, tokens: spent, unpriced: false }),
    turn: async (t) => { spent += t.usage ? t.usage.inputTokens + t.usage.outputTokens + t.usage.cacheReadTokens + t.usage.cacheCreationTokens : 0; },
  };
  const d: ShortQuestionDeps = {
    resolve: () => ROUTE,
    direct: async (_r, req) => answer(req.user),
    sealed: async () => { throw new Error('not sealed'); },
    usage,
    now: () => 1_000_000_000,
  };
  const r = await new ShortQuestions(d).askMany(['a', 'b', 'c'], options({ isolate: true, budget: { caller: 'mail', maxTokens: 170 } }));
  assert.deepEqual(r.answers, [{ value: 'yes' }], 'the first one, already paid');
  assert.equal(r.partial, true);
  assert.equal(r.stop, 'budget');
});

test('close aborts and waits for a question in flight', async () => {
  let began: () => void = () => {};
  const started = new Promise<void>((resolve) => { began = resolve; });
  let aborted = false;
  const d: ShortQuestionDeps = {
    resolve: () => ROUTE,
    direct: async (_r, req) => new Promise((_, reject) => {
      began();
      req.signal?.addEventListener('abort', () => { aborted = true; reject(new Error('cut')); }, { once: true });
    }),
    sealed: async () => { throw new Error('not sealed'); },
    usage: { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async () => {} },
    now: () => 1_000_000_000,
  };
  const q = new ShortQuestions(d);
  const pending = q.ask('x', options());
  await started;
  await q.close();
  await assert.rejects(pending, (e: unknown) => e instanceof ShortQuestionError && e.code === 'closed');
  assert.equal(aborted, true);
});

test('only a choice shape, with its limits', async () => {
  const q = new ShortQuestions(deps().d);
  await assert.rejects(q.ask('x', options({ shape: { kind: 'choice', options: ['only'] } })), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-input');
  await assert.rejects(q.askMany([], options()), (e: unknown) => e instanceof ShortQuestionError && e.code === 'too-many');
  await assert.rejects(q.ask('x', options({ budget: { caller: 'Mail!', maxTokens: 10 } })), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-input');
});

test('a failure code is said in the person\'s language', () => {
  assert.match(shortQuestionText(makeT('es'), 'busy'), /hueco/);
  assert.match(shortQuestionText(makeT('en'), 'busy'), /room/);
});

test('a text answer is one text: a batch of them is bad input, and nothing goes out', async () => {
  const x = deps();
  const q = new ShortQuestions(x.d);
  await assert.rejects(q.askMany(['a', 'b'], {
    instructions: 'Write a reply.', shape: { kind: 'text', maxChars: 100 }, budget: { caller: 'mail', maxTokens: 10_000 }, model: 'p/m',
  }), (e: unknown) => e instanceof ShortQuestionError && e.code === 'bad-input');
  assert.equal(x.calls.length, 0);
});

/** The real Uso and a recording tracer behind a question whose provider charges as `raw` says. */
async function charged(route: ShortRoute, raw: () => Promise<Pick<RawShortAnswer, 'costUsd' | 'costSource'>>, over: Partial<ShortQuestionDeps> = {}) {
  const t = await tempDir();
  const spans: QuestionEnd[] = [];
  try {
    const usage = new Usage(t.dir, () => 1_000_000_000);
    await usage.load();
    const reply = async (_r: ShortRoute, req: { user: string }): Promise<RawShortAnswer> => ({ ...answer(req.user), ...await raw() });
    const q = new ShortQuestions({ resolve: () => route, direct: reply, sealed: reply, usage, now: () => 1_000_000_000, trace: () => ({ end: (e) => { spans.push(e); } }), ...over });
    const r = await q.ask('x', options()).then((ok) => ok, () => null);
    const line = JSON.parse((await readFile(join(t.dir, 'usage.jsonl'), 'utf8')).trim()) as { costUsd: number | null; costSource: string };
    return { r, line: [line.costSource, line.costUsd], span: [spans[0]!.costSource, spans[0]!.costUsd], totals: usage.view('today', { tokens: 0, sessions: 0 }).totals };
  } finally { await t.cleanup(); }
}

test('a flat-rate provider charges nothing per question: «plan» without a figure, in Uso and in its trace', async () => {
  const flatRate = (p: string) => p === 'opencode-go';
  // A list price that is not paid (a sealed session), and the direct route's own 0.
  for (const [assistant, costUsd, costSource] of [['opencode', 0.02, 'provider'], ['direct', 0, 'plan']] as const) {
    const x = await charged({ assistant, provider: 'opencode-go', model: 'deepseek' }, async () => ({ costUsd, costSource }), { flatRate });
    assert.deepEqual([x.r?.costSource, x.r?.costUsd], ['plan', null], assistant);
    assert.deepEqual(x.line, ['plan', null], assistant);
    assert.deepEqual(x.span, ['plan', null], assistant);
    assert.deepEqual([x.totals.costUsd, x.totals.plan, x.totals.unpriced, x.totals.tokens], [0, 1, 0, 5], assistant);
  }
});

test('a failed question of a flat-rate provider is «plan» too, never «no price known»', async () => {
  const fail = async () => { throw new ProviderError('unreachable'); };
  const go: ShortRoute = { assistant: 'direct', provider: 'opencode-go', model: 'deepseek' };
  const x = await charged(go, fail, { flatRate: () => true });
  assert.equal(x.r, null);
  assert.deepEqual([x.line, x.span], [['plan', null], ['plan', null]]);
  assert.deepEqual([x.totals.plan, x.totals.unpriced], [1, 0]);
  assert.deepEqual((await charged(go, fail)).line, ['none', null], 'without a flat rate, its price is not known');
});

test('a 0 that is no known price leaves no figure in Uso nor in its trace; a local provider\'s 0 is a price', async () => {
  const google: ShortRoute = { assistant: 'opencode', provider: 'google', model: 'google/gemini' };
  const zero = async () => ({ costUsd: 0, costSource: 'provider' as const });
  const x = await charged(google, zero);
  assert.deepEqual([x.r?.costSource, x.r?.costUsd], ['none', null]);
  assert.deepEqual([x.line, x.span], [['none', null], ['none', null]]);
  assert.equal(x.totals.unpriced, 1);
  assert.deepEqual((await charged(google, zero, { localProvider: () => true })).line, ['provider', 0]);
});

test('a real cost keeps its figure in Uso and in its trace, whoever answered', async () => {
  const flatRate = (p: string) => p === 'opencode-go';
  for (const [route, costSource] of [
    [{ assistant: 'direct', provider: 'openrouter', model: 'm' }, 'provider'],
    [{ assistant: 'opencode', provider: 'google', model: 'google/gemini' }, 'provider'],
    [{ assistant: 'claude-code', provider: 'claude', model: 'opus' }, 'claude'],
  ] as const) {
    const x = await charged(route, async () => ({ costUsd: 0.02, costSource }), { flatRate });
    assert.deepEqual([x.r?.costSource, x.r?.costUsd], [costSource, 0.02], route.provider);
    assert.deepEqual([x.line, x.span], [[costSource, 0.02], [costSource, 0.02]], route.provider);
    assert.deepEqual([x.totals.costUsd, x.totals.plan, x.totals.unpriced], [0.02, 0, 0], route.provider);
  }
});
