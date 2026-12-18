import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { CalendarTokenStore } from '../src/system/calendar-token.ts';
import { tempDir } from './helpers.ts';

/**
 * The link's store: the file keeps only a hash, one link at a time, and
 * a revoke racing an issue can never leave a live link behind.
 */

test('issue and revoke at once end with no live link, whichever settles first', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    for (let i = 0; i < 5; i++) {
      const s = new CalendarTokenStore(dir);
      const issuing = s.issue(i);
      const revoking = s.revoke();
      const [{ token }] = await Promise.all([issuing, revoking]);
      assert.equal(await s.verify(token), false, `no live link, try ${i}`);
      assert.deepEqual(await readdir(dir), [], `no file left, try ${i}`);
      assert.equal(await s.view(), null, `the dialog sees no link, try ${i}`);
    }
    // The reviewer's repro: the issue is not awaited before the revoke.
    const s = new CalendarTokenStore(dir);
    const issuing = s.issue(1);
    await s.revoke();
    const { token } = await issuing;
    assert.equal(await s.verify(token), false);
    assert.equal(await s.view(), null, 'the token is not left in memory either');
  } finally {
    await cleanup();
  }
});

test('revoke then issue at once: the new link is the one that lives, and only one file is left', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const s = new CalendarTokenStore(dir);
    const old = await s.issue(1);
    const revoking = s.revoke();
    const issuing = s.issue(2);
    const [, made] = await Promise.all([revoking, issuing]);
    assert.equal(await s.verify(made.token), true);
    assert.equal(await s.verify(old.token), false);
    assert.deepEqual(await readdir(dir), ['calendar-token.json'], 'one file, no temporary leftovers');
    assert.deepEqual(await s.view(), { token: made.token, createdAt: 2 });
  } finally {
    await cleanup();
  }
});

test('the hash is read once and then kept in memory: a wrong token costs no disk read', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const made = await new CalendarTokenStore(dir).issue(1);
    // As after a restart: a fresh store knows nothing yet.
    const s = new CalendarTokenStore(dir);
    const fsp = (await import('node:fs/promises')).default;
    const { syncBuiltinESMExports } = await import('node:module');
    const real = fsp.readFile;
    let reads = 0;
    try {
      fsp.readFile = (async (...args: Parameters<typeof real>) => { reads += 1; return real(...args); }) as typeof real;
      syncBuiltinESMExports();
      assert.equal(await s.verify(made.token), true);
      assert.equal(reads, 1, 'the first look reads the file once');
      assert.equal(await s.verify(made.token), true);
      assert.equal(await s.verify('not-the-token'), false);
      assert.deepEqual(await s.view(), { token: null, createdAt: 1 });
      assert.equal(reads, 1, 'a good token, a wrong one and the dialog read nothing more');
      // Issuing a new one seeds the memory with the hash it wrote; revoking leaves none.
      const again = await s.issue(2);
      assert.equal(await s.verify(again.token), true);
      assert.equal(reads, 1);
      await s.revoke();
      assert.equal(await s.verify(again.token), false);
      assert.equal(await s.view(), null);
      assert.equal(reads, 1);
    } finally {
      fsp.readFile = real;
      syncBuiltinESMExports();
    }
  } finally {
    await cleanup();
  }
});

test('a broken token file is kept aside and the link is «none»', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    await writeFile(join(dir, 'calendar-token.json'), '{not json');
    const s = new CalendarTokenStore(dir);
    assert.equal(await s.view(), null);
    assert.equal(await s.verify('whatever'), false);
    const kept = (await readdir(dir)).find((n) => n.startsWith('calendar-token.json.broken-'));
    assert.ok(kept, 'the broken file is kept for inspection');
    assert.equal(await readFile(join(dir, kept), 'utf8'), '{not json');
    // A new link works as if the broken one had never been there.
    const made = await s.issue(3);
    assert.equal(await s.verify(made.token), true);
  } finally {
    await cleanup();
  }
});
