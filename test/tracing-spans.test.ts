import { test } from 'node:test';
import assert from 'node:assert/strict';
import { PENDING_GATEWAY_MAX, TurnRecorder, routineSpan, type Trace, type TraceSpan, type TurnContext } from '../src/core/tracing/spans.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * Battuta's own events of a turn become one trace in OpenTelemetry's GenAI names (spec 5, «Trazas»):
 * `invoke_agent <assistant>` with its `chat` and `execute_tool` inside, the same for every assistant.
 * The events here are synthetic, shaped as each assistant's translator gives them.
 */

const ctx = (o: Partial<TurnContext> = {}): TurnContext => ({ sessionId: 's1', assistant: 'claude-code', model: 'claude/claude-sonnet-4-5', project: 'mi-proyecto', origin: 'battuta', ...o });

function recorder() {
  let n = 0;
  return new TurnRecorder({ id: (bytes) => (++n).toString(16).padStart(bytes * 2, '0'), version: '9.9.9' });
}

/** Feeds the events one millisecond apart and gives the trace the last one closed. */
function run(events: EngineEvent[], o: { text?: boolean; ctx?: TurnContext; rec?: TurnRecorder; at?: number } = {}): Trace | null {
  const rec = o.rec ?? recorder();
  let out: Trace | null = null;
  let at = o.at ?? 1_000;
  for (const e of events) out = rec.observe(o.ctx ?? ctx(), e, at++, { text: o.text ?? false }) ?? out;
  return out;
}

const root = (t: Trace): TraceSpan => t.spans.find((s) => !s.parentSpanId)!;
const named = (t: Trace, prefix: string): TraceSpan[] => t.spans.filter((s) => s.name.startsWith(prefix));

const ok = (o: Partial<Extract<EngineEvent, { type: 'result' }>> = {}): EngineEvent => ({
  type: 'result', ok: true, subtype: 'success', text: 'Hecho: dos ficheros.', durationMs: 10, turnCostUsd: 0.0123,
  usage: { inputTokens: 100, outputTokens: 40, cacheReadTokens: 1000, cacheCreationTokens: 50 }, costSource: 'claude', ...o,
});

/** A Claude Code turn: its echo of the message, each block its own `assistant` event, usage per message. */
const claudeTurn: EngineEvent[] = [
  { type: 'user', messageId: 'u1', text: 'Lista los ficheros', origin: 'human', replay: true },
  { type: 'state', state: 'running' },
  { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'text', text: 'Miro la carpeta.' }], parentToolUseId: null, model: 'claude-sonnet-4-5-20250929' },
  { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls /Users/ana/secreto' }, toolCall: { kind: 'execute', title: 'ls' } }], parentToolUseId: null, model: 'claude-sonnet-4-5-20250929' },
  { type: 'message-usage', messageId: 'm1', tokens: 1200 },
  { type: 'tool-result', toolUseId: 't1', text: 'a.txt\nb.txt', isError: false },
  { type: 'assistant', messageId: 'm2', blocks: [{ kind: 'tool_use', id: 't2', name: 'Read', input: { file_path: '/Users/ana/x' }, toolCall: { kind: 'read', title: 'x' } }], parentToolUseId: null },
  { type: 'tool-result', toolUseId: 't2', text: 'no such file', isError: true },
  { type: 'assistant', messageId: 'm3', blocks: [{ kind: 'text', text: 'Hecho: dos ficheros.' }], parentToolUseId: null },
  ok(),
  { type: 'state', state: 'idle' },
];

/** An OpenCode (ACP) turn: the message, then the text run flushed when a tool card comes. */
const opencodeTurn: EngineEvent[] = [
  { type: 'user', messageId: null, text: '¿Qué hora es?', origin: 'human', replay: false },
  { type: 'state', state: 'running' },
  { type: 'text-delta', messageId: 'p0', text: 'Lo miro' },
  { type: 'assistant', messageId: 'p0', blocks: [{ kind: 'text', text: 'Lo miro' }], parentToolUseId: null },
  { type: 'assistant', messageId: 'tool-c1', blocks: [{ kind: 'tool_use', id: 'c1', name: 'bash', input: {}, toolCall: { kind: 'execute', title: 'date' } }], parentToolUseId: null },
  { type: 'tool-update', toolUseId: 'c1', input: { command: 'date' } },
  { type: 'tool-result', toolUseId: 'c1', text: 'vie 12 dic', isError: false },
  { type: 'model', model: 'deepseek-chat' },
  { type: 'assistant', messageId: 'p1', blocks: [{ kind: 'text', text: 'Son las diez.' }], parentToolUseId: null },
  { type: 'result', ok: true, subtype: 'end_turn', text: 'Son las diez.', durationMs: 5, turnCostUsd: 0.0004, usage: { inputTokens: 300, outputTokens: 20, cacheReadTokens: 0, cacheCreationTokens: 0 }, costSource: 'provider' },
];

