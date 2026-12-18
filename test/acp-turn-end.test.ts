import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import type { QuestionAnswer } from '../src/engine/engine.ts';
import { SESSION_STEERING } from '../src/engine/acp/extensions.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { until } from './until.ts';

/**
 * How an ACP turn ends, said in neutral words for the session: a turn the person's message took over
 * (a question closed by writing) is `superseded`; a model that refused is `refused`; a request the
 * agent answered with an error carries that error, never the answer's words as one. A message that
 * must wait for the turn waits for it, never joins it.
 */
const descriptor = { id: 'fake', command: 'fake', args: [], battutaToolPrefix: null, asksBeforeEdits: true, steering: SESSION_STEERING };
type Result = Extract<EngineEvent, { type: 'result' }>;

async function start(o: { question?: () => Promise<QuestionAnswer>; steering?: boolean } = {}) {
  const agent = fakeAgent({ steering: o.steering });
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0.0.0' });
  const events: EngineEvent[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, say: (key, vars) => `${key}:${JSON.stringify(vars ?? {})}` }, {
    onEvent: (e) => events.push(e),
    onPermission: async () => ({ behavior: 'allow' }),
    onQuestion: o.question ?? (async () => ({ deny: 'no' })),
  });
  const results = () => events.filter((e): e is Result => e.type === 'result');
  return { agent, events, h, results };
}

test('a question declined with nothing written behind it: the turn is stopped, not taken over; no denial notice', async () => {
  const s = await start();
  try {
    s.h.send('askquit');
    await until(() => s.results().length === 1);
    const r = s.results()[0]!;
    assert.equal(r.end, 'stopped');
    assert.equal(r.error, undefined);
    assert.ok(!s.events.some((e) => e.type === 'notice'), 'nothing said about a permission');
  } finally { await s.h.close(100); }
});

test('a question declined, then the agent goes on and its turn is cancelled later: not that question\'s cut', async () => {
  let answer!: (a: QuestionAnswer) => void;
  const s = await start({ question: () => new Promise<QuestionAnswer>((r) => { answer = r; }) });
  try {
    s.h.send('askgoeson');
    await until(() => !!answer, 'the question');
    s.h.send('later', undefined, 'after');
    answer({ deny: 'wrote' });
    await until(() => s.results().length >= 1);
    assert.equal(s.results()[0]!.end, undefined, 'a cancel of its own, not the question\'s');
  } finally { await s.h.close(100); }
});

test('a request the agent answers with an error: the result carries that error; the answer stays the answer', async () => {
  const s = await start();
  try {
    s.h.send('providerfails');
    await until(() => s.results().length === 1);
    const r = s.results()[0]!;
    assert.equal(r.ok, false);
    assert.match(r.error ?? '', /Free usage limit reached/);
    assert.equal(r.end, undefined);
    assert.equal(r.text, 'Voy a seguir la receta.', 'what it said is no error');
  } finally { await s.h.close(100); }
});

test('a model that refused: `refused`, not a failure to classify', async () => {
  const s = await start();
  try {
    s.h.send('refuse');
    await until(() => s.results().length === 1);
    assert.equal(s.results()[0]!.end, 'refused');
    assert.equal(s.results()[0]!.error, undefined);
  } finally { await s.h.close(100); }
});

test('a message that waits for the turn never joins it by steering: it goes as the next prompt', async () => {
  let answer!: (a: QuestionAnswer) => void;
  const s = await start({ steering: true, question: () => new Promise<QuestionAnswer>((r) => { answer = r; }) });
  try {
    s.h.send('askquit');
    await until(() => !!answer, 'the question');
    s.h.send('hello after', undefined, 'after');
    answer({ deny: 'wrote' });
    await until(() => s.results().length === 2, 'both turns');
    assert.deepEqual(s.agent.steered ?? [], [], 'never steered');
    const prompts = s.agent.log.filter((x) => x.method === 'session/prompt').map((x) => x.params);
    assert.deepEqual(prompts, ['askquit', 'hello after'], 'once, as its own prompt');
    assert.equal(s.results()[0]!.end, 'superseded');
    assert.equal(s.results()[1]!.ok, true);
  } finally { await s.h.close(100); }
});

test('a message for now still joins the running turn by steering, as before', async () => {
  let answer!: (a: QuestionAnswer) => void;
  const s = await start({ steering: true, question: () => new Promise<QuestionAnswer>((r) => { answer = r; }) });
  try {
    s.h.send('askquit');
    await until(() => !!answer, 'the question');
    s.h.send('extra');
    await until(() => (s.agent.steered ?? []).length === 1, 'steered');
    answer({ deny: 'x' });
    await until(() => s.results().length === 1);
  } finally { await s.h.close(100); }
});
