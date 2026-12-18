import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, stat, writeFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { extractOnlyMember } from '../src/system/single-member.ts';
import { tempDir } from './helpers.ts';
import { tarGzOf, zipOf } from './archive-fixtures.ts';

/**
 * Taking the one executable out of a downloaded archive: only the declared member, exactly its
 * size and sha256, written with execute permission; anything else in the archive refuses it all and
 * leaves nothing behind.
 */
const exe = Buffer.from('#!/bin/sh\necho opencode\n'.repeat(200));
const want = { size: exe.length, sha256: createHash('sha256').update(exe).digest('hex') };

async function run(kind: 'zip' | 'tar.gz', archive: Buffer, w = want, member = 'opencode') {
  const { dir, cleanup } = await tempDir();
  const file = join(dir, `a.${kind}`);
  await writeFile(file, archive);
  const out = join(dir, 'out', 'opencode');
  await import('node:fs/promises').then((f) => f.mkdir(join(dir, 'out')));
  try {
    const r = await extractOnlyMember(file, kind, member, w, out).then(() => null, (e: Error) => e.message);
    const left = await readdir(join(dir, 'out'));
    return { error: r, left, out, data: r ? null : await readFile(out), mode: r ? 0 : (await stat(out)).mode & 0o777 };
  } finally { await cleanup(); }
}

test('a good zip (deflated or stored) and a good tar.gz: the executable, whole, owner-only and executable', async () => {
  for (const [kind, archive] of [['zip', zipOf([{ name: 'opencode', data: exe }])], ['zip', zipOf([{ name: 'opencode', data: exe, method: 0 }])], ['tar.gz', tarGzOf([{ name: 'opencode', data: exe }])]] as const) {
    const r = await run(kind, archive);
    assert.equal(r.error, null, kind);
    assert.ok(r.data!.equals(exe), kind);
    if (process.platform !== 'win32') assert.equal(r.mode, 0o700, kind);
  }
});

test('the executable\'s sha256 or size is not the manifest\'s: refused, nothing left', async () => {
  for (const [kind, archive] of [['zip', zipOf([{ name: 'opencode', data: exe }])], ['tar.gz', tarGzOf([{ name: 'opencode', data: exe }])]] as const) {
    const bad = await run(kind, archive, { ...want, sha256: '0'.repeat(64) });
    assert.match(bad.error!, /sha256/, kind);
    assert.deepEqual(bad.left, [], kind);
    const short = await run(kind, archive, { ...want, size: want.size + 1 });
    assert.match(short.error!, /size/, kind);
    assert.deepEqual(short.left, []);
  }
});

test('anything but the one declared member refuses the archive: an extra one, another name, ../, a link, a folder', async () => {
  const cases: [string, 'zip' | 'tar.gz', Buffer][] = [
    ['extra zip member', 'zip', zipOf([{ name: 'opencode', data: exe }, { name: 'README', data: Buffer.from('x') }])],
    ['extra tar member', 'tar.gz', tarGzOf([{ name: 'opencode', data: exe }, { name: 'README', data: Buffer.from('x') }])],
    ['zip ../', 'zip', zipOf([{ name: '../opencode', data: exe }])],
    ['tar ../', 'tar.gz', tarGzOf([{ name: '../opencode', data: exe }])],
    ['zip in a folder', 'zip', zipOf([{ name: 'bin/opencode', data: exe }])],
    ['zip link', 'zip', zipOf([{ name: 'opencode', data: Buffer.from('/etc/passwd'), mode: 0o120777, method: 0 }])],
    ['tar link', 'tar.gz', tarGzOf([{ name: 'opencode', type: '2' }])],
    ['tar folder', 'tar.gz', tarGzOf([{ name: 'opencode', type: '5' }])],
    ['tar pax header', 'tar.gz', tarGzOf([{ name: 'PaxHeader', type: 'x', data: Buffer.from('30 path=../../evil\n') }, { name: 'opencode', data: exe }])],
    ['tar long name', 'tar.gz', tarGzOf([{ name: '././@LongLink', type: 'L', data: Buffer.from('opencode') }, { name: 'opencode', data: exe }])],
    ['not an archive', 'zip', Buffer.from('hello')],
    ['not gzip', 'tar.gz', Buffer.from('hello')],
    ['empty tar', 'tar.gz', gzipSync(Buffer.alloc(1024))],
  ];
  for (const [what, kind, archive] of cases) {
    const r = await run(kind, archive);
    assert.ok(r.error, `${what}: refused`);
    assert.deepEqual(r.left, [], `${what}: nothing left`);
  }
});

test('more data than the header says, or garbage after the end: refused (no endless inflating)', async () => {
  const lying = await run('tar.gz', tarGzOf([{ name: 'opencode', data: exe }], Buffer.concat([Buffer.alloc(1024), Buffer.from('more')])));
  assert.ok(lying.error);
  // A zip whose entry inflates past its declared size stops at the size.
  const big = Buffer.alloc(want.size * 50, 0x61);
  const bomb = await run('zip', zipOf([{ name: 'opencode', data: big, size: want.size }]));
  assert.ok(bomb.error);
  assert.deepEqual(bomb.left, []);
});

test('an archive that cannot be read (gone, a folder): refused, never a crash nor a wait for ever', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    for (const kind of ['zip', 'tar.gz'] as const) {
      for (const archive of [join(dir, 'gone'), dir]) {
        const out = join(dir, `out-${kind}-${archive === dir ? 'dir' : 'gone'}`);
        await assert.rejects(extractOnlyMember(archive, kind, 'opencode', want, out), `${kind} ${archive}`);
        await assert.rejects(stat(out), 'nothing left');
      }
    }
  } finally { await cleanup(); }
});