test('a Claude Code turn: invoke_agent with its chats and tools, tokens, the real cost and the session', () => {
  const t = run(claudeTurn)!;
  assert.ok(t, 'the result closes the turn');
  const r = root(t);
  assert.equal(r.name, 'invoke_agent claude-code');
  assert.equal(r.attributes['gen_ai.operation.name'], 'invoke_agent');
  assert.equal(r.attributes['gen_ai.conversation.id'], 's1');
  assert.equal(r.attributes['gen_ai.provider.name'], 'anthropic', 'Claude is Anthropic\'s, in the names of the conventions');
  assert.equal(r.attributes['gen_ai.request.model'], 'claude-sonnet-4-5');
  assert.equal(r.attributes['gen_ai.usage.input_tokens'], 1150, 'the input counts the cached tokens too, as the conventions ask');
  assert.equal(r.attributes['gen_ai.usage.output_tokens'], 40);
  assert.equal(r.attributes['gen_ai.usage.cache_read.input_tokens'], 1000);
  assert.equal(r.attributes['gen_ai.usage.cache_creation.input_tokens'], 50);
  assert.equal(r.attributes['battuta.cost_usd'], 0.0123);
  assert.equal(r.attributes['battuta.cost_source'], 'claude');
  assert.deepEqual(JSON.parse(r.attributes['mlflow.llm.cost'] as string), { total_cost: 0.0123 }, 'MLflow\'s cost column shows the real one');
  assert.equal(r.error, undefined);
  assert.ok(t.spans.every((s) => s.traceId === r.traceId), 'one trace');

  const chats = named(t, 'chat ');
  assert.equal(chats.length, 3, 'one per answer of the model, between tool results');
  assert.ok(chats.every((c) => c.parentSpanId === r.spanId && c.attributes['gen_ai.operation.name'] === 'chat'));
  assert.equal(chats[0]!.attributes['gen_ai.response.model'], 'claude-sonnet-4-5-20250929');
  assert.equal(chats[0]!.name, 'chat claude-sonnet-4-5-20250929');
  assert.equal(chats[0]!.attributes['battuta.usage.total_tokens'], 1200);

  const tools = named(t, 'execute_tool ');
  assert.deepEqual(tools.map((s) => s.name), ['execute_tool Bash', 'execute_tool Read']);
  assert.equal(tools[0]!.attributes['gen_ai.tool.name'], 'Bash');
  assert.equal(tools[0]!.attributes['gen_ai.tool.call.id'], 't1');
  assert.equal(tools[0]!.attributes['battuta.tool.kind'], 'execute');
  assert.equal(tools[0]!.error, undefined);
  assert.equal(tools[1]!.error, true, 'a failed tool is an error');
  assert.equal(tools[1]!.attributes['error.type'], 'tool_error');
  assert.ok(tools[0]!.start <= tools[0]!.end && chats[1]!.start >= tools[0]!.end, 'the next answer starts once the result came');
  assert.equal(r.error, undefined, 'a failed tool does not make the turn a failure');
  assert.equal(t.resource['battuta.tool_failed'], true, 'whether a tool failed, in the whole trace');
  assert.equal(r.attributes['battuta.tools.failed'], 1);
});

test('the whole trace carries what is filtered: assistant, project by its name, origin, routine and mother session', () => {
  const t = run(claudeTurn, { ctx: ctx({ origin: 'routine', routineId: 'r-7', parentId: 'mother' }) })!;
  assert.equal(t.resource['service.name'], 'battuta');
  assert.equal(t.resource['service.version'], '9.9.9');
  assert.equal(t.resource['battuta.assistant'], 'claude-code');
  assert.equal(t.resource['battuta.project'], 'mi-proyecto');
  assert.equal(t.resource['battuta.session.origin'], 'routine');
  assert.equal(t.resource['battuta.routine.id'], 'r-7');
  assert.equal(t.resource['battuta.parent_session.id'], 'mother');
  assert.equal(t.resource['battuta.turn.origin'], 'human');
  const none = run(claudeTurn)!;
  assert.equal(none.resource['battuta.routine.id'], undefined, 'nothing said when there is none');
  assert.equal(none.resource['battuta.parent_session.id'], undefined);
});

test('no path and no text leave without the text option: not the tools\' input or output either', () => {
  const t = run(claudeTurn)!;
  const all = JSON.stringify(t);
  for (const word of ['/Users/ana', 'Lista los ficheros', 'Miro la carpeta', 'Hecho: dos', 'a.txt', 'no such file']) assert.ok(!all.includes(word), word);
  assert.ok(!Object.keys(root(t).attributes).some((k) => k.startsWith('input.') || k.startsWith('output.') || k.includes('messages')));
});

test('with the text off, no span and no resource carries a string of the person or of the disk', () => {
  // Every place an event brings words or paths: the message, the answers and the thinking, a tool's
  // input, result and title (an agent may name a call by what it reads), the engine's own failure
  // words, the start's folder, a code that is no code.
  const secret = ['ana-escribe', 'respuesta-ana', 'piensa-ana', '/Users/ana', 'resultado-ana', 'motor-dice', 'detalle-ana', 'fallo-ana'];
  const events: EngineEvent[] = [
    { type: 'init', sessionId: 's1', model: 'claude-sonnet-4-5', cwd: '/Users/ana/proyecto', permissionMode: 'default' },
    { type: 'user', messageId: 'u', text: 'ana-escribe', origin: 'human', replay: false },
    { type: 'state', state: 'running' },
    { type: 'text-delta', messageId: 'm1', text: 'respuesta-ana' },
    { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'thinking', text: 'piensa-ana' }, { kind: 'text', text: 'respuesta-ana' }], parentToolUseId: null },
    { type: 'assistant', messageId: 'tool-c1', blocks: [{ kind: 'tool_use', id: 'c1', name: 'Read /Users/ana/x.txt', input: { path: '/Users/ana/x.txt' }, toolCall: { kind: 'read', title: 'Read /Users/ana/x.txt' } }], parentToolUseId: null },
    { type: 'tool-update', toolUseId: 'c1', input: { path: '/Users/ana/y.txt' }, toolCall: { kind: 'read', title: '/Users/ana/y.txt' } },
    { type: 'tool-result', toolUseId: 'c1', text: 'resultado-ana /Users/ana', isError: true },
    { type: 'assistant', messageId: 'tool-c2', blocks: [{ kind: 'tool_use', id: 'c2', name: 'no kind at /Users/ana', input: {} }], parentToolUseId: null },
    { type: 'tool-result', toolUseId: 'c2', text: '', isError: false },
    { type: 'notice', text: 'motor-dice' },
    { type: 'error', message: 'motor-dice /Users/ana', detail: 'detalle-ana', reason: 'fallo-ana at /Users/ana' },
    ok({ ok: false, subtype: 'fallo-ana at /Users/ana', text: 'respuesta-ana', error: 'motor-dice', failureReason: 'fallo-ana', detail: 'detalle-ana' }),
  ];
  const t = run(events, { ctx: ctx({ project: 'mi-proyecto' }) })!;
  const strings: string[] = [];
  for (const v of Object.values(t.resource)) strings.push(String(v));
  for (const s of t.spans) { strings.push(s.name); for (const v of Object.values(s.attributes)) strings.push(String(v)); }
  for (const word of secret) assert.ok(!strings.some((s) => s.includes(word)), `${word} left: ${strings.find((s) => s.includes(word))}`);
  assert.equal(root(t).attributes['error.type'], 'error', 'a code that is no code goes as «error»');
  assert.deepEqual(named(t, 'execute_tool ').map((s) => s.name), ['execute_tool read', 'execute_tool tool'], 'a name with words or a path: its kind, or «tool»');
});

