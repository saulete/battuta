import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AcpEngine } from '../src/engine/acp/acp-engine.ts';
import { reduceChat } from '../src/shared/chat.ts';
import { claudeToolCall } from '../src/engine/claude-tools.ts';
import type { EngineEvent, PermissionMode, ToolCallView } from '../src/shared/events.ts';
import type { LaunchOptions, PermissionRequest, QuestionRequest } from '../src/engine/engine.ts';
import type { AcpDescriptor } from '../src/engine/acp/descriptor.ts';
import { SESSION_STEERING } from '../src/engine/acp/extensions.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { fakeAgent, type FakeAgentOptions } from './fake-acp-agent.ts';

/**
 * The ACP engine against a fake agent: the turn translated into Battuta's events, the send
 * queue, permissions with Battuta's modes, no file or terminal access, and its lifecycle.
 */
const descriptor = { id: 'fake-acp', command: 'none', args: [], battutaToolPrefix: null, asksBeforeEdits: true, steering: SESSION_STEERING };
const until = async (ok: () => boolean, ms = 3000) => { const end = Date.now() + ms; while (!ok() && Date.now() < end) await new Promise((r) => setTimeout(r, 5)); return ok(); };

async function start(o: { descriptor?: AcpDescriptor; agent?: FakeAgentOptions; mode?: PermissionMode; answer?: 'allow' | 'deny'; acceptEdits?: LaunchOptions['acceptEdits']; readsInside?: LaunchOptions['readsInside']; checkedPaths?: LaunchOptions['checkedPaths']; beforeTool?: LaunchOptions['beforeTool']; startMs?: number } = {}) {
  const agent = fakeAgent(o.agent);
  const engine = new AcpEngine({ descriptor: o.descriptor ?? descriptor, connect: async () => agent.link, version: '0.0.0', ...(o.startMs ? { startMs: o.startMs } : {}) });
  const events: EngineEvent[] = [];
  const asked: PermissionRequest[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: o.mode ?? 'default', env: {}, ...(o.acceptEdits ? { acceptEdits: o.acceptEdits } : {}), ...(o.readsInside ? { readsInside: o.readsInside } : {}), ...(o.checkedPaths ? { checkedPaths: o.checkedPaths } : {}), ...(o.beforeTool ? { beforeTool: o.beforeTool } : {}) }, {
    onEvent: (e) => events.push(e),
    onPermission: async (r) => { asked.push(r); return o.answer === 'deny' ? { behavior: 'deny', message: 'no' } : { behavior: 'allow' }; },
    onQuestion: async () => ({ deny: 'no' }),
  });
  const turns = () => events.filter((e) => e.type === 'result').length;
  return { agent, engine, events, asked, h, turns };
}

test('it is not Claude Code: ACP\'s own rules, no files of Claude Code, Battuta\'s tools ask', () => {
  const e = new AcpEngine({ descriptor, connect: async () => { throw new Error('x'); }, version: '0' });
  assert.deepEqual(e.traits, { rulesSyntax: 'acp', transcripts: null, battutaToolPrefix: null, modelRefs: true, projectSettings: false, providerEnv: false });
});

test('a turn: init with the agent\'s id, the echo, thinking and text, the final message and the result', async () => {
  const s = await start();
  try {
    assert.deepEqual(s.events.slice(0, 2).map((e) => e.type), ['init', 'state']);
    assert.equal((s.events[0] as Extract<EngineEvent, { type: 'init' }>).sessionId, 'agent-session-1');
    s.h.send('hello', 'u-1');
    assert.ok(await until(() => s.turns() === 1));
    const types = s.events.slice(2).map((e) => e.type);
    assert.deepEqual(types, ['user', 'state', 'text-delta', 'text-delta', 'assistant', 'result', 'state']);
    const user = s.events.find((e) => e.type === 'user') as Extract<EngineEvent, { type: 'user' }>;
    assert.equal(user.messageId, 'u-1', 'the echo carries the id that marks it delivered');
    const final = s.events.find((e) => e.type === 'assistant') as Extract<EngineEvent, { type: 'assistant' }>;
    assert.deepEqual(final.blocks, [{ kind: 'thinking', text: 'pensando' }, { kind: 'text', text: 'Hola' }]);
    const result = s.events.find((e) => e.type === 'result') as Extract<EngineEvent, { type: 'result' }>;
    assert.equal(result.ok, true);
    assert.equal(result.text, 'Hola');
    // The chat draws it as it draws Claude Code's.
    const items = s.events.reduce((acc, e) => reduceChat(acc, e), [] as ReturnType<typeof reduceChat>);
    assert.ok(items.some((i) => i.kind === 'assistant' && i.text === 'Hola'));
  } finally { await s.h.close(100); }
});

