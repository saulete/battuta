import { test } from 'node:test';
import assert from 'node:assert/strict';
import { transcriptToEvents, transcriptTitle } from '../src/engine/transcript.ts';
import { applyChat, type ChatItem } from '../src/shared/chat.ts';

const L = (o: Record<string, unknown>) => JSON.stringify(o);
const lines = [
  L({ type: 'queue-operation', operation: 'enqueue' }),
  L({ type: 'attachment', uuid: 'a0', parentUuid: null, attachment: { type: 'hook_success' } }),
  L({ type: 'user', uuid: 'u1', parentUuid: 'a0', isSidechain: false, origin: { kind: 'human' }, message: { role: 'user', content: 'Lista los ficheros' } }),
  L({ type: 'assistant', uuid: 'x1', parentUuid: 'u1', isSidechain: false, message: { id: 'm1', role: 'assistant', content: [{ type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } }] } }),
  L({ type: 'user', uuid: 'u2', parentUuid: 'x1', isSidechain: false, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'a.txt' }] } }),
  L({ type: 'assistant', uuid: 'x2', parentUuid: 'u2', isSidechain: false, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Hay a.txt' }] } }),
  L({ type: 'user', uuid: 'meta', parentUuid: 'x2', isSidechain: false, isMeta: true, message: { role: 'user', content: 'say tick' } }),
  L({ type: 'assistant', uuid: 's1', parentUuid: 'x2', isSidechain: true, message: { id: 'ms', role: 'assistant', content: [{ type: 'text', text: 'sidechain' }] } }),
  L({ type: 'ai-title', aiTitle: 'Listar ficheros' }),
  L({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: 'x2', compactMetadata: { preTokens: 5000 } }),
  '{ broken',
];

test('a transcript becomes the same events the live chat uses', () => {
  const events = transcriptToEvents(lines);
  const items = events.reduce<ChatItem[]>(applyChat, []);
  assert.deepEqual(items.map((i) => i.kind), ['user', 'tool', 'assistant', 'notice']);
  const tool = items[1] as Extract<ChatItem, { kind: 'tool' }>;
  assert.deepEqual([tool.running, tool.result?.text], [false, 'a.txt']);
  assert.equal((items[0] as Extract<ChatItem, { kind: 'user' }>).pending, false);
});

test('the title: the user one wins over Claude Code’s, then the first message', () => {
  assert.equal(transcriptTitle(lines), 'Listar ficheros');
  assert.equal(transcriptTitle([...lines, L({ type: 'custom-title', customTitle: 'Mi nombre' })]), 'Mi nombre');
  assert.equal(transcriptTitle([lines[2]!]), null);
});

test('when the conversation branched, only the active branch is shown', () => {
  const forked = [
    L({ type: 'user', uuid: 'u1', parentUuid: null, isSidechain: false, origin: { kind: 'human' }, message: { role: 'user', content: 'hola' } }),
    L({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', isSidechain: false, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'rama vieja' }] } }),
    L({ type: 'assistant', uuid: 'a2', parentUuid: 'u1', isSidechain: false, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'rama nueva' }] } }),
    L({ type: 'user', uuid: 'u3', parentUuid: 'a2', isSidechain: false, origin: { kind: 'human' }, message: { role: 'user', content: 'sigue' } }),
  ];
  const texts = transcriptToEvents(forked).flatMap((e) => (e.type === 'assistant' ? e.blocks.map((b) => (b.kind === 'text' ? b.text : '')) : e.type === 'user' ? [e.text] : []));
  assert.deepEqual(texts, ['hola', 'rama nueva', 'sigue']);
});

test('attachments and system lines in the middle do not cut the history; a compaction links back', () => {
  const lines = [
    L({ type: 'user', uuid: 'u1', parentUuid: null, isSidechain: false, origin: { kind: 'human' }, message: { role: 'user', content: 'first' } }),
    L({ type: 'assistant', uuid: 'a1', parentUuid: 'u1', isSidechain: false, message: { id: 'm1', role: 'assistant', content: [{ type: 'text', text: 'reply 1' }] } }),
    L({ type: 'attachment', uuid: 'att', parentUuid: 'a1', attachment: { type: 'edited_text_file' } }),
    L({ type: 'system', subtype: 'compact_boundary', uuid: 'c1', parentUuid: null, logicalParentUuid: 'att', compactMetadata: { preTokens: 9000 } }),
    L({ type: 'user', uuid: 'u2', parentUuid: 'c1', isSidechain: false, origin: { kind: 'human' }, message: { role: 'user', content: 'second' } }),
    L({ type: 'assistant', uuid: 'a2', parentUuid: 'u2', isSidechain: false, message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'reply 2' }] } }),
  ];
  const kinds = transcriptToEvents(lines).map((e) => (e.type === 'user' ? `user:${e.text}` : e.type === 'assistant' ? `assistant:${(e.blocks[0] as { text: string }).text}` : e.type));
  assert.deepEqual(kinds, ['user:first', 'assistant:reply 1', 'compact', 'user:second', 'assistant:reply 2']);
});