test('an OpenCode card named by its title (a command with a path): with the text off, the trace has its kind', () => {
  const t = run([
    { type: 'state', state: 'running' },
    { type: 'assistant', messageId: 'tool-c1', blocks: [{ kind: 'tool_use', id: 'c1', name: 'ls /Users/ana/proyecto', input: {}, toolCall: { kind: 'execute', title: 'ls /Users/ana/proyecto' } }], parentToolUseId: null },
    { type: 'tool-update', toolUseId: 'c1', name: 'cat /Users/ana/proyecto/.env', input: {}, toolCall: { kind: 'execute', title: 'cat /Users/ana/proyecto/.env' } },
    { type: 'tool-result', toolUseId: 'c1', text: '', isError: false },
    ok({ costSource: 'provider' }),
  ], { ctx: ctx({ assistant: 'opencode', model: 'deepseek/deepseek-chat' }) })!;
  const tool = named(t, 'execute_tool ')[0]!;
  assert.equal(tool.name, 'execute_tool execute');
  assert.equal(tool.attributes['gen_ai.tool.name'], 'execute');
  assert.ok(!JSON.stringify(t).includes('/Users/ana'), 'no path anywhere');
});

test('with the text option: the person\'s message and the answers, cut, never what tools take or give', () => {
  const t = run(claudeTurn, { text: true })!;
  const r = root(t);
  assert.deepEqual(JSON.parse(r.attributes['input.value'] as string), { messages: [{ role: 'user', content: 'Lista los ficheros' }] }, 'the list of the destination reads the message clean');
  assert.equal(r.attributes['input.mime_type'], 'application/json');
  assert.deepEqual(JSON.parse(r.attributes['output.value'] as string), { messages: [{ role: 'assistant', content: 'Hecho: dos ficheros.' }] });
  const chats = named(t, 'chat ');
  assert.deepEqual(JSON.parse(chats[0]!.attributes['gen_ai.input.messages'] as string), [{ role: 'user', parts: [{ type: 'text', content: 'Lista los ficheros' }] }]);
  assert.deepEqual(JSON.parse(chats[0]!.attributes['gen_ai.output.messages'] as string), [{ role: 'assistant', parts: [{ type: 'text', content: 'Miro la carpeta.' }], finish_reason: 'tool_call' }]);
  assert.equal(chats[1]!.attributes['gen_ai.input.messages'], undefined, 'what a tool gave back is not sent');
  assert.equal(chats[1]!.attributes['gen_ai.output.messages'], undefined, 'an answer with no text has none');
  assert.deepEqual(JSON.parse(chats[2]!.attributes['gen_ai.output.messages'] as string)[0].finish_reason, 'stop');
  const all = JSON.stringify(t);
  for (const word of ['/Users/ana', 'a.txt', 'no such file']) assert.ok(!all.includes(word), word);

  const long = 'x'.repeat(20_000);
  const cut = run([{ type: 'user', messageId: 'u', text: long, origin: 'human', replay: false }, { type: 'state', state: 'running' }, ok({ text: long })], { text: true })!;
  const sent = JSON.parse(root(cut).attributes['input.value'] as string).messages[0].content as string;
  assert.ok(sent.length <= 4_001 && sent.endsWith('…'), 'cut');
});

test('an OpenCode turn has the same shape: its provider and model from the session, its tool renamed by its card', () => {
  const t = run(opencodeTurn, { ctx: ctx({ assistant: 'opencode', model: 'deepseek/deepseek-chat' }), text: true })!;
  const r = root(t);
  assert.equal(r.name, 'invoke_agent opencode');
  assert.equal(r.attributes['gen_ai.provider.name'], 'deepseek');
  assert.equal(r.attributes['gen_ai.request.model'], 'deepseek-chat');
  assert.equal(r.attributes['battuta.cost_usd'], 0.0004);
  assert.equal(r.attributes['gen_ai.usage.input_tokens'], 300);
  const chats = named(t, 'chat ');
  assert.equal(chats.length, 2);
  assert.equal(chats[1]!.attributes['gen_ai.response.model'], 'deepseek-chat', 'the model the agent said it uses now');
  assert.deepEqual(named(t, 'execute_tool ').map((s) => s.attributes['gen_ai.tool.name']), ['bash']);
  assert.deepEqual(JSON.parse(r.attributes['input.value'] as string).messages[0].content, '¿Qué hora es?');
  assert.equal(t.resource['battuta.tool_failed'], false);
});