test('a tool call draws as its Claude Code twin: the same view', async () => {
  const s = await start();
  try {
    s.h.send('write');
    assert.ok(await until(() => s.turns() === 1));
    const call = s.events.flatMap((e) => (e.type === 'assistant' ? e.blocks : [])).find((b) => b.kind === 'tool_use');
    assert.ok(call && call.kind === 'tool_use');
    const twin = claudeToolCall('Write', { file_path: '/w/notes.md', content: 'hi' });
    assert.deepEqual({ kind: call.toolCall!.kind, locations: call.toolCall!.locations, content: call.toolCall!.content }, { kind: twin.kind, locations: twin.locations, content: twin.content });
    assert.ok(s.events.some((e) => e.type === 'tool-result' && e.toolUseId === 'w1' && e.text === 'written' && !e.isError));
  } finally { await s.h.close(100); }
});

test('the client never offers file or terminal access: the agent\'s requests fail and nothing is touched', async () => {
  const s = await start();
  try {
    s.h.send('fs');
    assert.ok(await until(() => s.turns() === 1));
    assert.equal(s.agent.refused.length, 3);
    for (const r of s.agent.refused) assert.ok(!r.endsWith('answered'), r);
  } finally { await s.h.close(100); }
});

test('a message written while a turn runs waits and goes at its end, with its echo; it can be taken back before', async () => {
  const s = await start();
  try {
    s.h.send('slow');
    assert.ok(await until(() => s.events.some((e) => e.type === 'state' && e.state === 'running')));
    s.h.send('hello', 'u-2');
    s.h.send('hello', 'u-3');
    assert.equal(await s.h.cancel!('u-3'), true, 'still waiting: taken back');
    assert.equal(await s.h.cancel!('nope'), false);
    assert.ok(await until(() => s.turns() === 2, 5000));
    const prompts = s.agent.log.filter((l) => l.method === 'session/prompt').map((l) => l.params);
    assert.deepEqual(prompts, ['slow', 'hello'], 'one at a time, the withdrawn one never sent');
    assert.ok(s.events.some((e) => e.type === 'user' && e.messageId === 'u-2'));
  } finally { await s.h.close(100); }
});

test('with steering announced, a message joins the running turn at once', async () => {
  const s = await start({ agent: { steering: true } });
  try {
    s.h.send('slow');
    assert.ok(await until(() => s.events.some((e) => e.type === 'state' && e.state === 'running')));
    s.h.send('hello', 'u-2');
    assert.ok(s.events.some((e) => e.type === 'user' && e.messageId === 'u-2'), 'its echo at once');
    await s.h.interrupt();
  } finally { await s.h.close(100); }
});

test('a descriptor that names no steering never sends it, even when the agent announces it: the message waits', async () => {
  const { steering: _, ...plain } = descriptor;
  const s = await start({ descriptor: plain, agent: { steering: true } });
  try {
    s.h.send('slow');
    assert.ok(await until(() => s.events.some((e) => e.type === 'state' && e.state === 'running')));
    s.h.send('hello', 'u-2');
    assert.ok(await until(() => s.turns() === 2, 5000));
    assert.deepEqual(s.agent.steered, []);
    assert.deepEqual(s.agent.log.filter((l) => l.method === 'session/prompt').map((l) => l.params), ['slow', 'hello'], 'it went as the next prompt');
  } finally { await s.h.close(100); }
});

