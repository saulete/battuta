import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { AcpTranslator, viewFromAcp } from '../src/engine/acp/translate.ts';
import { OPENCODE_DESCRIPTOR } from '../src/engine/acp/opencode.ts';
import { reduceChat, type ChatItem } from '../src/shared/chat.ts';
import type { EngineEvent } from '../src/shared/events.ts';

/**
 * A real conversation with OpenCode 2.3 over ACP, recorded while building it (its paths replaced by
 * /w/project), played through the translator: a turn with a write, an edit and a command (each
 * announced empty and filled later, each asked for), the conversation told again by session/load
 * after a restart, and a second turn. The pinned version's actual shapes, not a fake's.
 */
const lines = (await readFile(new URL('./fixtures/opencode-2.3-acp.jsonl', import.meta.url), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { method?: string; params?: any; result?: any });

function play(from: number, to: number, t: AcpTranslator) {
  for (const m of lines.slice(from, to)) {
    if (m.method === 'session/update') t.update(m.params.update);
    else if (m.method === 'session/request_permission') t.refresh(m.params.toolCall);
  }
}

test('a recorded OpenCode turn: three cards filled in, their results, the answer and the usage', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'rec');
  t.startTurn();
  play(2, 20, t);
  t.endTurn(lines[20]!.result.stopReason);
  const chat = events.reduce((acc, e) => reduceChat(acc, e), [] as ChatItem[]);
  const tools = chat.filter((i): i is Extract<ChatItem, { kind: 'tool' }> => i.kind === 'tool');
  assert.deepEqual(tools.map((x) => x.toolCall?.kind), ['edit', 'edit', 'execute']);
  assert.deepEqual(tools.map((x) => x.toolCall?.locations?.[0]?.path), ['/w/project/notes.txt', '/w/project/notes.txt', '/w/project']);
  assert.equal(tools[2]!.toolCall?.detail?.command, 'cat notes.txt', 'the command, read from its raw input');
  assert.ok(tools.every((x) => x.result && !x.result.isError), 'each one finished');
  assert.ok(events.some((e) => e.type === 'tool-update'), 'filled in after being announced empty');
  const result = events.find((e): e is Extract<EngineEvent, { type: 'result' }> => e.type === 'result')!;
  assert.equal(result.ok, true);
  assert.ok(result.text && result.text.length > 0);
  assert.ok(t.usage && t.usage.size > 0);
});

test('an answer and a diff have a memory limit, and the deltas never go past it', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'big');
  t.startTurn();
  t.update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x'.repeat(1_500_000) } } as never);
  t.endTurn('end_turn');
  const deltas = events.filter((e): e is Extract<EngineEvent, { type: 'text-delta' }> => e.type === 'text-delta');
  assert.ok(deltas.reduce((n, e) => n + e.text.length, 0) <= 1_000_000, 'the live deltas stop at the limit');
  const answer = events.filter((e): e is Extract<EngineEvent, { type: 'assistant' }> => e.type === 'assistant').map((e) => e.blocks.map((b) => b.kind === 'text' ? b.text : '').join('')).join('');
  assert.ok(answer.length <= 1_000_000, `the kept answer: ${answer.length}`);

  const view = viewFromAcp({ kind: 'edit', title: 'write', content: [{ type: 'diff', path: '/w/a.txt', oldText: 'o'.repeat(1_500_000), newText: 'n'.repeat(1_500_000) }] });
  const diff = view.content?.[0];
  assert.ok(diff?.type === 'diff' && diff.newText.length <= 1_000_000, 'a diff is cut too');
  assert.ok(diff?.type === 'diff' && (diff.oldText ?? '').length <= 1_000_000, 'and its old text');
});

test('the recorded conversation told again after a restart: once, as a replay, without live deltas', () => {  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'rec2');
  t.replaying = true;
  play(23, 32, t);
  t.endReplay();
  assert.ok(!events.some((e) => e.type === 'text-delta' || e.type === 'result'));
  const chat = events.reduce((acc, e) => reduceChat(acc, e), [] as ChatItem[]);
  assert.equal(chat.filter((i) => i.kind === 'user').length, 1);
  assert.equal(chat.filter((i) => i.kind === 'tool').length, 3);
  assert.ok(chat.some((i) => i.kind === 'assistant'));
  // And the next turn goes on in the same chat.
  t.startTurn();
  play(33, 36, t);
  t.endTurn(lines[36]!.result.stopReason);
  assert.ok(events.some((e) => e.type === 'result' && e.ok));
});

/**
 * The other recording: `/compact` in OpenCode 2.3, on its free model. There is no message for the
 * summary: its `session_info_update` carries `opencode/compaction`, `started` then `completed`, after
 * the measure of the conversation as it was (`used: 10724`). The translator gives Battuta's `compact`.
 */
const compactLines = (await readFile(new URL('./fixtures/opencode-2.3-compact.jsonl', import.meta.url), 'utf8')).trim().split('\n').map((l) => JSON.parse(l) as { method?: string; params?: any; result?: any });