test('with no model in its record, the one its agent named, read as a model reference: a bare name is Claude\'s', () => {
  const claude = run([{ type: 'init', sessionId: 's1', model: 'claude-opus-5-5', cwd: '/x', permissionMode: 'default' }, { type: 'state', state: 'running' }, ok()], { ctx: ctx({ model: undefined }) })!;
  assert.equal(root(claude).attributes['gen_ai.provider.name'], 'anthropic');
  assert.equal(root(claude).attributes['gen_ai.request.model'], 'claude-opus-5-5');
  const oc = run([{ type: 'init', sessionId: 's1', model: 'opencode/big-pickle', cwd: '/x', permissionMode: 'default' }, { type: 'state', state: 'running' }, { type: 'model', model: 'opencode/big-pickle' }, { type: 'assistant', messageId: 'a', blocks: [{ kind: 'text', text: 'hola' }], parentToolUseId: null }, ok()], { ctx: ctx({ assistant: 'opencode', model: undefined }) })!;
  assert.equal(root(oc).attributes['gen_ai.provider.name'], 'opencode');
  assert.equal(root(oc).attributes['gen_ai.request.model'], 'big-pickle');
  assert.equal(named(oc, 'chat ')[0]!.attributes['gen_ai.response.model'], 'big-pickle', 'the model by its name, as the request says it');
  assert.equal(named(oc, 'chat ')[0]!.name, 'chat big-pickle');
  // Claude Code tells its model once the turn is under way: the turn takes it then.
  const late = run([{ type: 'state', state: 'running' }, { type: 'init', sessionId: 's1', model: 'claude-opus-5-5', cwd: '/x', permissionMode: 'default' }, ok()], { ctx: ctx({ model: undefined }) })!;
  assert.equal(root(late).attributes['gen_ai.provider.name'], 'anthropic');
  assert.equal(root(late).attributes['gen_ai.request.model'], 'claude-opus-5-5');
});

test('a failed turn carries error.type and is an error; a turn cut by a stop or a newer message is not', () => {
  const failed = run([{ type: 'state', state: 'running' }, ok({ ok: false, subtype: 'error_max_turns', error: 'detail at /Users/ana/x', turnCostUsd: null, costSource: 'none', apiStatus: 529 })])!;
  assert.equal(root(failed).error, true);
  assert.equal(root(failed).attributes['error.type'], 'error_max_turns');
  assert.equal(root(failed).attributes['battuta.api_status'], 529);
  assert.equal(root(failed).attributes['battuta.cost_usd'], undefined, 'no cost known: none said, never a zero');
  assert.equal(root(failed).attributes['mlflow.llm.cost'], undefined);
  assert.ok(!JSON.stringify(failed).includes('/Users/ana'), 'never the engine\'s words, which may hold a path');
  const stopped = run([{ type: 'state', state: 'running' }, ok({ ok: false, subtype: 'error_during_execution', end: 'stopped' })])!;
  assert.equal(root(stopped).error, undefined);
  assert.equal(root(stopped).attributes['battuta.turn.end'], 'stopped');
  const unnamed = run([{ type: 'state', state: 'running' }, ok({ ok: false, subtype: '' })])!;
  assert.equal(root(unnamed).attributes['error.type'], 'error');
});

test('a cost that is not known in dollars never goes as dollars or as a zero: its source, and its currency, said', () => {
  const costOf = (o: Partial<Extract<EngineEvent, { type: 'result' }>>) => root(run([{ type: 'state', state: 'running' }, ok(o)])!).attributes;
  const euros = costOf({ turnCostUsd: null, costSource: 'none', costCurrency: 'EUR' });
  assert.equal(euros['battuta.cost_usd'], undefined);
  assert.equal(euros['mlflow.llm.cost'], undefined);
  assert.equal(euros['battuta.cost_currency'], 'EUR');
  // A flat rate (Battuta's «plan»), or a 0 that is a model without a price: no figure at all.
  for (const o of [{ turnCostUsd: 0, costSource: 'plan' as const }, { turnCostUsd: null, costSource: 'plan' as const }, { turnCostUsd: 0, costSource: 'none' as const }, { turnCostUsd: 0.5, costSource: 'provider' as const, costCurrency: 'EUR' }]) {
    const a = costOf(o);
    assert.equal(a['battuta.cost_usd'], undefined, JSON.stringify(o));
    assert.equal(a['mlflow.llm.cost'], undefined, JSON.stringify(o));
    assert.equal(a['battuta.cost_source'], o.costSource);
  }
  assert.equal(costOf({ costCurrency: 'not a currency' })['battuta.cost_currency'], undefined, 'only a currency code');
  assert.equal(costOf({ turnCostUsd: 0, costSource: 'provider' })['battuta.cost_usd'], 0, 'a free model priced by its provider is a real 0');
});

test('a process that closes mid-turn ends it as an error; a closed process with no turn sends nothing', () => {
  const rec = recorder();
  const t = run([{ type: 'state', state: 'running' }, { type: 'assistant', messageId: 'm', blocks: [{ kind: 'tool_use', id: 'x', name: 'Bash', input: {} }], parentToolUseId: null }, { type: 'closed', reason: 'error' }], { rec })!;
  assert.equal(root(t).attributes['error.type'], 'closed');
  assert.equal(named(t, 'execute_tool ')[0]!.attributes['battuta.tool.unfinished'], true, 'a tool with no result ends with the turn');
  assert.equal(rec.size, 0, 'nothing left behind');
  assert.equal(run([{ type: 'closed', reason: 'ended' }]), null);
});