test('steering is used only when announced as supported: false or a malformed _meta leaves the message waiting', async () => {
  for (const meta of [undefined, null, 'steering', { steering: true }, { steering: { supported: 'true' } }, { steering: { supported: false } }]) {
    assert.equal(SESSION_STEERING.announced(meta), false, JSON.stringify(meta));
  }
  assert.equal(SESSION_STEERING.announced({ steering: { supported: true } }), true);
  const s = await start({ agent: { initMeta: { steering: { supported: false } } } });
  try {
    s.h.send('slow');
    assert.ok(await until(() => s.events.some((e) => e.type === 'state' && e.state === 'running')));
    s.h.send('hello', 'u-2');
    assert.ok(await until(() => s.turns() === 2, 5000));
    assert.deepEqual(s.agent.steered, []);
    assert.deepEqual(s.agent.log.filter((l) => l.method === 'session/prompt').map((l) => l.params), ['slow', 'hello']);
  } finally { await s.h.close(100); }
});

test('a steering that fails is said as an error: no turn of its own, and nothing queued after the turn', async () => {
  const s = await start({ agent: { steering: true, steeringFails: true } });
  try {
    s.h.send('slow');
    assert.ok(await until(() => s.events.some((e) => e.type === 'state' && e.state === 'running')));
    s.h.send('hello', 'u-2');
    assert.ok(await until(() => s.events.some((e) => e.type === 'error')));
    // The agent's answer as the SDK gives it back (a JSON-RPC error), said as it comes.
    assert.ok((s.events.find((e) => e.type === 'error') as Extract<EngineEvent, { type: 'error' }>).message);
    // The running turn ends and the session goes idle with nothing after it.
    const idleAfterResult = () => { const r = s.events.findIndex((e) => e.type === 'result'); return r >= 0 && s.events.slice(r).some((e) => e.type === 'state' && e.state === 'idle'); };
    assert.ok(await until(idleAfterResult, 5000));
    assert.equal(s.turns(), 1);
    assert.deepEqual(s.agent.log.filter((l) => l.method === 'session/prompt').map((l) => l.params), ['slow'], 'never sent again as a prompt');
  } finally { await s.h.close(100); }
});

test('permissions: «default» asks and is answered «once», never «always»', async () => {
  const s = await start();
  try {
    s.h.send('write');
    assert.ok(await until(() => s.turns() === 1));
    assert.equal(s.asked.length, 1);
    assert.equal(s.asked[0]!.toolCall.kind, 'edit');
    assert.deepEqual(s.agent.answers, ['once']);
  } finally { await s.h.close(100); }
});

test('permissions: a refusal is «reject once»', async () => {
  const s = await start({ answer: 'deny' });
  try {
    s.h.send('write');
    assert.ok(await until(() => s.turns() === 1));
    assert.deepEqual(s.agent.answers, ['no']);
    assert.ok(s.events.some((e) => e.type === 'tool-result' && e.isError));
  } finally { await s.h.close(100); }
});

test('a service session (a short question): no card is ever asked, a tool it still tries is refused, and it takes no MCP or tools', async () => {
  const agent = fakeAgent();
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0.0.0' });
  const events: EngineEvent[] = [];
  const asked: PermissionRequest[] = [];
  const cb = {
    onEvent: (e: EngineEvent) => { events.push(e); },
    onPermission: async (r: PermissionRequest) => { asked.push(r); return { behavior: 'allow' as const }; },
    onQuestion: async () => ({ deny: 'no' }),
  };
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, service: { tools: [], systemPrompt: 'You classify.', maxTurns: 1 } }, cb);
  try {
    h.send('write');
    assert.ok(await until(() => events.some((e) => e.type === 'result')));
    assert.equal(asked.length, 0, 'nothing reaches the person');
    assert.deepEqual(agent.answers, ['no'], 'the tool is refused once, never allowed');
    assert.ok(events.some((e) => e.type === 'tool-result' && e.isError));
  } finally { await h.close(100); }
  const no = new AcpEngine({ descriptor, connect: async () => { throw new Error('x'); }, version: '0' });
  await assert.rejects(no.launch({ sessionId: 's1', cwd: '/w', resume: true, permissionMode: 'default', env: {}, service: { tools: [] } }, cb), /service sessions take no resume, MCP, tools/);
  await assert.rejects(no.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, service: { tools: [] }, mcp: { url: 'http://127.0.0.1:1/mcp', keyFor: () => 'k' } }, cb), /service sessions take no resume, MCP, tools/);
});

