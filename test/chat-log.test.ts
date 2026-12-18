import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, stat, symlink, mkdir, readdir, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ChatLog } from '../src/system/chat-log.ts';
import type { ChatInput } from '../src/shared/chat.ts';
import { tempDir } from './helpers.ts';

/**
 * Battuta's own record of an ACP session's chat: one line per chat entry, in order, in
 * each person's data folder; a line and a file with a size limit; a write that fails never stops the chat.
 */
const ID = '00000000-0000-4000-8000-000000000001';
const user = (text: string): ChatInput => ({ type: 'user', messageId: null, text, origin: 'human', replay: false });
const posix = process.platform !== 'win32';

async function withLog(f: (log: ChatLog, dir: string, errors: unknown[]) => Promise<void>, o: Partial<ConstructorParameters<typeof ChatLog>[0]> = {}) {
  const t = await tempDir();
  const errors: unknown[] = [];
  try {
    const log = new ChatLog({ dir: join(t.dir, 'chats'), onError: (e) => errors.push(e), ...o });
    await f(log, join(t.dir, 'chats'), errors);
  } finally { await t.cleanup(); }
}

test('entries are kept in order and read back as they came, with when', async () => {
  await withLog(async (log) => {
    assert.equal(await log.read(ID), null, 'none yet');
    for (let i = 0; i < 50; i++) log.append(ID, 1000 + i, user(`m${i}`));
    const r = (await log.read(ID))!;
    assert.deepEqual(r.entries.map((x) => (x.e as { text: string }).text), Array.from({ length: 50 }, (_, i) => `m${i}`));
    assert.equal(r.lastAt, 1049);
    assert.equal(r.cut, false);
  });
});

test('two sessions at once never mix, and each keeps its order', async () => {
  await withLog(async (log) => {
    const other = '00000000-0000-4000-8000-000000000002';
    for (let i = 0; i < 30; i++) { log.append(ID, i, user(`a${i}`)); log.append(other, i, user(`b${i}`)); }
    assert.deepEqual((await log.read(ID))!.entries.map((x) => (x.e as { text: string }).text), Array.from({ length: 30 }, (_, i) => `a${i}`));
    assert.deepEqual((await log.read(other))!.entries.map((x) => (x.e as { text: string }).text), Array.from({ length: 30 }, (_, i) => `b${i}`));
  });
});

test('a line cut short by a power cut is skipped, the rest is read', async () => {
  await withLog(async (log, dir) => {
    log.append(ID, 1, user('uno'));
    await log.flush();
    await appendFile(join(dir, `${ID}.jsonl`), '{"v":1,"at":2,"e":{"type":"us');
    log.append(ID, 3, user('tres'));
    const r = (await log.read(ID))!;
    assert.deepEqual(r.entries.map((x) => (x.e as { text: string }).text), ['uno', 'tres']);
  });
});

test('a line over its limit keeps its shape with long texts cut, and says so', async () => {
  await withLog(async (log) => {
    const big: ChatInput = { type: 'tool-update', toolUseId: 't1', input: { content: 'x'.repeat(50_000) }, toolCall: { kind: 'edit', title: 'Edit a.txt', locations: [{ path: '/w/a.txt' }], content: [{ type: 'diff', path: '/w/a.txt', oldText: 'a'.repeat(40_000), newText: 'b'.repeat(40_000) }] } };
    log.append(ID, 1, big);
    const r = (await log.read(ID))!;
    const e = r.entries[0]!;
    assert.equal(e.cut, true);
    assert.ok(JSON.stringify(e).length <= 16_000);
    assert.equal((e.e as Extract<ChatInput, { type: 'tool-update' }>).toolCall?.title, 'Edit a.txt', 'what the card needs stays');
  }, { maxLine: 16_000 });
});

test('a file over its limit keeps its last part, whole lines, and says it was cut; nothing added meanwhile is lost', async () => {
  await withLog(async (log, dir) => {
    for (let i = 0; i < 400; i++) log.append(ID, i, user(`m${i} ${'y'.repeat(200)}`));
    const r = (await log.read(ID))!;
    const size = (await stat(join(dir, `${ID}.jsonl`))).size;
    assert.ok(size <= 40_000, `kept under its limit (${size})`);
    assert.equal(r.cut, true, 'the chat can say it shows only the last part');
    const texts = r.entries.map((x) => (x.e as { text: string }).text.split(' ')[0]);
    assert.equal(texts.at(-1), 'm399', 'the newest is always there');
    const n = texts.map((x) => Number(x!.slice(1)));
    assert.ok(n.every((x, i) => i === 0 || x === n[i - 1]! + 1), 'a run with no gap: nothing lost in the cut');
    assert.ok(!(await readdir(dir)).some((f) => f.endsWith('.tmp')), 'the cut was written aside and renamed');
  }, { maxFile: 40_000, keep: 20_000 });
});

