import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ShortQuestions, type ShortQuestionDeps, type ShortRoute } from '../src/core/short-question.ts';
import { questionSpan, questionTrace, type QuestionEnd, type QuestionStart, type SpanParent } from '../src/core/tracing/questions.ts';

/**
 * A short question is a `chat <model>` trace of its own (spec 5, «Trazas»): its caller, its tokens,
 * its real cost and its error. Never its text: the input is a file or a mail, and the text option
 * is only for the person's messages and the assistant's answers in a session. Inside a flow it hangs
 * from the step's span instead, which is the parent the caller gives.
 */

const ROUTE: ShortRoute = { assistant: 'direct', provider: 'p', model: 'm' };

const start = (o: Partial<QuestionStart> = {}): QuestionStart => ({ caller: 'mail', assistant: 'direct', provider: 'p', model: 'm', start: 1_000, ...o });

const end = (o: Partial<QuestionEnd> = {}): QuestionEnd => ({
  end: 1_250, usage: { inputTokens: 30, outputTokens: 4, cacheReadTokens: 2, cacheCreationTokens: 1 }, costUsd: 0.0007, costSource: 'provider', ...o,
});

test('a question outside a flow is its own chat trace: caller, tokens, real cost, the model that answered', () => {
  const t = questionTrace({ version: '9.9.9', traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), start: start(), end: end({ model: 'm-2026' }) });
  assert.equal(t.resource['battuta.trace.kind'], 'short-question');
  assert.equal(t.resource['battuta.caller'], 'mail');
  assert.equal(t.resource['service.version'], '9.9.9');
  const s = t.spans[0]!;
  assert.equal(s.name, 'chat m-2026');
  assert.equal(s.parentSpanId, undefined, 'the root of its trace');
  assert.equal(s.kind, 'client');
  assert.equal(s.attributes['gen_ai.operation.name'], 'chat');
  assert.equal(s.attributes['battuta.caller'], 'mail');
  assert.equal(s.attributes['gen_ai.request.model'], 'm');
  assert.equal(s.attributes['gen_ai.response.model'], 'm-2026');
  assert.equal(s.attributes['gen_ai.usage.input_tokens'], 33, 'input counts the cached tokens too');
  assert.equal(s.attributes['gen_ai.usage.output_tokens'], 4);
  assert.equal(s.attributes['battuta.cost_usd'], 0.0007);
});

test('a short question never carries its text, neither the input nor the answer', () => {
  const t = questionTrace({ version: '9.9.9', traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), start: start(), end: end() });
  const s = t.spans[0]!;
  assert.equal(s.attributes['gen_ai.input.messages'], undefined);
  assert.equal(s.attributes['gen_ai.output.messages'], undefined);
  assert.equal(s.attributes['input.value'], undefined);
  assert.equal(s.attributes['output.value'], undefined);
});

test('a failed question is an error with its code, never the provider\'s words', () => {
  const s = questionSpan(start(), end({ error: 'timeout' }), { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) });
  assert.equal(s.error, true);
  assert.equal(s.attributes['error.type'], 'timeout');
});

test('the short question hands the tracer its caller, its spend and its parent; a failure closes it with the code', async () => {
  const calls: { start: QuestionStart; end?: QuestionEnd }[] = [];
  const parent: SpanParent = { traceId: 'c'.repeat(32), spanId: 'd'.repeat(16), add: () => {} };
  const deps = (over: Partial<ShortQuestionDeps> = {}): ShortQuestionDeps => ({
    resolve: () => ROUTE,
    direct: async () => ({ text: 'yes', usage: { inputTokens: 3, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 }, costUsd: 0.001, costSource: 'provider' }),
    sealed: async () => { throw new Error('not sealed'); },
    usage: { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async () => {} },
    now: () => 1_250,
    trace: (o) => {
      const one: { start: QuestionStart; end?: QuestionEnd } = { start: o };
      calls.push(one);
      return { end: (e) => { one.end = e; } };
    },
    ...over,
  });
  const ask = (d: ShortQuestionDeps, opts: Partial<Parameters<ShortQuestions['ask']>[1]> = {}) => new ShortQuestions(d).ask('Pedido 12', {
    instructions: 'Sort it.', shape: { kind: 'text', maxChars: 100 }, budget: { caller: 'mail', maxTokens: 100_000 }, model: 'p/m', ...opts,
  });
  const r = await ask(deps(), { traceParent: parent });
  assert.equal(r.answers[0]!.value, 'yes');
  assert.equal(calls.length, 1);
  assert.equal(calls[0]!.start.caller, 'mail');
  assert.equal(calls[0]!.start.parent, parent, 'inside the flow step');
  assert.equal(calls[0]!.end!.usage?.inputTokens, 3);
  assert.equal(calls[0]!.end!.costUsd, 0.001);
  assert.equal(calls[0]!.end!.error, undefined);

  const failed = await ask(deps({ direct: async () => { throw Object.assign(new Error('took too long'), { code: 'timeout' }); } }))
    .then(() => null, (e: unknown) => e as { code?: string });
  assert.equal(failed?.code, 'timeout');
  assert.equal(calls[1]!.end!.error, 'timeout');
  assert.equal(calls[1]!.end!.costUsd, null);
});

test('an answer the schema rejects closes its chat span as bad-answer', async () => {
  const calls: { start: QuestionStart; end?: QuestionEnd }[] = [];
  const q = new ShortQuestions({
    resolve: () => ROUTE,
    direct: async () => ({ text: 'not json', usage: { inputTokens: 3, outputTokens: 2, cacheReadTokens: 0, cacheCreationTokens: 0 }, costUsd: 0.001, costSource: 'provider' }),
    sealed: async () => { throw new Error('not sealed'); },
    usage: { spentSince: () => ({ costUsd: 0, tokens: 0, unpriced: false }), turn: async () => {} },
    trace: (o) => {
      const one: { start: QuestionStart; end?: QuestionEnd } = { start: o };
      calls.push(one);
      return { end: (e) => { one.end = e; } };
    },
  });
  await q.ask('Pedido 12', {
    instructions: 'Read it.', shape: { kind: 'json', schema: { type: 'object', properties: { valor: { type: 'number' } }, required: ['valor'] } },
    budget: { caller: 'flows', maxTokens: 100_000 }, model: 'p/m',
  }).then(() => null, (e: unknown) => e as { code?: string });
  assert.equal(calls.length, 2, 'a rejected answer is asked once more');
  assert.deepEqual(calls.map((c) => c.end?.error), ['bad-answer', 'bad-answer']);
});