test('«acceptEdits»: an edit or a command Battuta\'s check lets through passes alone; one it does not, asks', async () => {
  const checked: [string, unknown][] = [];
  const edits = await start({ mode: 'acceptEdits', acceptEdits: async (v, input) => { checked.push([v.kind, input]); return v.kind === 'edit'; } });
  try {
    edits.h.send('write shell');
    assert.ok(await until(() => edits.turns() === 1));
    assert.deepEqual(checked.map(([k]) => k), ['edit', 'execute']);
    assert.deepEqual(checked[1]![1], { command: 'ls' }, 'a command is checked by the agent\'s raw input');
    assert.deepEqual(edits.asked.map((a) => a.toolCall.kind), ['execute'], 'only the command asked');
  } finally { await edits.h.close(100); }
  const yes = await start({ mode: 'acceptEdits', acceptEdits: async () => true });
  try {
    yes.h.send('write shell');
    assert.ok(await until(() => yes.turns() === 1));
    assert.equal(yes.asked.length, 0, 'a command the check lets through: no card');
  } finally { await yes.h.close(100); }
  const fails = await start({ mode: 'acceptEdits', acceptEdits: async () => { throw new Error('x'); } });
  try {
    fails.h.send('shell');
    assert.ok(await until(() => fails.turns() === 1));
    assert.deepEqual(fails.asked.map((a) => a.toolCall.kind), ['execute'], 'a check that fails asks');
  } finally { await fails.h.close(100); }
  const no = await start({ mode: 'acceptEdits', acceptEdits: async () => false });
  try {
    no.h.send('write');
    assert.ok(await until(() => no.turns() === 1));
    assert.deepEqual(no.asked.map((a) => a.toolCall.kind), ['edit'], 'the check did not pass: it asks');
  } finally { await no.h.close(100); }
});

test('«bypassPermissions» lets all through; «plan» asks for every change and command', async () => {
  const by = await start({ mode: 'bypassPermissions' });
  try {
    by.h.send('write shell');
    assert.ok(await until(() => by.turns() === 1));
    assert.equal(by.asked.length, 0);
    assert.deepEqual(by.agent.answers, ['once', 'once']);
  } finally { await by.h.close(100); }
  const plan = await start({ mode: 'plan', acceptEdits: async () => true });
  try {
    plan.h.send('write shell');
    assert.ok(await until(() => plan.turns() === 1));
    assert.deepEqual(plan.asked.map((a) => a.toolCall.kind), ['edit', 'execute']);
  } finally { await plan.h.close(100); }
});

test('Historial\'s version is asked for before the answer, only of the checked files', async () => {
  const order: string[] = [];
  const s = await start({ mode: 'bypassPermissions', checkedPaths: async () => ['/real/w/notes.md'], beforeTool: async (_n, _i, view) => { order.push(`before ${view?.kind} ${view?.locations?.map((l) => l.path).join(',')}`); } });
  try {
    s.h.send('write');
    assert.ok(await until(() => s.turns() === 1));
    assert.deepEqual(order, ['before edit /real/w/notes.md']);
    assert.deepEqual(s.agent.answers, ['once']);
  } finally { await s.h.close(100); }
  const none = await start({ mode: 'bypassPermissions', checkedPaths: async () => null, beforeTool: async (_n, _i, view) => { order.push(`none ${view?.locations?.length}`); } });
  try {
    none.h.send('write');
    assert.ok(await until(() => none.turns() === 1));
    assert.ok(order.includes('none 0'), 'a change whose files do not pass: Historial is given no file (only asked whether it is on); it still goes on');
    assert.deepEqual(none.agent.answers, ['once']);
  } finally { await none.h.close(100); }
});