test('a subagent\'s answers and tools hang from the tool call that started it', () => {
  const t = run([
    { type: 'state', state: 'running' },
    { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 'task1', name: 'Task', input: {} }], parentToolUseId: null },
    { type: 'assistant', messageId: 'sub1', blocks: [{ kind: 'tool_use', id: 'g1', name: 'Grep', input: {} }], parentToolUseId: 'task1' },
    { type: 'tool-result', toolUseId: 'g1', text: '', isError: false },
    { type: 'assistant', messageId: 'sub2', blocks: [{ kind: 'text', text: 'encontrado' }], parentToolUseId: 'task1' },
    { type: 'tool-result', toolUseId: 'task1', text: 'encontrado', isError: false },
    ok(),
  ], { text: true })!;
  const task = t.spans.find((s) => s.name === 'execute_tool Task')!;
  const grep = t.spans.find((s) => s.name === 'execute_tool Grep')!;
  assert.equal(grep.parentSpanId, task.spanId);
  const subChats = named(t, 'chat ').filter((s) => s.parentSpanId === task.spanId);
  assert.equal(subChats.length, 2);
  assert.ok(subChats.every((s) => s.attributes['gen_ai.output.messages'] === undefined), 'a subagent\'s text is a tool\'s output: not sent');
});

test('a message told again on resuming, and the system\'s own lines, are no turn and no input', () => {
  const rec = recorder();
  const replayed = run([
    { type: 'user', messageId: null, text: 'viejo', origin: 'human', replay: true },
    { type: 'assistant', messageId: 'old', blocks: [{ kind: 'text', text: 'respuesta vieja' }], parentToolUseId: null, replay: true },
  ], { rec, text: true });
  assert.equal(replayed, null);
  const t = run([
    { type: 'user', messageId: null, text: 'nuevo', origin: 'human', replay: false },
    { type: 'user', messageId: null, text: 'Salida de /context', origin: 'system', replay: false, localCommand: 'context' },
    { type: 'state', state: 'running' },
    ok(),
  ], { rec, text: true })!;
  assert.equal(JSON.parse(root(t).attributes['input.value'] as string).messages[0].content, 'nuevo');

  // A loaded conversation told again (each message, then its answer), then a turn with no message
  // (Seguir): the last message of then is not this turn's.
  const loaded = run([
    { type: 'user', messageId: null, text: 'de antes', origin: 'human', replay: true },
    { type: 'assistant', messageId: 'r1', blocks: [{ kind: 'text', text: 'respuesta de antes' }], parentToolUseId: null, replay: true },
    { type: 'init', sessionId: 's1', model: 'opencode/big-pickle', cwd: '/x', permissionMode: 'default' },
    { type: 'state', state: 'running' },
    { type: 'assistant', messageId: 'a', blocks: [{ kind: 'text', text: 'sigo' }], parentToolUseId: null },
    ok({ text: 'sigo' }),
  ], { rec: recorder(), text: true })!;
  assert.equal(root(loaded).attributes['input.value'], undefined, 'no message of then');
  assert.equal(loaded.resource['battuta.turn.origin'], undefined);
  assert.ok(!JSON.stringify(loaded).includes('de antes'));
});

test('memory has a cap: a session removed, or Trazas off, leaves nothing of it behind', () => {
  const rec = recorder();
  rec.observe(ctx({ model: undefined }), { type: 'init', sessionId: 's1', model: 'claude-opus-5-5', cwd: '/x', permissionMode: 'default' }, 1, { text: false });
  rec.observe(ctx(), { type: 'user', messageId: null, text: 'a', origin: 'human', replay: false }, 2, { text: true });
  rec.observe(ctx({ sessionId: 's2' }), { type: 'state', state: 'running' }, 3, { text: false });
  rec.forget('s1');
  assert.equal(rec.held, 1, 'only the other session');
  const t = run([{ type: 'state', state: 'running' }, ok()], { rec, ctx: ctx({ model: undefined }), text: true })!;
  assert.equal(root(t).attributes['gen_ai.request.model'], undefined, 'the model it said went with it');
  assert.equal(root(t).attributes['input.value'], undefined, 'and its message');
  rec.observe(ctx({ sessionId: 's3' }), { type: 'init', sessionId: 's3', model: 'm', cwd: '/x', permissionMode: 'default' }, 4, { text: false });
  rec.clear();
  assert.equal(rec.held, 0);
  // A process that ends takes its model: the next start says its own.
  rec.observe(ctx(), { type: 'init', sessionId: 's1', model: 'claude-opus-5-5', cwd: '/x', permissionMode: 'default' }, 5, { text: false });
  rec.observe(ctx(), { type: 'closed', reason: 'ended' }, 6, { text: false });
  assert.equal(rec.held, 0);
});

test('a gateway call rides on its execute_tool with the exact time and the real error, and is not duplicated', () => {
  const rec = recorder();
  rec.observe(ctx(), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.observe(ctx(), { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 't1', name: 'mcp__battuta__show_file', input: { path: '/Users/ana/informe.md' } }], parentToolUseId: null }, 1_001, { text: false });
  // The gateway measured it: 1300 to 1450, and it failed. Its tool-result does not undo it.
  rec.gateway({ sessionId: 's1', tool: 'show_file', start: 1_300, end: 1_450, error: '_OTHER' });
  rec.observe(ctx(), { type: 'tool-result', toolUseId: 't1', text: 'Shown: /Users/ana/informe.md', isError: false }, 1_500, { text: false });
  const t = rec.observe(ctx(), ok(), 2_000, { text: false })!;
  const tools = named(t, 'execute_tool ');
  assert.equal(tools.length, 1, 'one span, not two');
  const span = tools[0]!;
  assert.equal(span.name, 'execute_tool show_file', 'the gateway\'s own name, without the assistant\'s prefix');
  assert.equal(span.start, 1_300, 'the gateway\'s start, not the event\'s');
  assert.equal(span.end, 1_450, 'the gateway\'s end, and the tool-result does not move it');
  assert.equal(span.error, true);
  assert.equal(span.attributes['gen_ai.tool.name'], 'show_file');
  assert.equal(span.attributes['gen_ai.tool.call.id'], 't1', 'the assistant\'s call id is kept');
  assert.equal(span.attributes['error.type'], '_OTHER', 'the MCP conventions\' value for a tool that answered with isError');
  assert.equal(span.attributes['mcp.method.name'], 'tools/call');
  assert.equal(span.attributes['network.transport'], 'tcp');
  assert.equal(span.attributes['battuta.time.exact'], true);
  assert.equal(span.attributes['battuta.gateway.ms'], 150);
  assert.equal(span.attributes['battuta.error.origin'], 'battuta');
  assert.equal(root(t).attributes['battuta.tools.failed'], 1);
  assert.ok(!JSON.stringify(t).includes('/Users/ana'), 'never the tool\'s input or answer');
});

