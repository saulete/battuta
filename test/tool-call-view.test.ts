import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createNormalizer } from '../src/engine/normalize.ts';
import { transcriptToEvents, transcriptToolTimes } from '../src/engine/transcript.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { reduceChat, applyChat } from '../src/shared/chat.ts';
import { can, pageCapabilities, CAPABILITIES, PAGE_CAPABILITIES, SERVER_CAPABILITIES } from '../src/shared/assistants.ts';
import type { EngineEvent, ToolCallView } from '../src/shared/events.ts';
import type { PermissionRequest, QuestionRequest } from '../src/engine/engine.ts';
import { briefToolCall } from '../src/core/sessions.ts';
import { claudeToolCall } from '../src/engine/claude-tools.ts';

/**
 * Every tool call carries its neutral view (spec 3), the same live, after a reload of the
 * transcript and in the tool times; the fake engine speaks as Claude Code does.
 */
const edit = { type: 'tool_use', id: 'tu_1', name: 'Edit', input: { file_path: '/p/a.ts', old_string: 'a', new_string: 'b' } };
const view: ToolCallView = { kind: 'edit', title: 'Edit', locations: [{ path: '/p/a.ts' }], content: [{ type: 'diff', path: '/p/a.ts', oldText: 'a', newText: 'b' }] };
const viewsOf = (events: EngineEvent[]) => events.flatMap((e) => (e.type === 'assistant' ? e.blocks.flatMap((b) => (b.kind === 'tool_use' ? [b.toolCall] : [])) : []));
const until = async (done: () => boolean) => { for (let i = 0; i < 100 && !done(); i++) await new Promise((r) => setTimeout(r, 5)); };

test('live, from the transcript and in the tool times: the same view', () => {
  const live = createNormalizer()({ type: 'assistant', parent_tool_use_id: null, message: { id: 'm1', content: [edit] } });
  assert.deepEqual(viewsOf(live), [view]);
  const line = JSON.stringify({ type: 'assistant', uuid: 'u1', parentUuid: null, timestamp: '2026-11-15T10:00:00Z', message: { id: 'm1', role: 'assistant', content: [edit] } });
  assert.deepEqual(viewsOf(transcriptToEvents([line])), [view], 'a reload draws it the same');
  assert.deepEqual(viewsOf(transcriptToolTimes([line]).map((t) => t.e)), [view]);
});

test('the chat item keeps the view, a subagent\'s too, and the ask card', () => {
  const items = reduceChat([], { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 'tu_1', name: 'Edit', input: edit.input, toolCall: view }] });
  assert.deepEqual(items.map((i) => (i.kind === 'tool' ? i.toolCall : null)), [view]);
  const sub = reduceChat([], { type: 'assistant', messageId: 'm2', parentToolUseId: 'tu_0', blocks: [{ kind: 'tool_use', id: 'tu_2', name: 'Edit', input: edit.input, toolCall: view }] });
  assert.deepEqual(sub.map((i) => (i.kind === 'tool' ? i.toolCall : null)), [view]);
  const asked = applyChat([], { type: 'ask', id: 'a1', ask: 'permission', toolName: 'Edit', input: edit.input, toolCall: view, rule: null, acceptEdits: true });
  assert.deepEqual(asked.map((i) => (i.kind === 'ask' ? i.toolCall : null)), [view]);
});

test('the fake engine reports and asks with the view, as the SDK engine does', async () => {
  const events: EngineEvent[] = [];
  const permissions: PermissionRequest[] = [];
  const questions: QuestionRequest[] = [];
  const h = await new FakeEngine().launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {} }, {
    onEvent: (e) => events.push(e),
    onPermission: async (r) => { permissions.push(r); return { behavior: 'allow' }; },
    onQuestion: async (r) => { questions.push(r); return { answers: {} }; },
  });
  h.send('work edit quiz plan');
  await until(() => events.some((e) => e.type === 'result'));
  assert.deepEqual([...new Set(viewsOf(events).map((v) => v?.kind))].sort(), ['edit', 'read', 'search']);
  assert.deepEqual(permissions.map((p) => [p.toolName, p.toolCall.kind]), [['Edit', 'edit'], ['ExitPlanMode', 'switch_mode']]);
  assert.deepEqual(questions.map((q) => q.toolCall.kind), ['other']);
  await h.close();
});