test('usage: the context and the turn\'s cost in dollars; a cost in another currency is no cost, never a zero', async () => {
  const s = await start();
  try {
    s.h.send('usage');
    assert.ok(await until(() => s.turns() === 1));
    s.h.send('usage');
    assert.ok(await until(() => s.turns() === 2));
    const results = s.events.filter((e): e is Extract<EngineEvent, { type: 'result' }> => e.type === 'result');
    assert.equal(results[1]!.turnCostUsd?.toFixed(2), '0.15');
    assert.equal(results[1]!.costSource, 'provider');
    assert.deepEqual(await s.h.contextUsage!(), { used: 8000, max: 200_000, percent: 4 });
  } finally { await s.h.close(100); }
  const eur = await start();
  try {
    eur.h.send('euros');
    assert.ok(await until(() => eur.turns() === 1));
    const r = eur.events.find((e): e is Extract<EngineEvent, { type: 'result' }> => e.type === 'result')!;
    assert.equal(r.turnCostUsd, null);
    assert.equal(r.costSource, 'none');
  } finally { await eur.h.close(100); }
});

test('a summary\'s measure: the context before it in the compact, then null until the agent reports the new one', async () => {
  const s = await start({ descriptor: { ...descriptor, compactionOf: OPENCODE_DESCRIPTOR.compactionOf } });
  try {
    s.h.send('/compact');
    assert.ok(await until(() => s.turns() === 1));
    assert.deepEqual(s.events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 10_724 }]);
    assert.equal(await s.h.contextUsage!(), null, 'the measure from before the summary is never the one of now');
    s.h.send('usage');
    assert.ok(await until(() => s.turns() === 2));
    assert.deepEqual(await s.h.contextUsage!(), { used: 8000, max: 200_000, percent: 4 }, 'known again with the agent\'s report');
  } finally { await s.h.close(100); }
});

test('model and plan mode go to the agent\'s own options; the catalog lists its models', async () => {
  const configOptions = [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'a/one', options: [{ value: 'a/one', name: 'One' }, { value: 'b/two', name: 'Two' }] },
    { id: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: 'build', options: [{ value: 'build', name: 'Build' }, { value: 'plan', name: 'Plan' }] },
  ] as never;
  const s = await start({ agent: { configOptions } });
  try {
    assert.equal((s.events[0] as Extract<EngineEvent, { type: 'init' }>).model, 'a/one');
    assert.deepEqual((await s.h.catalog!()).models.map((m) => m.value), ['a/one', 'b/two']);
    await s.h.setModel('b/two');
    await s.h.setPermissionMode('plan');
    await s.h.setPermissionMode('default');
    const sets = s.agent.log.filter((l) => l.method === 'session/set_config_option').map((l) => (l.params as { configId: string; value: string }));
    assert.deepEqual(sets.map((p) => `${p.configId}=${p.value}`), ['model=b/two', 'mode=plan', 'mode=build']);
  } finally { await s.h.close(100); }
});

// OpenCode names a model by its provider too: its descriptor finds a model given by its own name.
const byProvider: AcpDescriptor = { ...descriptor, modelValue: OPENCODE_DESCRIPTOR.modelValue! };

test('a model by its own name finds the agent\'s «provider/model» when only one has it; never a guess between two', async () => {
  const configOptions = [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'openai/gpt-6', options: [{ value: 'openai/gpt-6', name: 'GPT 6' }, { value: 'openai/gpt-6-mini', name: 'Mini' }, { value: 'a/same', name: 'A' }, { value: 'b/same', name: 'B' }] },
  ] as never;
  const s = await start({ descriptor: byProvider, agent: { configOptions } });
  try {
    await s.h.setModel('gpt-6-mini');
    await s.h.setModel('same');
    await s.h.setModel('nothing');
    const sets = s.agent.log.filter((l) => l.method === 'session/set_config_option').map((l) => (l.params as { value: string }).value);
    assert.deepEqual(sets, ['openai/gpt-6-mini']);
  } finally { await s.h.close(100); }
});

