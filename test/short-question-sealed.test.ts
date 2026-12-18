import assert from 'node:assert/strict';
import test from 'node:test';
import { runSealed, ShortQuestionError, type SealedRunOptions } from '../src/core/short-question.ts';
import type { Engine, EngineCallbacks, LaunchOptions, SessionHandle } from '../src/engine/engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { until } from './until.ts';

type Mode = 'ok' | 'ok-no-source' | 'tool' | 'never' | 'failed' | 'limit' | 'launch-fail';

class FakeEngine implements Engine {
  opts: LaunchOptions[] = [];
  closed = 0;
  callbacks: EngineCallbacks | null = null;
  private readonly mode: Mode;
  constructor(mode: Mode = 'ok') { this.mode = mode; }
  async rename(): Promise<void> {}
  async launch(opts: LaunchOptions, cb: EngineCallbacks): Promise<SessionHandle> {
    this.opts.push(opts);
    this.callbacks = cb;
    if (this.mode === 'launch-fail') throw Object.assign(new Error('opencode-busy'), { code: 'busy' });
    let alive = true;
    return {
      send: () => {
        if (this.mode === 'never') return;
        if (this.mode === 'limit') cb.onEvent({ type: 'rate-limit', status: 'rejected', resetsAt: 1, limitType: 'seven_day', utilization: 1 } as EngineEvent);
        if (this.mode === 'tool') {
          cb.onEvent({ type: 'assistant', messageId: 'm', blocks: [{ kind: 'tool_use', id: 't', name: 'Bash', input: {} }], parentToolUseId: null });
          cb.onEvent({ type: 'result', ok: true, subtype: 'success', text: null, durationMs: 1, turnCostUsd: null, usage: null });
          return;
        }
        if (this.mode === 'failed') {
          cb.onEvent({ type: 'result', ok: false, subtype: 'error', text: null, durationMs: 1, turnCostUsd: null, usage: null });
          return;
        }
        cb.onEvent({ type: 'assistant', messageId: 'm', blocks: [{ kind: 'text', text: 'the answer' }], parentToolUseId: null });
        if (this.mode === 'limit') cb.onEvent({ type: 'result', ok: true, subtype: 'success', text: null, durationMs: 1, turnCostUsd: null, usage: null });
        else if (this.mode === 'ok-no-source') cb.onEvent({ type: 'result', ok: true, subtype: 'success', text: null, durationMs: 1, turnCostUsd: 0.25, usage: { inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0 } });
        else cb.onEvent({ type: 'result', ok: true, subtype: 'success', text: null, durationMs: 1, turnCostUsd: 0.25, usage: { inputTokens: 2, outputTokens: 3, cacheReadTokens: 0, cacheCreationTokens: 0 }, costSource: 'provider' });
      },
      interrupt: async () => {},
      setModel: async () => {},
      setPermissionMode: async () => {},
      setEffort: async () => {},
      stopTask: async () => {},
      close: async () => { if (alive) { alive = false; this.closed++; } },
      get alive() { return alive; },
    };
  }
}

const run = (engine: Engine, over: Partial<SealedRunOptions> = {}): Promise<unknown> => runSealed({
  engine, sessionId: 's', cwd: '/run/short/s/work', env: { PATH: '/bin' }, claudePath: '/bin/claude',
  systemPrompt: 'You classify.', prompt: 'the text', timeoutMs: 30, ...over,
});

test('a sealed session carries no tools, memory or connectors; it is one turn with its own system prompt', async () => {
  const engine = new FakeEngine();
  const r = await run(engine) as { text: string; costUsd: number; costSource: string };
  assert.equal(r.text, 'the answer');
  assert.equal(r.costUsd, 0.25);
  assert.equal(r.costSource, 'provider');
  const o = engine.opts[0]!;
  assert.deepEqual(o.service, { tools: [], systemPrompt: 'You classify.', maxTurns: 1 });
  assert.equal(o.cwd, '/run/short/s/work');
  assert.equal(o.resume, false);
  assert.equal(o.mcp, undefined);
  assert.equal(o.tools, undefined);
  assert.equal(o.plugins, undefined);
  assert.equal(o.startContext, undefined);
  assert.equal(o.claudePath, '/bin/claude');
  assert.equal(engine.closed, 1);
  assert.deepEqual(await engine.callbacks!.onPermission({ toolName: 'x', input: {} } as never, new AbortController().signal), { behavior: 'deny', message: 'No tools in a short question.' });
  assert.deepEqual(await engine.callbacks!.onQuestion({} as never, new AbortController().signal), { deny: 'No questions in a short question.' });
  const noSource = new FakeEngine('ok-no-source');
  const c = await run(noSource) as { costSource: string };
  assert.equal(c.costSource, 'claude', 'a Claude Code turn with a price is the account\'s');
});

test('a tool, a failure, a timeout and a launch error are said clearly; the session is closed', async () => {
  const tool = new FakeEngine('tool');
  await assert.rejects(run(tool), (e: unknown) => e instanceof ShortQuestionError && e.code === 'tool-used');
  assert.equal(tool.closed, 1);

  const failed = new FakeEngine('failed');
  await assert.rejects(run(failed), (e: unknown) => e instanceof ShortQuestionError && e.code === 'provider');

  const never = new FakeEngine('never');
  await assert.rejects(run(never, { timeoutMs: 20 }), (e: unknown) => e instanceof ShortQuestionError && e.code === 'timeout');
  await until(() => never.closed === 1, 'the timed-out session to close');

  const launch = new FakeEngine('launch-fail');
  await assert.rejects(run(launch), (e: unknown) => e instanceof ShortQuestionError && e.code === 'busy');
});

test('a limit notice is forwarded to the caller', async () => {
  const engine = new FakeEngine('limit');
  const seen: EngineEvent[] = [];
  await run(engine, { onLimit: (e) => { seen.push(e); } });
  assert.equal(seen[0]?.type, 'rate-limit');
});
