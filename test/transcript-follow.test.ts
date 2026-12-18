import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { appendFile, mkdir, writeFile } from 'node:fs/promises';
import { transcriptFollower } from '../src/core/transcript-follow.ts';
import { localConversationReader } from '../src/system/local-reader.ts';
import { tempDir } from './helpers.ts';

const ID = '00000000-0000-4000-8000-0000000000aa';
const line = (uuid: string, parent: string | null, at: number, type: 'user' | 'assistant', text: string) => JSON.stringify(type === 'user'
  ? { type, uuid, parentUuid: parent, sessionId: ID, timestamp: new Date(at).toISOString(), message: { role: 'user', content: text } }
  : { type, uuid, parentUuid: parent, sessionId: ID, timestamp: new Date(at).toISOString(), message: { id: `msg_${uuid}`, role: 'assistant', model: 'claude-haiku-5-5', content: [{ type: 'text', text }] } }) + '\n';
const texts = (r: { events: { type: string }[] } | null) => (r?.events ?? []).flatMap((e) => ('text' in e ? [String(e.text)] : 'blocks' in e ? (e.blocks as { text?: string }[]).map((b) => b.text ?? '') : []));

test('following a transcript over 4 MB: what was written since the other process registered, then only what is appended', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const folder = join(dir, 'projects', '-tmp-demo');
    await mkdir(folder, { recursive: true });
    const file = join(folder, `${ID}.jsonl`);
    // 5 MB of older conversation: a window of the last 4 MB slides, a byte offset does not.
    const old = Array.from({ length: 2600 }, (_, i) => line(`old-${i}`, i ? `old-${i - 1}` : null, 1_000 + i, 'assistant', 'x'.repeat(2000))).join('');
    await writeFile(file, old + line('u1', 'old-2599', 50_000, 'user', 'desde el IDE'));
    const follow = transcriptFollower(localConversationReader(dir));
    const first = await follow(ID, { sinceMs: 40_000 });
    assert.deepEqual(texts(first), ['desde el IDE']);
    // Nothing appended: nothing read.
    assert.deepEqual(texts(await follow(ID, { offset: first!.offset })), []);
    // A branch the IDE went back to is just more appended lines.
    await appendFile(file, line('a1', 'old-10', 60_000, 'assistant', 'respuesta en otra rama'));
    const second = await follow(ID, { offset: first!.offset });
    assert.deepEqual(texts(second), ['respuesta en otra rama']);
    // A line still being written waits for its end.
    await appendFile(file, line('u2', 'a1', 61_000, 'user', 'a medias').slice(0, 40));
    const third = await follow(ID, { offset: second!.offset });
    assert.deepEqual(texts(third), []);
    assert.equal(third!.offset, second!.offset);
    // A file that shrank starts over at its end.
    await writeFile(file, line('n1', null, 70_000, 'user', 'nuevo'));
    const fourth = await follow(ID, { offset: third!.offset });
    assert.deepEqual(texts(fourth), []);
    assert.ok(fourth!.offset < third!.offset);
    // An unknown session: nothing.
    assert.equal(await follow('00000000-0000-4000-8000-0000000000bb', { sinceMs: 0 }), null);
  } finally { await cleanup(); }
});