test('between two providers with the same model, the one the session started with', async () => {
  const configOptions = [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'openai/same', options: [{ value: 'opencode/same', name: 'Free' }, { value: 'openai/same', name: 'Paid' }] },
  ] as never;
  const agent = fakeAgent({ configOptions });
  const engine = new AcpEngine({ descriptor: byProvider, connect: async () => agent.link, version: '0' });
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, model: 'openai/same' }, { onEvent: () => {}, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }) });
  try {
    await h.setModel('same');
    const sets = agent.log.filter((l) => l.method === 'session/set_config_option').map((l) => (l.params as { value: string }).value);
    assert.deepEqual(sets, ['openai/same', 'openai/same'], 'set at the start, and again by its own name');
  } finally { await h.close(100); }
});

test('a descriptor with no way to find a model takes only the agent\'s exact value: never «provider/model» from a model\'s own name', async () => {
  const configOptions = [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'openai/gpt-6', options: [{ value: 'openai/gpt-6', name: 'GPT 6' }, { value: 'openai/gpt-6-mini', name: 'Mini' }] },
  ] as never;
  const s = await start({ agent: { configOptions } });
  try {
    await s.h.setModel('gpt-6-mini');
    await s.h.setModel('openai/gpt-6-mini');
    const sets = s.agent.log.filter((l) => l.method === 'session/set_config_option').map((l) => (l.params as { value: string }).value);
    assert.deepEqual(sets, ['openai/gpt-6-mini'], 'only the exact value');
  } finally { await s.h.close(100); }
});

test('a descriptor\'s answer the agent does not offer is never sent; it is given the values and the model it started with', async () => {
  const configOptions = [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'x/one', options: [{ value: 'x/one', name: 'One' }] },
  ] as never;
  const seen: unknown[] = [];
  const s = await start({ descriptor: { ...descriptor, modelValue: (model, o) => { seen.push({ model, ...o }); return 'x/invented'; } }, agent: { configOptions } });
  try {
    await s.h.setModel('one');
    const sets = s.agent.log.filter((l) => l.method === 'session/set_config_option');
    assert.deepEqual(sets, []);
    assert.deepEqual(seen, [{ model: 'one', values: ['x/one'], startedWith: null }]);
  } finally { await s.h.close(100); }
});

test('interrupt cancels the turn and a waiting card; the turn ends «cancelled»', async () => {
  const s = await start();
  try {
    s.h.send('slow');
    assert.ok(await until(() => s.events.some((e) => e.type === 'state' && e.state === 'running')));
    await s.h.interrupt();
    assert.ok(await until(() => s.turns() === 1));
    assert.ok(s.agent.log.some((l) => l.method === 'session/cancel'));
    const r = s.events.find((e): e is Extract<EngineEvent, { type: 'result' }> => e.type === 'result')!;
    assert.equal(r.ok, false);
    assert.equal(r.subtype, 'cancelled');
  } finally { await s.h.close(100); }
});

test('close: with session/close when the agent has it, and the process always ended', async () => {
  const withClose = await start({ agent: { close: true } });
  await withClose.h.close(100);
  assert.ok(withClose.agent.log.some((l) => l.method === 'session/close'));
  assert.equal(withClose.agent.killed, true);
  assert.ok(withClose.events.some((e) => e.type === 'closed' && e.reason === 'closed'));
  const without = await start();
  await without.h.close(100);
  assert.ok(!without.agent.log.some((l) => l.method === 'session/close'));
  assert.equal(without.agent.killed, true);
});

test('an agent that dies mid-turn: an error and the session closed', async () => {
  const s = await start();
  s.h.send('die');
  assert.ok(await until(() => s.events.some((e) => e.type === 'closed')));
  assert.ok(s.events.some((e) => e.type === 'error'));
  assert.equal((s.events.find((e) => e.type === 'closed') as Extract<EngineEvent, { type: 'closed' }>).reason, 'error');
  assert.equal(s.h.alive, false);
});