test('a write that fails is told and the chat goes on; the next ones are kept', async () => {
  await withLog(async (log, dir, errors) => {
    await mkdir(dir, { recursive: true });
    // Its place taken by a folder: appending fails.
    await mkdir(join(dir, `${ID}.jsonl`));
    const started = Date.now();
    log.append(ID, 1, user('uno'));
    assert.ok(Date.now() - started < 50, 'append never waits for the disk');
    await log.flush();
    assert.equal(errors.length, 1);
    const other = '00000000-0000-4000-8000-000000000003';
    log.append(other, 2, user('dos'));
    assert.equal((await log.read(other))!.entries.length, 1, 'another session still writes');
  });
});

test('only a session id names a file; a link in its place is never followed', async () => {
  await withLog(async (log, dir, errors) => {
    log.append('../../etc/passwd', 1, user('x'));
    await log.flush();
    assert.equal(errors.length, 1);
    assert.equal(await log.read('../x'), null);
    if (!posix) return;
    const target = join(dir, '..', 'elsewhere.txt');
    await writeFile(target, 'keep');
    await mkdir(dir, { recursive: true });
    await symlink(target, join(dir, `${ID}.jsonl`));
    log.append(ID, 1, user('uno'));
    await log.flush();
    assert.equal(await readFile(target, 'utf8'), 'keep', 'nothing written through the link');
    assert.equal(await log.read(ID), null, 'and nothing read through it');
  });
});

test('the file is its owner\'s alone, and so is the folder', { skip: !posix }, async () => {
  await withLog(async (log, dir) => {
    log.append(ID, 1, user('uno'));
    await log.flush();
    assert.equal((await stat(join(dir, `${ID}.jsonl`))).mode & 0o777, 0o600);
    assert.equal((await stat(dir)).mode & 0o777, 0o700);
  });
});

test('removing waits for what was queued; pruning takes the files of sessions no longer there and says how many', async () => {
  await withLog(async (log, dir) => {
    const gone = '00000000-0000-4000-8000-000000000009';
    log.append(ID, 1, user('uno'));
    log.append(gone, 1, user('x'));
    log.remove(ID);
    await log.flush();
    assert.equal(await log.read(ID), null);
    await writeFile(join(dir, 'notes.txt'), 'not ours');
    assert.equal(await log.prune(() => false), 1);
    assert.deepEqual((await readdir(dir)).sort(), ['notes.txt'], 'only its own files');
  });
});

test('two people: each one\'s record in their own folder', async () => {
  const t = await tempDir();
  try {
    const ana = new ChatLog({ dir: join(t.dir, 'ana', 'chats') });
    const bea = new ChatLog({ dir: join(t.dir, 'bea', 'chats') });
    ana.append(ID, 1, user('de ana'));
    await ana.flush();
    assert.equal(await bea.read(ID), null);
  } finally { await t.cleanup(); }
});

test('a record of very many short lines is read whole (no limit of the call stack)', async () => {
  await withLog(async (log, dir) => {
    await mkdir(dir, { recursive: true });
    const line = (i: number) => `{"v":1,"at":${i},"e":{"type":"notice","text":"n"}}\n`;
    await writeFile(join(dir, `${ID}.jsonl`), Array.from({ length: 200_000 }, (_, i) => line(i)).join(''));
    const r = (await log.read(ID))!;
    assert.equal(r.entries.length, 200_000);
    assert.equal(r.lastAt, 199_999);
  });
});

test('pruning also takes what a cut left aside, and counts only what it removed', async () => {
  await withLog(async (log, dir) => {
    await mkdir(dir, { recursive: true });
    const gone = '00000000-0000-4000-8000-00000000000a';
    await writeFile(join(dir, `.${gone}.jsonl.abc123.tmp`), 'half a cut');
    await writeFile(join(dir, `.${ID}.jsonl.def456.tmp`), 'of a session still here');
    await writeFile(join(dir, `${gone}.jsonl`), '{"v":1,"at":1,"e":{"type":"notice","text":"x"}}\n');
    assert.equal(await log.prune((id) => id === ID), 1, 'one record went (what was aside is not counted)');
    assert.deepEqual(await readdir(dir), [`.${ID}.jsonl.def456.tmp`]);
  });
});