test('a connector call carries its name, its own time and the person\'s card, never its key', () => {
  const rec = recorder();
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 'g1', name: 'battuta_run_tool', input: { name: 'github__search', arguments: { q: 'secreto' } } }], parentToolUseId: null }, 1_001, { text: false });
  rec.gateway({
    sessionId: 's1', tool: 'run_tool', start: 2_000, end: 7_500, error: '_OTHER',
    connector: { name: 'github', tool: 'search', callMs: 700, permissionMs: 4_800, transport: 'tcp' },
  });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'tool-result', toolUseId: 'g1', text: 'external', isError: true }, 7_600, { text: false });
  const t = rec.observe(ctx({ assistant: 'opencode' }), ok(), 8_000, { text: false })!;
  const span = named(t, 'execute_tool ')[0]!;
  assert.equal(span.name, 'execute_tool run_tool');
  assert.equal(span.attributes['battuta.connector.name'], 'github');
  assert.equal(span.attributes['battuta.connector.tool'], 'search');
  assert.equal(span.attributes['battuta.connector.ms'], 700);
  assert.equal(span.attributes['battuta.permission.ms'], 4_800);
  assert.equal(span.attributes['battuta.connector.transport'], 'tcp');
  assert.equal(span.attributes['battuta.gateway.ms'], 5_500);
  assert.equal(span.attributes['battuta.error.origin'], 'connector', 'the connector itself failed');
  assert.ok(!JSON.stringify(t).includes('secreto'), 'never the connector\'s input');
});

test('a run_tool behind OpenCode\'s only open execute rides on it, with its own name', () => {
  const rec = recorder();
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 'e1', name: 'execute', input: { code: 'tools.battuta.run_tool(…)' } }], parentToolUseId: null }, 1_001, { text: false });
  rec.gateway({
    sessionId: 's1', tool: 'run_tool', start: 1_100, end: 1_150,
    connector: { name: 'eco', tool: 'echo', callMs: 5, transport: 'pipe' },
  });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'tool-result', toolUseId: 'e1', text: 'ok', isError: false }, 1_200, { text: false });
  const t = rec.observe(ctx({ assistant: 'opencode' }), ok(), 1_300, { text: false })!;
  const tools = named(t, 'execute_tool ');
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, 'execute_tool run_tool');
  assert.equal(tools[0]!.attributes['battuta.time.exact'], true);
  assert.equal(tools[0]!.attributes['battuta.connector.name'], 'eco');
  assert.equal(tools[0]!.attributes['battuta.gateway.unmatched'], undefined);
});

test('OpenCode\'s execute wrapper goes when its card carries the tool\'s own name', () => {
  const rec = recorder();
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 'e1', name: 'execute', input: { code: 'tools.battuta.show_file(…)' } }], parentToolUseId: null }, 1_001, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'assistant', messageId: 'm2', blocks: [{ kind: 'tool_use', id: 'e1:card:0', name: 'mcp__battuta__show_file', input: {} }], parentToolUseId: null }, 1_002, { text: false });
  rec.gateway({ sessionId: 's1', tool: 'show_file', start: 1_100, end: 1_130 });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'tool-result', toolUseId: 'e1:card:0', text: 'shown', isError: false }, 1_200, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'tool-result', toolUseId: 'e1', text: 'shown', isError: false }, 1_210, { text: false });
  const t = rec.observe(ctx({ assistant: 'opencode' }), ok(), 1_300, { text: false })!;
  const tools = named(t, 'execute_tool ');
  assert.deepEqual(tools.map((s) => s.name), ['execute_tool show_file']);
  assert.equal(tools[0]!.attributes['battuta.time.exact'], true);
});

test('the card\'s wrapper goes even when its event arrives after the gateway call', () => {
  const rec = recorder();
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'assistant', messageId: 'm2', blocks: [{ kind: 'tool_use', id: 'e1:card:0', name: 'mcp__battuta__show_file', input: {} }], parentToolUseId: null }, 1_001, { text: false });
  rec.gateway({ sessionId: 's1', tool: 'show_file', start: 1_100, end: 1_130 });
  // The wrapper's own event comes later: its id is the card's without `:card:0`.
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 'e1', name: 'execute', input: {} }], parentToolUseId: null }, 1_140, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'tool-result', toolUseId: 'e1', text: 'shown', isError: false }, 1_200, { text: false });
  const t = rec.observe(ctx({ assistant: 'opencode' }), ok(), 1_300, { text: false })!;
  assert.deepEqual(named(t, 'execute_tool ').map((s) => s.name), ['execute_tool show_file']);
});