test('a mute agent: session/new times out, the agent is ended and the launch fails', async () => {
  const agent = fakeAgent({ mute: true });
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0', startMs: 100 });
  await assert.rejects(engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {} }, { onEvent: () => {}, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }) }), /did not answer session\/new/);
  assert.equal(agent.killed, true);
});

test('what only Claude Code does is refused at launch', async () => {
  const agent = fakeAgent();
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0' });
  await assert.rejects(engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, worktree: 'x' }, { onEvent: () => {}, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }) }), /worktree/);
});

test('a read Battuta finds inside the folder is answered alone in every mode, with no card; outside asks, but where permissions are skipped', async () => {
  const checked: { name: string; input: unknown }[] = [];
  const readsInside: LaunchOptions['readsInside'] = async (name, input) => { checked.push({ name, input }); return name === 'read' && String((input as { path?: string }).path).startsWith('/w/'); };
  for (const mode of ['default', 'acceptEdits', 'plan', 'bypassPermissions'] as const) {
    const s = await start({ mode, readsInside });
    try {
      s.h.send('readin');
      assert.ok(await until(() => s.turns() === 1), mode);
      assert.equal(s.asked.length, 0, `${mode}: no card for a read inside`);
      assert.deepEqual(s.agent.answers, ['once'], `${mode}: answered «once»`);
      s.h.send('readout');
      assert.ok(await until(() => s.turns() === 2), mode);
      assert.deepEqual(s.asked.map((a) => a.toolName), mode === 'bypassPermissions' ? [] : ['read'], `${mode}: a card for a read outside`);
    } finally { await s.h.close(100); }
  }
  assert.ok(checked.some((c) => c.name === 'read' && (c.input as { path: string }).path === '/w/in.txt'), 'asked with the tool\'s name and input');
});

test('a read answered alone leaves nothing behind: the same events as one that never asked', async () => {
  const shape = (events: EngineEvent[]) => JSON.stringify(events.filter((e) => e.type !== 'init').map((e) => ({ ...e, durationMs: 0 })));
  const s = await start({ readsInside: async () => true });
  // The same read where nothing is asked at all: permissions skipped.
  const by = await start({ mode: 'bypassPermissions' });
  try {
    s.h.send('readin');
    by.h.send('readin');
    assert.ok(await until(() => s.turns() === 1 && by.turns() === 1));
    assert.equal(s.asked.length, 0);
    assert.equal(shape(s.events), shape(by.events), 'nothing more in the chat than the tool itself');
  } finally { await s.h.close(100); await by.h.close(100); }
});

test('a check that fails is a card, never a yes', async () => {
  const s = await start({ readsInside: async () => { throw new Error('boom'); } });
  try {
    s.h.send('readin');
    assert.ok(await until(() => s.turns() === 1));
    assert.deepEqual(s.asked.map((a) => a.toolName), ['read']);
  } finally { await s.h.close(100); }
});

test('a model the agent no longer offers stops the start with a clear message, never another model in its place', async () => {
  const configOptions = [
    { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'opencode/big-pickle', options: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }, { value: 'opencode/beam-free', name: 'Beam Free' }] },
  ] as never;
  const agent = fakeAgent({ configOptions });
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0' });
  const say = (key: string, vars?: Record<string, string>) => `${key} ${JSON.stringify(vars ?? {})}`;
  await assert.rejects(
    engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, model: 'opencode/gone-free', say }, { onEvent: () => {}, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }) }),
    (e: unknown) => e instanceof Error && /engine\.acpModelGone/.test(e.message) && /opencode\/gone-free/.test(e.message) && (e as { localized?: boolean; modelGone?: boolean }).localized === true && (e as { modelGone?: boolean }).modelGone === true,
  );
  assert.equal(agent.killed, true, 'its process ended');
  assert.ok(!agent.log.some((l) => l.method === 'session/set_config_option'), 'no model set in its place');
  assert.ok(!agent.log.some((l) => l.method === 'session/prompt'), 'nothing sent');
});

