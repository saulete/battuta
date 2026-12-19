import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { claimPending, markPending } from '../src/system/first-steps-marker.ts';
import { tempDir } from './helpers.ts';

/** The mark that makes Primeros pasos only once (src/system/first-steps-marker.ts). */

test('many claims at once: exactly one takes the pending mark, on every system', async () => {
  for (let round = 0; round < 20; round++) {
    const { dir, cleanup } = await tempDir();
    try {
      assert.equal(await markPending(dir, join(dir, 'space')), 'made');
      const got = await Promise.all(Array.from({ length: 8 }, () => claimPending(dir)));
      assert.equal(got.filter(Boolean).length, 1, `round ${round}: one claim, not ${got.filter(Boolean).length}`);
      // Taken: a later claim, a restart or a new mark finds nothing to do.
      assert.equal(await claimPending(dir), null);
      assert.equal(await markPending(dir, join(dir, 'space')), 'already');
    } finally { await cleanup(); }
  }
});

test('a pending mark left next to a claimed one (a stop between the two steps) creates nothing again', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await mkdir(join(dir, 'first-steps'), { recursive: true });
    const mark = `${JSON.stringify({ version: 1, space: join(dir, 'space') })}\n`;
    await writeFile(join(dir, 'first-steps', 'claimed.json'), mark);
    await writeFile(join(dir, 'first-steps', 'pending.json'), mark);
    assert.equal(await claimPending(dir), null);
    assert.equal(await markPending(dir, join(dir, 'space')), 'already');
    assert.equal(JSON.parse(await readFile(join(dir, 'first-steps', 'claimed.json'), 'utf8')).version, 1);
  } finally { await cleanup(); }
});
