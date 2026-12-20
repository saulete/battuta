import { test } from 'node:test';
import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { readFile, writeFile, readdir, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { readJson, writeJsonAtomic } from '../src/system/store.ts';
import { tempDir } from './helpers.ts';

const Schema = z.object({ version: z.literal(1), count: z.number() });
const fallback = () => ({ version: 1 as const, count: 0 });

test('writes and reads back a validated file', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'a.json');
    await writeJsonAtomic(file, { version: 1, count: 3 });
    assert.deepEqual(await readJson(file, Schema, fallback), { version: 1, count: 3 });
  } finally { await cleanup(); }
});

test('a missing file gives the fallback', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.deepEqual(await readJson(join(dir, 'none.json'), Schema, fallback), fallback());
  } finally { await cleanup(); }
});

test('a broken file that can be neither renamed nor copied aside throws, and stays as it was', { skip: process.platform === 'win32' && 'Windows has no POSIX permission bits: chmod 0555 cannot refuse a folder there' }, async () => {
  const { dir, cleanup } = await tempDir();
  const { chmod } = await import('node:fs/promises');
  try {
    const file = join(dir, 'b.json');
    await writeFile(file, '{ not json');
    await chmod(dir, 0o555);
    try {
      await assert.rejects(readJson(file, Schema, fallback));
    } finally { await chmod(dir, 0o755); }
    assert.equal(await readFile(file, 'utf8'), '{ not json', 'never left for the next save to write over');
    assert.deepEqual((await readdir(dir)).filter((n) => n.includes('broken')), []);
  } finally { await cleanup(); }
});

test('a broken or wrong-version file gives the fallback and is set aside', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'b.json');
    await writeFile(file, '{ not json');
    assert.deepEqual(await readJson(file, Schema, fallback), fallback());
    const names = await readdir(dir);
    assert.ok(names.some((n) => n.startsWith('b.json.broken-')), 'broken copy kept');
    await writeFile(file, JSON.stringify({ version: 2, count: 1 }));
    assert.deepEqual(await readJson(file, Schema, fallback), fallback());
  } finally { await cleanup(); }
});

test('a broken file replaced by a valid one before being set aside is read, not moved aside', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'd.json');
    // Valid JSON, wrong shape: readJson gets past JSON.parse and asks the schema.
    await writeFile(file, JSON.stringify({ version: 1, count: 'not a number' }));
    let calls = 0;
    const racing = {
      safeParse: () => {
        calls++;
        if (calls === 1) {
          // A writer's rename lands between readJson's read and its set-aside.
          writeFileSync(file, JSON.stringify({ version: 1, count: 7 }));
          return { success: false as const };
        }
        return { success: true as const, data: { version: 1, count: 7 } };
      },
    } as unknown as typeof Schema;
    assert.deepEqual(await readJson(file, racing, fallback), { version: 1, count: 7 });
    assert.deepEqual(await readdir(dir), ['d.json'], 'the valid new file was not set aside');
  } finally { await cleanup(); }
});

test('atomic write leaves no temporary files and creates parent folders', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'nested', 'c.json');
    await writeJsonAtomic(file, { version: 1, count: 1 });
    await writeJsonAtomic(file, { version: 1, count: 2 });
    assert.deepEqual(await readdir(join(dir, 'nested')), ['c.json']);
    assert.equal(JSON.parse(await readFile(file, 'utf8')).count, 2);
  } finally { await cleanup(); }
});

test('mode 0600 is applied outside Windows', { skip: process.platform === 'win32' && 'Windows has no POSIX file modes (0600)' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'secret.json');
    await writeJsonAtomic(file, { version: 1, count: 1 }, { mode: 0o600 });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally { await cleanup(); }
});

test('a data file is private by default: 0600 outside Windows', { skip: process.platform === 'win32' && 'Windows has no POSIX file modes (0600)' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'settings.json');
    await writeJsonAtomic(file, { version: 1, count: 1 });
    assert.equal((await stat(file)).mode & 0o777, 0o600);
  } finally { await cleanup(); }
});

test('concurrent writes to one file land in call order', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const file = join(dir, 'order.json');
    await Promise.all(Array.from({ length: 20 }, (_, i) => writeJsonAtomic(file, { version: 1, count: i })));
    assert.equal(JSON.parse(await readFile(file, 'utf8')).count, 19);
    assert.deepEqual(await readdir(dir), ['order.json']);
  } finally { await cleanup(); }
});
