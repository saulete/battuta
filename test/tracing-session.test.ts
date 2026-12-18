import { test } from 'node:test';
import assert from 'node:assert/strict';
import { SessionManager } from '../src/core/sessions.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { PermissionRules } from '../src/core/permissions.ts';
import { TurnRecorder, type Trace, type TraceSpan } from '../src/core/tracing/spans.ts';
import { makeT } from '../src/shared/i18n/t.ts';
import { SESSION_STEERING } from '../src/engine/acp/extensions.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * A session's trace says what the session says (spec 5, «Trazas»): the observer gets a turn's result
 * once the session priced it, so the trace carries the figure and the source Uso keeps, and a turn the
 * person stopped is no failure. A real session of an ACP assistant, with the fake agent.
 */

interface Kept { costUsd: number | null; costSource: string }

async function setup(o: { flat?: boolean } = {}) {
  const { dir, cleanup } = await tempDir();
  const rules = new PermissionRules(dir);
  await rules.load();
  const agent = fakeAgent({});
  const oc = new AcpEngine({ descriptor: { id: 'opencode', command: 'x', args: [], battutaToolPrefix: null, asksBeforeEdits: true, steering: SESSION_STEERING }, connect: async () => agent.link, version: '0' });
  const recorder = new TurnRecorder({ id: (() => { let n = 0; return (bytes: 8 | 16) => (++n).toString(16).padStart(bytes * 2, '0'); })(), version: '0' });
  const traces: Trace[] = [];
  const kept: Kept[] = [];
  const mgr = new SessionManager({
    engine: new FakeEngine(), engines: { opencode: oc }, home: dir, rules, notify: () => {}, env: {}, claudePath: undefined, appVersion: '0',
    publish: () => {}, newId: (() => { let n = 0; return () => `00000000-0000-4000-8000-0000000007${String(++n).padStart(2, '0')}`; })(), t: makeT('es'),
    assistantLaunch: async () => ({ env: {} }),
    flatRate: () => o.flat === true,
    onTurn: (t) => kept.push({ costUsd: t.costUsd, costSource: t.costSource }),
    onEngineEvent: (id, _cwd, e, record) => {
      const trace = recorder.observe({ sessionId: id, assistant: record.assistant, model: record.model, project: 'p', origin: record.origin }, e, Date.now(), { text: false });
      if (trace) traces.push(trace);
    },
  });
  await mgr.load();
  const done = async () => { await mgr.shutdown(500).catch(() => {}); await mgr.flush(); await rules.flush(); await cleanup(); };
  return { dir, mgr, traces, kept, done };
}

const root = (t: Trace): TraceSpan => t.spans.find((s) => !s.parentSpanId)!;

test('a flat-rate provider: the trace has no figure and says «plan», as Uso keeps it', async () => {
  const s = await setup({ flat: true });
  try {
    await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'usage', assistant: 'opencode', model: 'zai/glm-4.6' });
    const t = await until(() => s.traces[0], 'the trace of the turn');
    assert.deepEqual(s.kept, [{ costUsd: null, costSource: 'plan' }], 'Uso: no cost, a flat rate');
    const a = root(t).attributes;
    assert.equal(a['battuta.cost_source'], 'plan');
    assert.equal(a['battuta.cost_usd'], undefined, 'the agent priced it, but a flat rate charges nothing per turn');
    assert.equal(a['mlflow.llm.cost'], undefined);
  } finally { await s.done(); }
});

test('a 0 that is a model without a price: no figure, «none», as Uso keeps it; a priced turn, its figure', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'usage', assistant: 'opencode', model: 'deepseek/deepseek-chat' });
    const first = await until(() => s.traces[0], 'the first turn');
    assert.equal(root(first).attributes['battuta.cost_usd'], s.kept[0]!.costUsd, 'the figure Uso keeps');
    assert.equal(root(first).attributes['battuta.cost_source'], 'provider');
    // The agent's total does not move: a 0 with tokens, from a provider that may not price the model.
    await s.mgr.send(id, 'tokens', 'after');
    const second = await until(() => s.traces[1], 'the second turn');
    assert.deepEqual(s.kept[1], { costUsd: null, costSource: 'none' }, 'Uso: no price known');
    const a = root(second).attributes;
    assert.equal(a['battuta.cost_source'], 'none');
    assert.equal(a['battuta.cost_usd'], undefined, 'never a 0');
    assert.equal(a['mlflow.llm.cost'], undefined);
  } finally { await s.done(); }
});

test('«Parar» on an ACP assistant: the turn ends stopped, not as a failure', async () => {
  const s = await setup();
  try {
    const id = await s.mgr.create({ cwd: s.dir, permissionMode: 'default', text: 'slow', assistant: 'opencode', model: 'deepseek/deepseek-chat' });
    await until(() => s.mgr.view(id)!.summary.state === 'running', 'the turn runs');
    await s.mgr.interrupt(id);
    const t = await until(() => s.traces[0], 'the trace of the stopped turn');
    assert.equal(root(t).attributes['battuta.turn.end'], 'stopped');
    assert.equal(root(t).error, undefined, 'no failure');
    assert.equal(root(t).attributes['error.type'], undefined);
  } finally { await s.done(); }
});