test('an agent that names no models at all: the model is not checked (nothing to check it against)', async () => {
  const agent = fakeAgent({});
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0' });
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, model: 'opencode/anything' }, { onEvent: () => {}, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'x' }) });
  await h.close(100);
});

test('a question to the person (a form, as OpenCode asks) is the same card as Claude Code\'s; the answer goes back by field', async () => {
  const agent = fakeAgent();
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0.0.0' });
  const events: EngineEvent[] = [];
  const asked: QuestionRequest[] = [];
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, say: (k) => ({ 'engine.formYes': 'Sí', 'engine.formNo': 'No' } as Record<string, string>)[k] ?? k }, {
    onEvent: (e) => events.push(e),
    onPermission: async () => ({ behavior: 'allow' }),
    onQuestion: async (r) => { asked.push(r); return { answers: { '¿Qué color?': 'Azul' }, picked: { '¿Qué color?': ['Azul'] }, other: { '¿Cómo se llama?': 'Lola' } }; },
  });
  try {
    assert.equal(agent.formElicitation, true, 'Battuta says it can show a form');
    h.send('askform');
    const text = () => JSON.stringify(events);
    assert.ok(await until(() => text().includes('FORM:')));
    assert.equal(asked.length, 1);
    assert.deepEqual(asked[0]!.input, { questions: [{ question: '¿Qué color?', multiSelect: false, options: [{ label: 'Rojo' }, { label: 'Azul' }] }, { question: '¿Cómo se llama?', multiSelect: false, options: [] }] });
    assert.equal(asked[0]!.toolUseId, 'q1');
    assert.ok(text().includes(JSON.stringify(`FORM:${JSON.stringify({ action: 'accept', content: { color: 'blue', name: 'Lola' } })}`).slice(1, -1)), text());
  } finally { await h.close(100); }
});

test('a question refused is «decline»; one Battuta cannot show is said in the chat and never a card', async () => {
  const agent = fakeAgent();
  const engine = new AcpEngine({ descriptor, connect: async () => agent.link, version: '0.0.0' });
  const events: EngineEvent[] = [];
  let asked = 0;
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {}, say: (k) => k }, {
    onEvent: (e) => events.push(e),
    onPermission: async () => ({ behavior: 'allow' }),
    onQuestion: async () => { asked++; return { deny: 'no' }; },
  });
  try {
    h.send('askform');
    assert.ok(await until(() => JSON.stringify(events).includes('FORM:')));
    assert.ok(JSON.stringify(events).includes('\\"action\\":\\"decline\\"'), JSON.stringify(events));
    h.send('askodd');
    assert.ok(await until(() => events.some((e) => e.type === 'notice' && e.text === 'engine.formUnsupported')), 'said in the chat');
    assert.ok(await until(() => (JSON.stringify(events).match(/FORM:/g) ?? []).length >= 2));
    assert.equal(asked, 1, 'no card for what cannot be shown');
  } finally { await h.close(100); }
});

test('the gateway\'s credential reaches the agent in session/new, over the protocol: never in what starts its process', async () => {
  // A stand-in, not a real credential.
  const KEY = 'fake-gateway-credential-acp';
  const agent = fakeAgent();
  let started: LaunchOptions | null = null;
  const engine = new AcpEngine({ descriptor, connect: async (opts) => { started = opts; return agent.link; }, version: '0.0.0' });
  const h = await engine.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: { PATH: '/bin' }, mcp: { url: 'http://127.0.0.1:4567', keyFor: () => KEY } }, {
    onEvent: () => {}, onPermission: async () => ({ behavior: 'allow' }), onQuestion: async () => ({ deny: 'no' }),
  });
  try {
    const created = agent.log.find((l) => l.method === 'session/new');
    assert.ok(JSON.stringify(created?.params).includes(`Bearer ${KEY}`), 'in session/new, as a header of the battuta server');
    const { env, cwd, sessionId } = started!;
    assert.equal(JSON.stringify({ env, cwd, sessionId }).includes(KEY), false, 'not in the environment, folder or label its process starts with');
  } finally { await h.close(100); }
});
