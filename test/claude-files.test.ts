import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, appendFile } from 'node:fs/promises';
import { join } from 'node:path';
import { readRegistry, listTranscripts, readTail, findTranscript, readFirstCwd } from '../src/system/claude-files.ts';
import { tempDir } from './helpers.ts';

test('the registry reader takes only <pid>.json files, never the .key files next to them', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const reg = join(dir, 'sessions');
    await mkdir(reg);
    await writeFile(join(reg, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 's-1', cwd: '/w/a', status: 'idle', entrypoint: 'claude-vscode', kind: 'interactive', startedAt: Date.now(), procStart: 'x' }));
    await writeFile(join(reg, '999999.json'), JSON.stringify({ pid: 999999, sessionId: 's-2', cwd: '/w/b', status: 'busy' }));
    await writeFile(join(reg, `${process.pid}.abcdef.key`), 'SECRET-KEY-MATERIAL');
    await writeFile(join(reg, 'notes.json'), '{}');
    // A half-written entry of a process that is gone (a high pid: a low one may be alive on a CI runner).
    await writeFile(join(reg, '999998.json'), 'not json');
    const entries = await readRegistry(dir);
    assert.deepEqual(entries.map((e) => [e.pid, e.sessionId, e.status, e.alive]).sort(), [[999999, 's-2', 'busy', false], [process.pid, 's-1', 'idle', true]].sort());
    assert.ok(!JSON.stringify(entries).includes('SECRET'));
    assert.deepEqual(await readRegistry(join(dir, 'nope')), []);
  } finally { await cleanup(); }
});

test('transcripts are listed per project folder, and found by session id', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const p = join(dir, 'projects', '-w-shop');
    await mkdir(join(p, 'aaaa-1', 'subagents'), { recursive: true });
    await writeFile(join(p, 'aaaa-1.jsonl'), '{"type":"user","cwd":"/w/shop"}\n');
    await writeFile(join(p, 'bbbb-2.jsonl'), '');
    await writeFile(join(p, 'readme.txt'), 'x');
    const list = await listTranscripts(dir);
    assert.deepEqual(list.map((t) => [t.slug, t.sessionId]).sort(), [['-w-shop', 'aaaa-1'], ['-w-shop', 'bbbb-2']]);
    assert.equal((await findTranscript(dir, 'aaaa-1'))?.endsWith('aaaa-1.jsonl'), true);
    assert.equal(await findTranscript(dir, '../etc/passwd'), null);
    assert.equal(await readFirstCwd(join(p, 'aaaa-1.jsonl')), '/w/shop');
  } finally { await cleanup(); }
});

test('readTail reads only the end of a big file and drops the cut first line', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const f = join(dir, 'big.jsonl');
    await writeFile(f, '');
    for (let i = 0; i < 2000; i++) await appendFile(f, JSON.stringify({ i, pad: 'x'.repeat(100) }) + '\n');
    const tail = await readTail(f, 10_000);
    assert.equal(tail.truncated, true);
    const nums = tail.lines.map((l) => JSON.parse(l).i);
    assert.equal(nums.at(-1), 1999);
    assert.ok(nums.length > 50 && nums.length < 100);
    for (let k = 1; k < nums.length; k++) assert.equal(nums[k], nums[k - 1] + 1, 'consecutive, no partial line');
    const all = await readTail(f, 10_000_000);
    assert.equal(all.truncated, false);
    assert.equal(all.lines.length, 2000);
  } finally { await cleanup(); }
});

test('elapsed time from ps is parsed in all its forms', async () => {
  const { parseEtime } = await import('../src/system/process.ts');
  assert.equal(parseEtime('05:07'), 307);
  assert.equal(parseEtime('01:05:07'), 3907);
  assert.equal(parseEtime('2-01:05:07'), 2 * 86400 + 3907);
  assert.equal(parseEtime('nonsense'), null);
});

test('a live pid whose process started after the session registered is a reused pid, not the session', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const reg = join(dir, 'sessions');
    await mkdir(reg);
    await writeFile(join(reg, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'old', startedAt: Date.now() - 365 * 864e5 }));
    const [e] = await readRegistry(dir);
    assert.equal(e!.alive, false, 'our test process started long after: reused');
    await writeFile(join(reg, `${process.pid}.json`), JSON.stringify({ pid: process.pid, sessionId: 'now', startedAt: Date.now() }));
    const [f] = await readRegistry(dir);
    assert.equal(f!.alive, true);
  } finally { await cleanup(); }
});
