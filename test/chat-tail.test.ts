import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatTail, TAIL_ITEMS } from '../src/shared/chat-tail.ts';
import type { ChatItem } from '../src/shared/chat.ts';

/**
 * The tail of a chat that Sesiones' control room draws as a tile's lines (issue 189): only what
 * says what the session does (its calls, its words, a message, the end of a turn, what it asks),
 * the newest last, at most a few, every text cut short, so a tile costs under a kilobyte whatever
 * the session wrote. The same for every assistant: it reads Battuta's own chat items.
 */

const long = 'x'.repeat(5000);

test('only what says what the session does, the newest last, at most a few', () => {
  const items: ChatItem[] = [
    { kind: 'notice', id: 'n1', notice: 'info', text: 'aviso' },
    ...Array.from({ length: 20 }, (_, i): ChatItem => ({ kind: 'tool', id: `t${i}`, name: 'Read', input: { file_path: `f${i}.ts` }, running: false, result: { text: 'ok', isError: false } })),
    { kind: 'proposal', id: 'p1', routine: {} as never, status: 'waiting' },
    { kind: 'assistant', id: 'a1', text: 'Hecho.', streaming: false },
    { kind: 'turn', id: 'u1', ok: true, subtype: 'success', costUsd: 0.2, durationMs: 1 },
  ];
  const tail = chatTail(items);
  assert.equal(tail.length, TAIL_ITEMS);
  assert.deepEqual(tail.slice(-2).map((x) => x.kind), ['assistant', 'turn'], 'the newest last');
  assert.ok(!tail.some((x) => x.kind === 'notice' || x.kind === 'proposal'), 'no notices, no proposals');
});

test('a subagent\'s own calls stay out: the call that started it is enough', () => {
  const items: ChatItem[] = [
    { kind: 'tool', id: 'ag', name: 'Agent', input: { description: 'Textos' }, running: true },
    { kind: 'tool', id: 'in', name: 'Read', input: { file_path: 'a.ts' }, running: false, parentToolUseId: 'ag' },
  ];
  assert.deepEqual(chatTail(items).map((x) => x.id), ['ag']);
});

test('every text cut short, inputs too, so a tile stays small', () => {
  const items: ChatItem[] = [
    { kind: 'user', id: 'u', text: long, origin: 'peer', fromName: 'Coordinadora', pending: false },
    { kind: 'assistant', id: 'a', text: long, streaming: true },
    { kind: 'tool', id: 't', name: 'Write', input: { file_path: 'big.md', content: long, list: Array.from({ length: 50 }, () => 'y') }, running: false, result: { text: `${long}\nsecond line`, isError: true } },
  ];
  const tail = chatTail(items);
  assert.ok(JSON.stringify(tail).length < 2000, `small: ${JSON.stringify(tail).length}`);
  const tool = tail.find((x) => x.kind === 'tool') as Extract<ChatItem, { kind: 'tool' }>;
  assert.equal((tool.input as { file_path: string }).file_path, 'big.md', 'short strings as they are');
  assert.equal(tool.result?.isError, true, 'a failure stays a failure');
  assert.doesNotMatch(tool.result!.text, /second line/, 'only the first line of a result');
  const user = tail.find((x) => x.kind === 'user') as Extract<ChatItem, { kind: 'user' }>;
  assert.equal(user.fromName, 'Coordinadora', 'who wrote it stays');
});