test('a recorded OpenCode summary gives one compact, with the context it had before, and no measure until the next turn', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'cmp', undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
  t.startTurn();
  for (const m of compactLines.slice(8, 12)) if (m.method === 'session/update') t.update(m.params.update);
  t.endTurn('end_turn');
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 10_724 }]);
  assert.equal(events.filter((e) => e.type === 'result').length, 1, 'the summary is a turn, as any other');
  assert.equal(t.measure(), null, 'the 10,724 from before the summary is not the measure of now');
  // The next turn's usage_update (the recording, line 15) is the new measure.
  t.update(compactLines[14]!.params.update);
  assert.deepEqual(t.measure(), { used: 6049, max: 200_000, percent: 3 });
});

test('the measure moving before the summary is completed keeps the context from its start', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'cmp2', undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
  t.update({ sessionUpdate: 'usage_update', used: 400_000, size: 200_000 });
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'started' } } } as never);
  t.update({ sessionUpdate: 'usage_update', used: 20_000, size: 200_000 });
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'completed' } } } as never);
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 400_000 }]);
});

test('a summary OpenCode does on its own is marked automatic, as Claude Code’s auto compaction', () => {
  for (const reason of ['auto', 'overflow']) {
    const events: EngineEvent[] = [];
    const t = new AcpTranslator((e) => events.push(e), () => 0, `cmp-${reason}`, undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
    t.update({ sessionUpdate: 'usage_update', used: 400_000, size: 500_000 });
    const summary = (status: string, why: string) => ({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status, reason: why } } }) as never;
    t.update(summary('started', reason));
    t.update(summary('completed', reason));
    assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 400_000, auto: true }], reason);
  }
});

test('a summary OpenCode started as automatic stays automatic even if its completed line omits the reason', () => {
  for (const reason of ['auto', 'overflow']) {
    const events: EngineEvent[] = [];
    const t = new AcpTranslator((e) => events.push(e), () => 0, `cmp-${reason}2`, undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
    t.update({ sessionUpdate: 'usage_update', used: 400_000, size: 500_000 });
    t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'started', reason } } } as never);
    t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'completed' } } } as never);
    assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 400_000, auto: true }], reason);
  }
});

test('a summary with no measure before it gives no preTokens, never a zero', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'cmp0', undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
  t.update(compactLines[10]!.params.update);
  t.update(compactLines[11]!.params.update);
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact' }]);
});

test('two summaries in a row: the second says no preTokens, never the number of the first', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'cmp1', undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
  const summary = (status: string) => ({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status } } }) as never;
  t.update({ sessionUpdate: 'usage_update', used: 400_000, size: 500_000 });
  t.update(summary('started'));
  t.update(summary('completed'));
  // The person writes «/compact» again: no usage_update in between, so there is no measure to tell.
  t.update(summary('started'));
  t.update(summary('completed'));
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 400_000 }, { type: 'compact' }]);
});

test('a summary told again while the loaded conversation is replayed says nothing', () => {
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'cmp-r', undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
  t.replaying = true;
  t.update({ sessionUpdate: 'usage_update', used: 400_000, size: 500_000 });
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'started' } } } as never);
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'completed' } } } as never);
  t.endReplay();
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [], 'the past says no notice of now');
  // The next summary, after the replay, says its own.
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'started' } } } as never);
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'completed' } } } as never);
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 400_000 }]);
});

test('only started and completed are a summary; a status OpenCode does not tell changes nothing', () => {
  const of = (status: string, reason?: string) => OPENCODE_DESCRIPTOR.compactionOf!({ 'opencode/compaction': { status, ...(reason ? { reason } : {}) } });
  assert.deepEqual(of('started'), { status: 'started' });
  assert.deepEqual(of('completed'), { status: 'completed' });
  assert.deepEqual(of('started', 'manual'), { status: 'started' });
  assert.deepEqual(of('started', 'auto'), { status: 'started', auto: true });
  assert.deepEqual(of('completed', 'auto'), { status: 'completed', auto: true });
  assert.deepEqual(of('started', 'overflow'), { status: 'started', auto: true });
  assert.deepEqual(of('completed', 'overflow'), { status: 'completed', auto: true });
  for (const other of ['failed', 'cancelled', 'in_progress', '']) assert.equal(of(other), undefined, other);
  assert.equal(OPENCODE_DESCRIPTOR.compactionOf!({}), undefined, 'no meta key');
  assert.equal(OPENCODE_DESCRIPTOR.compactionOf!(undefined), undefined, 'no meta at all');
  // The translator goes on with the summary it had started: a status it does not know is no news.
  const events: EngineEvent[] = [];
  const t = new AcpTranslator((e) => events.push(e), () => 0, 'cmp3', undefined, undefined, OPENCODE_DESCRIPTOR.compactionOf);
  t.update({ sessionUpdate: 'usage_update', used: 400_000, size: 200_000 });
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'started' } } } as never);
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'in_progress' } } } as never);
  t.update({ sessionUpdate: 'session_info_update', _meta: { 'opencode/compaction': { status: 'completed' } } } as never);
  assert.deepEqual(events.filter((e) => e.type === 'compact'), [{ type: 'compact', preTokens: 400_000 }], 'the one that completed, with the context of its start');
});
