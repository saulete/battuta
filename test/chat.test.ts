import { test } from 'node:test';
import assert from 'node:assert/strict';
import { reduceChat, addLocalUser, type ChatItem } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';

const run = (events: EngineEvent[], start: ChatItem[] = []) => events.reduce(reduceChat, start);

test('one failure, one start-up notice: the error event and its result do not say it twice', () => {
  const items = run([
    { type: 'error', message: 'Invalid API key', code: 'no-credentials' },
    { type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null, apiStatus: 401, code: 'no-credentials' },
  ]);
  assert.equal(items.filter((i) => i.kind === 'notice' && i.notice === 'startup').length, 1);
  const limit = run([
    { type: 'rate-limit', status: 'rejected', resetsAt: 123 },
    { type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null, code: 'limit' },
  ]);
  assert.equal(limit.filter((i) => i.kind === 'notice' && (i.notice === 'limit' || i.notice === 'startup')).length, 1);
});

test('a repeated start-up notice keeps what each event adds to its detail', () => {
  const items = run([
    { type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null, code: 'generic' },
    { type: 'error', message: 'boom', detail: 'boom\nstderr line', code: 'generic' },
  ]);
  const notices = items.filter((i) => i.kind === 'notice' && i.notice === 'startup');
  assert.equal(notices.length, 1);
  assert.equal((notices[0] as { detail?: string }).detail, 'boom\nstderr line');
  // An API error first, then the process's exit with its stderr: both stay, once.
  const both = run([
    { type: 'error', message: 'API Error: 500', detail: 'API Error: 500', code: 'generic' },
    { type: 'error', message: 'exited with code 1', detail: 'exited with code 1\n\nstderr tail', code: 'generic' },
    { type: 'error', message: 'exited with code 1', detail: 'exited with code 1\n\nstderr tail', code: 'generic' },
  ]).filter((i) => i.kind === 'notice');
  assert.deepEqual(both.map((i) => (i as { detail?: string }).detail), ['API Error: 500\n\nexited with code 1\n\nstderr tail']);
});

test('a limit warning does not cover the limit itself', () => {
  const items = run([
    { type: 'rate-limit', status: 'allowed_warning' },
    { type: 'rate-limit', status: 'rejected', resetsAt: 123 },
    { type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1, turnCostUsd: null, usage: null, code: 'limit' },
  ]);
  assert.deepEqual(items.filter((i) => i.kind === 'notice').map((i) => i.notice), ['limit-warning', 'limit']);
});

test('a classified error becomes a startup notice with its detail; an unclassified one keeps the text', () => {
  const items = run([{ type: 'error', message: 'Invalid API key', detail: 'stderr 401', code: 'no-credentials' }]);
  assert.deepEqual(items, [{ kind: 'notice', id: 'notice-1', notice: 'startup', code: 'no-credentials', detail: 'stderr 401' }]);
  const raw = run([{ type: 'error', message: 'boom' }]);
  assert.deepEqual(raw, [{ kind: 'notice', id: 'notice-1', notice: 'error', text: 'boom' }]);
});

test('a failed result with a code adds the startup notice after the turn', () => {
  const items = run([{
    type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 1,
    turnCostUsd: null, usage: null, code: 'provider-unreachable', vars: { name: 'OpenRouter' },
  }]);
  assert.deepEqual(items.map((i) => i.kind), ['turn', 'notice']);
  assert.deepEqual(items[1], { kind: 'notice', id: 'notice-1', notice: 'startup', code: 'provider-unreachable', vars: { name: 'OpenRouter' } });
});