test('a gateway call with no tool event becomes its own span, never a duplicate', () => {
  const rec = recorder();
  rec.observe(ctx(), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.gateway({ sessionId: 's1', tool: 'ping', start: 1_100, end: 1_120 });
  const t = rec.observe(ctx(), ok(), 1_200, { text: false })!;
  const tools = named(t, 'execute_tool ');
  assert.equal(tools.length, 1);
  assert.equal(tools[0]!.name, 'execute_tool ping');
  assert.equal(tools[0]!.parentSpanId, root(t).spanId);
  assert.equal(tools[0]!.attributes['battuta.gateway.unmatched'], true);
  assert.equal(tools[0]!.attributes['battuta.gateway.ms'], 20);
});

test('a gateway call that arrives before its tool event waits for it, then rides on it', () => {
  const rec = recorder();
  rec.observe(ctx(), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.gateway({ sessionId: 's1', tool: 'show_file', start: 1_050, end: 1_090 });
  const e = { type: 'assistant', messageId: 'm', blocks: [{ kind: 'tool_use', id: 't1', name: 'mcp__battuta__show_file', input: {} }], parentToolUseId: null } as EngineEvent;
  rec.observe(ctx(), e, 1_040, { text: false });
  rec.observe(ctx(), { type: 'tool-result', toolUseId: 't1', text: '', isError: false }, 1_100, { text: false });
  const t = rec.observe(ctx(), ok(), 1_200, { text: false })!;
  assert.equal(named(t, 'execute_tool ').length, 1, 'the waiting call took its span');
  assert.equal(named(t, 'execute_tool ')[0]!.start, 1_050);
});

test('the gateway name is matched on the assistant\'s raw name, not on the span\'s changed one', () => {
  const rec = recorder();
  rec.observe(ctx(), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.observe(ctx(), { type: 'assistant', messageId: 'm', blocks: [{ kind: 'tool_use', id: 't1', name: 'mcp__battuta__show_file', input: {} }], parentToolUseId: null }, 1_001, { text: false });
  // The span's name may be sanitised: the raw one is the one that pairs with the gateway.
  rec.observe(ctx(), { type: 'tool-update', toolUseId: 't1', name: 'nombre_saneado' }, 1_002, { text: false });
  rec.gateway({ sessionId: 's1', tool: 'show_file', start: 1_100, end: 1_200 });
  rec.observe(ctx(), { type: 'tool-result', toolUseId: 't1', text: '', isError: false }, 1_300, { text: false });
  const t = rec.observe(ctx(), ok(), 1_400, { text: false })!;
  const span = named(t, 'execute_tool ')[0]!;
  assert.equal(span.attributes['battuta.time.exact'], true);
  assert.equal(span.start, 1_100);
  assert.equal(span.name, 'execute_tool show_file');
});

test('a gateway call after its tool closed leaves its own span, never another closed tool\'s time', () => {
  const rec = recorder();
  rec.observe(ctx(), { type: 'state', state: 'running' }, 1_000, { text: false });
  rec.observe(ctx(), { type: 'assistant', messageId: 'm', blocks: [{ kind: 'tool_use', id: 't1', name: 'mcp__battuta__show_file', input: {} }], parentToolUseId: null }, 1_001, { text: false });
  rec.observe(ctx(), { type: 'tool-result', toolUseId: 't1', text: '', isError: false }, 1_100, { text: false });
  // It arrives late: the only span with that name is already closed, and it is not touched.
  rec.gateway({ sessionId: 's1', tool: 'show_file', start: 1_050, end: 1_090 });
  const t = rec.observe(ctx(), ok(), 1_200, { text: false })!;
  const tools = named(t, 'execute_tool ');
  assert.equal(tools.length, 2);
  assert.equal(tools.find((s) => !s.attributes['battuta.gateway.unmatched'])!.attributes['battuta.time.exact'], undefined);
  assert.equal(tools.find((s) => s.attributes['battuta.gateway.unmatched'])!.attributes['battuta.time.exact'], true);
});

test('gateway calls waiting for their tool event are capped, and what is over is counted', () => {
  const rec = recorder();
  rec.observe(ctx(), { type: 'state', state: 'running' }, 1_000, { text: false });
  for (let i = 0; i < PENDING_GATEWAY_MAX + 5; i++) rec.gateway({ sessionId: 's1', tool: `ping${i}`, start: 1_100 + i, end: 1_101 + i });
  const t = rec.observe(ctx(), ok(), 2_000, { text: false })!;
  assert.equal(t.spans.filter((s) => s.attributes['battuta.gateway.unmatched']).length, PENDING_GATEWAY_MAX);
  assert.equal(root(t).attributes['battuta.spans_dropped'], 5);
});

test('each session keeps its own turn, and a cap keeps one turn\'s spans bounded', () => {
  const rec = recorder();
  rec.observe(ctx(), { type: 'state', state: 'running' }, 1, { text: false });
  rec.observe(ctx({ sessionId: 's2' }), { type: 'state', state: 'running' }, 2, { text: false });
  const one = rec.observe(ctx(), ok(), 3, { text: false })!;
  assert.equal(root(one).attributes['gen_ai.conversation.id'], 's1');
  assert.equal(rec.size, 1);
  const many: EngineEvent[] = [{ type: 'state', state: 'running' }];
  for (let i = 0; i < 1500; i++) many.push({ type: 'assistant', messageId: `m${i}`, blocks: [{ kind: 'tool_use', id: `t${i}`, name: 'Bash', input: {} }], parentToolUseId: null }, { type: 'tool-result', toolUseId: `t${i}`, text: '', isError: false });
  many.push(ok());
  const big = run(many)!;
  assert.ok(big.spans.length <= 1001, `bounded: ${big.spans.length}`);
  assert.ok((root(big).attributes['battuta.spans_dropped'] as number) > 0, 'and it says how many went');
});

test('the time a session waits for an answer is its own span, inside the turn, whatever the assistant says', () => {
  // OpenCode (ACP) never says requires_action: the card Battuta itself shows is what measures the
  // wait, the same for every assistant.
  const rec = recorder();
  const at = 1_000;
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'state', state: 'running' }, at, { text: false });
  rec.observe(ctx({ assistant: 'opencode' }), { type: 'assistant', messageId: 'm1', blocks: [{ kind: 'tool_use', id: 't1', name: 'bash', input: {} }], parentToolUseId: null }, at + 1, { text: false });
  rec.waiting('s1', at + 2, true);
  rec.waiting('s1', at + 5, false);
  const t = rec.observe(ctx({ assistant: 'opencode' }), ok(), at + 6, { text: false })!;
  const wait = t.spans.find((s) => s.name === 'wait answer')!;
  assert.ok(wait, 'a wait');
  assert.equal(wait.parentSpanId, root(t).spanId, 'inside the turn, not beside it');
  assert.equal(wait.attributes['battuta.wait'], 'answer');
  assert.equal(wait.start, at + 2, 'from the card that waits');
  assert.equal(wait.end, at + 5, 'to the answer');
  assert.equal(wait.attributes['battuta.wait.ms'], 3);
  assert.equal(wait.error, undefined);

  // A card still waiting when the turn is cut: the wait says it did not finish.
  const cut = recorder();
  cut.observe(ctx(), { type: 'state', state: 'running' }, at, { text: false });
  cut.waiting('s1', at + 1, true);
  const closed = cut.observe(ctx(), { type: 'closed', reason: 'closed' }, at + 2, { text: false })!;
  const unfinished = closed.spans.find((s) => s.name === 'wait answer')!;
  assert.equal(unfinished.attributes['battuta.wait.unfinished'], true, 'a wait cut by the close says so');

  // The old signal alone (Claude Code's requires_action) is no longer a wait: only the card is.
  const state = run([{ type: 'state', state: 'running' }, { type: 'state', state: 'requires_action' }, ok()])!;
  assert.equal(state.spans.some((s) => s.name === 'wait answer'), false, 'no card, no wait');
});

test('a daughter\'s first turn links to the turn of the mother that created it, not as its parent', () => {
  const t = run(claudeTurn, { ctx: ctx({ origin: 'child', parentId: 'mother', spawnedIn: { traceId: 'a'.repeat(32), spanId: 'b'.repeat(16) } }) })!;
  const r = root(t);
  assert.deepEqual(r.links, [{ traceId: 'a'.repeat(32), spanId: 'b'.repeat(16), attributes: { 'battuta.link.kind': 'spawned' } }]);
  assert.equal(r.parentSpanId, undefined, 'the mother\'s turn is in another trace: a parent there would be an orphan');
  assert.equal(t.resource['battuta.parent_session.id'], 'mother');
});

test('a team is one session in the destination, each assistant session still says which it is', () => {
  const child = run(claudeTurn, { ctx: ctx({ origin: 'child', parentId: 'mother', teamRootId: 'mother' }) })!;
  const r = root(child);
  assert.equal(r.attributes['session.id'], 'mother', 'the whole team groups under the coordinator');
  assert.equal(r.attributes['gen_ai.conversation.id'], 's1', 'and the trace says the session it is');
  const alone = run(claudeTurn)!;
  assert.equal(root(alone).attributes['session.id'], 's1', 'alone, its own session');
});

test('a routine run is one tree: its first turn hangs from the run\'s root, and the run closes once', () => {
  const rec = recorder();
  const routine = ctx({ origin: 'routine', routineId: 'r-7', routineRunId: 'run-9', sessionName: 'facturas' });
  const first = run(claudeTurn, { rec, ctx: routine })!;
  const ids = routineSpan('run-9');
  const rootSpan = first.spans.find((s) => s.spanId === ids.spanId)!;
  assert.ok(rootSpan, 'the run\'s root');
  assert.equal(rootSpan.name, 'invoke_agent routine facturas');
  assert.equal(rootSpan.parentSpanId, undefined, 'the run is the root of the tree');
  assert.equal(rootSpan.attributes['gen_ai.agent.name'], 'battuta-routine');
  assert.equal(rootSpan.attributes['battuta.routine.id'], 'r-7');
  assert.equal(rootSpan.attributes['battuta.routine.run'], 'run-9');
  assert.equal(rootSpan.attributes['battuta.routine.status'], 'ok');
  assert.equal(rootSpan.attributes['session.id'], 's1');
  const turn = first.spans.find((s) => s.name === 'invoke_agent claude-code')!;
  assert.equal(turn.parentSpanId, ids.spanId, 'the turn is inside the run');
  assert.ok(first.spans.every((s) => s.traceId === ids.traceId), 'all in the run\'s trace');
  assert.equal(first.resource['battuta.trace.kind'], 'routine');
  assert.equal(first.resource['battuta.routine.run'], 'run-9');

  const later = run(claudeTurn, { rec, ctx: { ...routine, lastTurnAt: 2_000 } })!;
  assert.ok(!later.spans.some((s) => s.spanId === ids.spanId), 'the run is not opened again');
  assert.notEqual(later.spans[0]!.traceId, ids.traceId, 'a later message of the session is its own trace');
});

test('a failed first turn is the run\'s failure, with a short reason', () => {
  const t = run([{ type: 'state', state: 'running' }, ok({ ok: false, subtype: 'error_max_turns' })], { ctx: ctx({ origin: 'routine', routineId: 'r', routineRunId: 'run' }) })!;
  const ids = routineSpan('run');
  const runRoot = t.spans.find((s) => s.spanId === ids.spanId)!;
  assert.equal(runRoot.error, true);
  assert.equal(runRoot.attributes['battuta.routine.status'], 'failed');
  assert.equal(runRoot.attributes['error.type'], 'error_max_turns');
});
