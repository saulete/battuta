import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ASSISTANT_COMMANDS } from '../src/engine/assistant-commands.ts';
import { KNOWN_ASSISTANTS, type AssistantId } from '../src/shared/assistants.ts';
import { SdkEngine } from '../src/engine/sdk-engine.ts';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import type { Engine, EngineCallbacks } from '../src/engine/engine.ts';
import type { EngineEvent } from '../src/shared/events.ts';
import { fakeQuery } from './fake-sdk.ts';
import { fakeAgent } from './fake-acp-agent.ts';
import { until } from './until.ts';

/**
 * The engine contract (spec 3, spec 6): a conversation summarised says so with one `compact` event,
 * whoever asked for it, so the chat shows the same notice «Conversación resumida para seguir» and
 * everything else (the queue, the count of tokens, Actividad) reads one shape for every assistant.
 *
 * Each assistant has its harness, and `Record<AssistantId, …>` makes a new assistant fail to compile
 * until it brings one: an engine that can summarise and does not say it is caught here, not in
 * production. Claude Code's summary is the SDK's `compact_boundary`; OpenCode 2.3's is the
 * `session_info_update` with `opencode/compaction` of test/fixtures/opencode-2.3-compact.jsonl.
 */

const launch = (events: EngineEvent[], over: Partial<Parameters<Engine['launch']>[0]> = {}) => ({
  sessionId: 'sid-1', cwd: '/w', resume: false, permissionMode: 'default' as const, env: {}, ...over,
});

function callbacks(events: EngineEvent[]): EngineCallbacks {
  return { onEvent: (e) => { events.push(e); }, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ answers: {} }) };
}

/** A summary asked for, and the events its whole turn gave, the engine closed. */
type Harness = () => Promise<EngineEvent[]>;

/** Claude Code, over the SDK: the CLI answers `/compact` with a `compact_boundary` (and an empty result). */
const claudeCode: Harness = async () => {
  const events: EngineEvent[] = [];
  const f = fakeQuery();
  const h = await new SdkEngine(f.sdk).launch(launch(events), callbacks(events));
  h.send('/compact');
  f.control.emit({ type: 'system', subtype: 'compact_boundary', compact_metadata: { trigger: 'manual', pre_tokens: 23_164, post_tokens: 9_254 } });
  f.control.emit({ type: 'result', subtype: 'success', result: '', duration_ms: 3993 });
  await until(() => events.some((e) => e.type === 'result'), 'the SDK turn to end');
  await h.close(1000);
  return events;
};

/** OpenCode over ACP: the agent answers `/compact` with its summary started and completed. */
const opencode: Harness = async () => {
  const events: EngineEvent[] = [];
  const agent = fakeAgent();
  const descriptor = { ...OPENCODE_DESCRIPTOR, command: 'none' };
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0' });
  const h = await engine.launch(launch(events), callbacks(events));
  h.send('/compact');
  await until(() => events.some((e) => e.type === 'result'), 'the ACP turn to end');
  await h.close(1000);
  return events;
};

/** One harness for each assistant, by id: nothing compiles for a new one without its own. */
const HARNESSES: Record<AssistantId, Harness> = { 'claude-code': claudeCode, opencode };

const compacts = (events: EngineEvent[]) => events.filter((e): e is Extract<EngineEvent, { type: 'compact' }> => e.type === 'compact');

test('the harnesses are one for each assistant Battuta knows', () => {
  assert.deepEqual(Object.keys(HARNESSES).sort(), [...KNOWN_ASSISTANTS].sort(), 'a new assistant needs its harness (and the compiler its entry)');
});

for (const id of KNOWN_ASSISTANTS.filter((x) => ASSISTANT_COMMANDS[x].summarise)) {
  test(`${id}: a summary asked for is one compact, with the context before it`, async () => {
    const events = await HARNESSES[id]();
    const said = compacts(events);
    assert.equal(said.length, 1, `one compact, got ${JSON.stringify(said)}`);
    assert.equal(typeof said[0]!.preTokens, 'number', 'the context it had is told when the engine knows it');
    assert.ok(events.some((e) => e.type === 'result'), 'the turn ended, as any other');
  });
}

test('the fake engine, too: its scripted `/compact` gives the same compact, so a test can go on from it', async () => {
  const events: EngineEvent[] = [];
  const fake = new FakeEngine();
  const h = await fake.launch(launch(events), callbacks(events));
  h.send('/compact');
  await until(() => events.some((e) => e.type === 'result'), 'the fake turn to end');
  await h.close(100);
  const said = compacts(events);
  assert.equal(said.length, 1);
  assert.equal(said[0]!.preTokens, 42_000, 'what the fake context had before it');
});