test('text deltas show a live preview that the final message replaces in place', () => {
  let items = run([{ type: 'text-delta', messageId: 'm1', text: 'Ho' }, { type: 'text-delta', messageId: 'm1', text: 'la' }]);
  assert.deepEqual(items, [{ kind: 'assistant', id: 'm1#live', text: 'Hola', streaming: true }]);
  items = run([{ type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Hola.' }] }], items);
  assert.deepEqual(items, [{ kind: 'assistant', id: 'm1#0', text: 'Hola.', streaming: false }]);
});

test('the same message from the live stream and from a transcript read shows once, in either order', () => {
  const answer: EngineEvent = { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Hola' }] };
  const tool: EngineEvent = { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't1', name: 'Bash', input: {} }] };
  const fromIde: EngineEvent = { type: 'user', messageId: 'u1', text: 'desde el IDE', origin: 'human', replay: false };
  const items = run([fromIde, answer, tool, fromIde, answer, tool]);
  assert.deepEqual(items.map((i) => i.id), ['u1', 'm1#0', 't1']);
  // A second, different block of the same message is still added.
  assert.deepEqual(run([{ ...answer, blocks: [{ kind: 'text', text: 'Y algo más' }] }], items).map((i) => i.id), ['u1', 'm1#0', 't1', 'm1#1']);
});

test('each answer keeps the model its own message says', () => {
  const items = run([
    { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Hola' }], model: 'claude-haiku-5-5' },
    { type: 'assistant', messageId: 'm2', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Sin modelo' }] },
    // Claude Code's own lines (an API error) say «<synthetic>»: no model to show.
    { type: 'assistant', messageId: 'm3', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Error' }], model: '<synthetic>' },
  ]);
  assert.deepEqual(items, [
    { kind: 'assistant', id: 'm1#0', text: 'Hola', streaming: false, model: 'claude-haiku-5-5' },
    { kind: 'assistant', id: 'm2#0', text: 'Sin modelo', streaming: false },
    { kind: 'assistant', id: 'm3#0', text: 'Error', streaming: false },
  ]);
});

test('a tool call pairs with its result; text blocks of one message stay separate', () => {
  const items = run([
    { type: 'assistant', messageId: 'm2', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Miro' }] },
    { type: 'assistant', messageId: 'm2', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] },
    { type: 'tool-result', toolUseId: 't1', text: 'a.txt', isError: false },
    { type: 'assistant', messageId: 'm3', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Hay uno' }] },
  ]);
  assert.deepEqual(items.map((i) => i.kind), ['assistant', 'tool', 'assistant']);
  const tool = items[1] as Extract<ChatItem, { kind: 'tool' }>;
  assert.equal(tool.running, false);
  assert.deepEqual(tool.result, { text: 'a.txt', isError: false });
  // A result cut at the source keeps its mark, for «Recortado» in its row.
  const cut = run([
    { type: 'assistant', messageId: 'm4', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't2', name: 'Bash', input: { command: 'cat big.log' } }] },
    { type: 'tool-result', toolUseId: 't2', text: 'start', isError: false, cut: true },
  ]);
  assert.deepEqual((cut[0] as Extract<ChatItem, { kind: 'tool' }>).result, { text: 'start', isError: false, cut: true });
});

test('a sent message shows at once and is confirmed by its replay, not duplicated', () => {
  let items = addLocalUser([], 'local-1', 'hola');
  assert.deepEqual(items, [{ kind: 'user', id: 'local-1', text: 'hola', origin: 'human', pending: true }]);
  items = run([{ type: 'user', messageId: 'u1', text: 'hola', origin: 'human', replay: true }], items);
  assert.deepEqual(items, [{ kind: 'user', id: 'local-1', text: 'hola', origin: 'human', pending: false }]);
  items = run([{ type: 'user', messageId: 'u2', text: 'PING', origin: 'peer', fromName: 'otra', replay: true }], items);
  assert.deepEqual(items[1], { kind: 'user', id: 'u2', text: 'PING', origin: 'peer', fromName: 'otra', pending: false });
});

test('the turn result closes running tools and leaves a turn row with its cost', () => {
  const items = run([
    { type: 'assistant', messageId: 'm', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't', name: 'Bash', input: {} }] },
    { type: 'result', ok: false, subtype: 'error_during_execution', text: null, durationMs: 10, turnCostUsd: 0.01, usage: null },
  ]);
  assert.equal((items[0] as Extract<ChatItem, { kind: 'tool' }>).running, false);
  assert.deepEqual(items[1], { kind: 'turn', id: 'turn-1', ok: false, subtype: 'error_during_execution', costUsd: 0.01, durationMs: 10 });
});

test('tasks, compaction, limits and errors become notices; state events change nothing', () => {
  const items = run([
    { type: 'task', phase: 'started', taskId: 'k', description: 'tests' },
    { type: 'task', phase: 'done', taskId: 'k', description: 'ok', status: 'completed' },
    { type: 'compact', preTokens: 1000 },
    { type: 'rate-limit', status: 'allowed' },
    { type: 'rate-limit', status: 'rejected', resetsAt: 5 },
    { type: 'error', message: 'boom' },
    { type: 'state', state: 'idle' },
  ]);
  assert.deepEqual(items.map((i) => i.kind), ['task', 'notice', 'notice', 'notice']);
  assert.equal((items[0] as Extract<ChatItem, { kind: 'task' }>).status, 'completed');
});

test('a task keeps the call that started it, from its start or from its end', () => {
  const items = run([
    { type: 'task', phase: 'started', taskId: 'k', toolUseId: 'toolu_1', description: 'tests' },
    { type: 'task', phase: 'done', taskId: 'k', description: '', status: 'failed' },
    { type: 'task', phase: 'started', taskId: 'j', description: 'build' },
    { type: 'task', phase: 'done', taskId: 'j', toolUseId: 'toolu_2', description: 'built', status: 'completed' },
  ]);
  assert.deepEqual(items, [
    { kind: 'task', id: 'k', toolUseId: 'toolu_1', description: 'tests', status: 'failed' },
    { kind: 'task', id: 'j', toolUseId: 'toolu_2', description: 'built', startedAs: 'build', status: 'completed' },
  ]);
});

test('a task still going when the process ends is stopped, never «running» for good', () => {
  const items = run([
    { type: 'task', phase: 'started', taskId: 'k', description: 'tests' },
    { type: 'task', phase: 'started', taskId: 'j', description: 'build' },
    { type: 'task', phase: 'done', taskId: 'j', description: '', status: 'completed' },
    { type: 'closed', reason: 'ended' },
  ]);
  assert.deepEqual(items.map((i) => (i as { status: string }).status), ['stopped', 'completed']);
});

test('asks show as cards and keep their outcome; a message that answers is delivered at once', async () => {
  const { applyChat } = await import('../src/shared/chat.ts');
  let items = applyChat([], { type: 'ask', id: 'p1', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: 'Bash(ls)', acceptEdits: false });
  assert.equal((items[0] as Extract<ChatItem, { kind: 'ask' }>).status, 'waiting');
  items = applyChat(items, { type: 'ask-done', id: 'p1', outcome: 'denied', note: 'mejor no' });
  assert.deepEqual([(items[0] as Extract<ChatItem, { kind: 'ask' }>).status, (items[0] as Extract<ChatItem, { kind: 'ask' }>).note], ['denied', 'mejor no']);
  items = applyChat(items, { type: 'local-user', id: 'l1', text: 'mejor no', delivered: true });
  assert.equal((items[1] as Extract<ChatItem, { kind: 'user' }>).pending, false);
  assert.equal(applyChat(items, { type: 'ask-done', id: 'nope', outcome: 'allowed' }), items);
});

test('subagent messages stay out of the main chat; a closed process ends what was live', () => {
  let items = run([
    { type: 'assistant', messageId: 'ma', parentToolUseId: 'task1', blocks: [{ kind: 'text', text: 'sub says' }, { kind: 'tool_use', id: 'st', name: 'Read', input: {} }] },
    { type: 'user', messageId: 'su', text: 'sub prompt', origin: 'unknown', replay: false, parentToolUseId: 'task1' },
  ]);
  assert.deepEqual(items.map((i) => [i.kind, (i as { parentToolUseId?: string }).parentToolUseId]), [['tool', 'task1']]);
  items = addLocalUser(items, 'l1', 'hola');
  items = run([{ type: 'text-delta', messageId: 'm', text: 'a' }, { type: 'closed', reason: 'error' }], items);
  assert.equal((items.find((i) => i.kind === 'user') as { failed?: boolean }).failed, true);
  assert.equal((items.find((i) => i.kind === 'assistant') as { streaming: boolean }).streaming, false);
  assert.equal((items.find((i) => i.kind === 'tool') as { running: boolean }).running, false);
});

test('notice ids stay unique even when a live preview is dropped', () => {
  const items = run([
    { type: 'error', message: 'a' },
    { type: 'text-delta', messageId: 'm', text: ' ' },
    { type: 'assistant', messageId: 'm', parentToolUseId: null, blocks: [{ kind: 'text', text: '  ' }] },
    { type: 'error', message: 'b' },
  ]);
  const ids = items.map((i) => i.id);
  assert.equal(new Set(ids).size, ids.length);
});

test('an answer keeps its own tokens and price; a message with only tool calls has nowhere to show them', () => {
  const items = run([
    { type: 'assistant', messageId: 'm1', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Miro el código.' }, { kind: 'tool_use', id: 't1', name: 'Read', input: {} }] },
    { type: 'message-usage', messageId: 'm1', tokens: 12_650 },
    { type: 'assistant', messageId: 'm2', parentToolUseId: null, blocks: [{ kind: 'tool_use', id: 't2', name: 'Read', input: {} }] },
    { type: 'message-usage', messageId: 'm2', tokens: 13_000 },
    { type: 'assistant', messageId: 'm3', parentToolUseId: null, blocks: [{ kind: 'text', text: 'Uno.' }, { kind: 'text', text: 'Dos.' }] },
    { type: 'message-usage', messageId: 'm3', tokens: 14_000, costUsd: 0.004 },
  ]);
  const answers = items.filter((x) => x.kind === 'assistant') as Extract<ChatItem, { kind: 'assistant' }>[];
  // The figures go under the message's last text: two texts of one message share one answer.
  assert.deepEqual(answers.map((a) => [a.text, a.usage]), [['Miro el código.', { tokens: 12_650 }], ['Uno.', undefined], ['Dos.', { tokens: 14_000, costUsd: 0.004 }]]);
  assert.equal(items.length, 5);
});

test('a compact notice keeps who asked, whether it was automatic and the context it had', () => {
  assert.deepEqual(run([{ type: 'compact', preTokens: 1000, by: 'battuta' }])[0], { kind: 'notice', id: 'notice-1', notice: 'compact', text: '1000', by: 'battuta' });
  assert.deepEqual(run([{ type: 'compact', auto: true }])[0], { kind: 'notice', id: 'notice-1', notice: 'compact', text: undefined, auto: true });
  assert.deepEqual(run([{ type: 'compact', preTokens: 2 }])[0], { kind: 'notice', id: 'notice-1', notice: 'compact', text: '2' });
});
