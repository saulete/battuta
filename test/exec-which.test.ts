import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, symlink, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { which, whichAll } from '../src/system/exec.ts';

const exe = process.platform === 'win32' ? '.exe' : '';

test('whichAll lists every copy on the PATH in order, once per real file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'battuta-which-'));
  try {
    const a = join(root, 'a'); const b = join(root, 'b'); const c = join(root, 'c');
    await mkdir(a); await mkdir(b); await mkdir(c);
    await writeFile(join(a, `tool${exe}`), '', { mode: 0o755 });
    await writeFile(join(b, `tool${exe}`), '', { mode: 0o755 });
    if (process.platform !== 'win32') await symlink(join(a, 'tool'), join(c, 'tool'));
    const env = { PATH: [a, b, a, c].join(delimiter), PATHEXT: '.EXE;.CMD' };
    assert.deepEqual(await whichAll('tool', env), [join(a, `tool${exe}`), join(b, `tool${exe}`)]);
    assert.equal(await which('tool', env), join(a, `tool${exe}`));
    assert.deepEqual(await whichAll('missing', env), []);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
