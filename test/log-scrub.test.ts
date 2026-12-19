import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdir, readdir, readFile, stat, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { scrubLogs } from '../src/system/log-scrub.ts';
import { tempDir } from './helpers.ts';

/**
 * Battuta's own logs without the lines that name an erased project's folder or sessions (a project
 * erased for good by its app). Each written whole beside it and renamed over it, never cut in place; a line
 * written while it is read is kept. All invented.
 */
test('the lines naming what was erased go from every log in the folder; a line written meanwhile stays', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const folder = '/w/Casos/caso-abc';
    await writeFile(join(dir, 'app.log'), `start\nsession s-1: cwd ${folder}\nother line\nresume s-1 failed\n`, { mode: 0o600 });
    await writeFile(join(dir, 'cleanup.log'), 'nothing of it\n');
    await writeFile(join(dir, 'notes.txt'), `${folder}\n`);
    await mkdir(join(dir, 'sub'), { recursive: true });
    await writeFile(join(dir, 'sub', 'x.log'), `${folder}\n`);
    let once = true;
    const afterRead = async (file: string) => {
      if (!once || !file.endsWith('app.log')) return;
      once = false;
      // A writer appends in the gap between reading and renaming.
      await appendFile(file, 'written meanwhile\n');
    };
    assert.deepEqual(await scrubLogs(dir, [folder, 's-1'], { afterRead }), []);
    assert.equal(await readFile(join(dir, 'app.log'), 'utf8'), 'start\nother line\nwritten meanwhile\n');
    if (process.platform !== 'win32') assert.equal((await stat(join(dir, 'app.log'))).mode & 0o777, 0o600, 'its mode kept');
    assert.equal(await readFile(join(dir, 'cleanup.log'), 'utf8'), 'nothing of it\n');
    assert.equal(await readFile(join(dir, 'notes.txt'), 'utf8'), `${folder}\n`, 'only logs');
    assert.equal(await readFile(join(dir, 'sub', 'x.log'), 'utf8'), `${folder}\n`, 'only the folder\'s own');
    assert.deepEqual((await readdir(dir)).sort(), ['app.log', 'cleanup.log', 'notes.txt', 'sub'], 'nothing left beside them');
    assert.deepEqual(await scrubLogs(dir, []), []);
    // A log that keeps changing is not rewritten: said as left, and nothing of it is lost.
    await writeFile(join(dir, 'busy.log'), `${folder}\n`);
    assert.deepEqual(await scrubLogs(dir, [folder], { afterRead: (f) => appendFile(f, 'x\n') }), ['battuta:log:busy.log']);
    assert.equal((await readFile(join(dir, 'busy.log'), 'utf8')).startsWith(`${folder}\n`), true);
  } finally { await cleanup(); }
});