test('a scripted step without a view gets one', async () => {
  const fake = new FakeEngine({ turns: { hola: [
    { event: { type: 'assistant', messageId: 'm', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't', name: 'Bash', input: { command: 'ls' } }] } },
    { permission: { toolName: 'Write', input: { file_path: '/w/n.md', content: 'x' } } },
  ] } });
  const events: EngineEvent[] = [];
  const permissions: PermissionRequest[] = [];
  const h = await fake.launch({ sessionId: 's1', cwd: '/w', resume: false, permissionMode: 'default', env: {} }, {
    onEvent: (e) => events.push(e),
    onPermission: async (r) => { permissions.push(r); return { behavior: 'allow' }; },
    onQuestion: async () => ({ answers: {} }),
  });
  h.send('hola');
  await until(() => permissions.length > 0);
  assert.deepEqual(viewsOf(events).map((v) => v?.kind), ['execute']);
  assert.deepEqual(permissions[0]!.toolCall.content, [{ type: 'diff', path: '/w/n.md', oldText: null, newText: 'x' }]);
  await h.close();
});

test('the capability table: Claude Code has its row, an unknown assistant nothing; the page gets only its part', () => {
  for (const c of [...PAGE_CAPABILITIES, ...SERVER_CAPABILITIES]) assert.equal(can('claude-code', c), CAPABILITIES['claude-code'][c], c);
  assert.equal(can('nobody', 'rename'), false);
  const table = { ...CAPABILITIES, 'claude-code': { ...CAPABILITIES['claude-code'], remoteControl: false } };
  assert.equal(can('claude-code', 'remoteControl', table), false, 'a table can be given, for tests');
  assert.deepEqual(Object.keys(pageCapabilities()['claude-code']).sort(), [...PAGE_CAPABILITIES].sort(), 'server-only ones stay on the server');
  // OpenCode: no Remote Control, plan limits, ultracode, scheduled tasks nor plugins; its context
  // and the queue, yes; Historial keeps the version because its configuration asks before every change.
  assert.equal(can('opencode', 'remoteControl'), false);
  for (const c of ['rateLimits', 'scheduledTasks', 'pluginHotReload', 'rename', 'guardEveryToolCall', 'ultracode', 'effortExact'] as const) assert.equal(can('opencode', c), false, c);
  for (const c of ['contextUsage', 'cancelQueued', 'beforeChangeHook'] as const) assert.equal(can('opencode', c), true, c);
  // A table can name a third assistant with a capability of its own, which is what the core tests inject.
  const withThird = { ...CAPABILITIES, third: { ...CAPABILITIES['claude-code'], ultracode: true } };
  assert.equal(can('third', 'ultracode', withThird), true);
  assert.equal(can('third', 'ultracode'), false, 'not in the table the server reads');
});

test('the activity line carries a small view: no file text, details cut, a new file still marked', () => {
  const big = 'x'.repeat(100_000);
  const w = briefToolCall(claudeToolCall('Write', { file_path: '/p/n.ts', content: big }));
  assert.deepEqual(w.content, [{ type: 'diff', path: '/p/n.ts', oldText: null, newText: '' }]);
  const e = briefToolCall(claudeToolCall('Edit', { file_path: '/p/a.ts', old_string: big, new_string: big }));
  assert.deepEqual(e.content, [{ type: 'diff', path: '/p/a.ts', oldText: '', newText: '' }]);
  const b = briefToolCall(claudeToolCall('Bash', { command: big, description: 'd' }));
  assert.equal(b.detail?.command?.length, 300);
  assert.ok(JSON.stringify(briefToolCall(claudeToolCall('MultiEdit', { file_path: '/p/a', edits: Array.from({ length: 50 }, () => ({ old_string: big, new_string: big })) }))).length < 2000);
});
