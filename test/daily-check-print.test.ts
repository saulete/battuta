import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { commandPrint } from '../src/core/program-code.ts';
import { tempDir } from './helpers.ts';

/**
 * The daily whole check runs as a script routine (AGENTS.md, «Workflow»), which runs only the code the
 * person approved: the print of `commandPrint`, which covers the file its command names, the code of
 * that file's folder and the manifests up to the root (spec 6, «Rutinas»). Its launcher lives alone in
 * `scripts/daily/` and loads only Node's own modules, so a change elsewhere in `scripts/` does not
 * stop the nightly run, while a change to it or to a manifest still asks.
 */

const COMMAND = ['node', 'scripts/daily/daily-check.ts'];

test('the launcher is alone in its folder and loads only Node\'s own modules', async () => {
  assert.deepEqual(await readdir(join(import.meta.dirname, '..', 'scripts', 'daily')), ['daily-check.ts']);
  const text = await readFile(join(import.meta.dirname, '..', 'scripts', 'daily', 'daily-check.ts'), 'utf8');
  // `from '…'`, `import('…')` and an import for its effect alone (`import '…';`).
  const from = [...text.matchAll(/\bfrom\s+['"]([^'"]+)['"]|\bimport\(\s*['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]/g)].map((m) => m[1] ?? m[2] ?? m[3]!);
  assert.ok(from.length > 0);
  assert.deepEqual(from.filter((x) => !x.startsWith('node:')), [], 'nothing of the repository is imported');
  assert.doesNotMatch(text, /\bcreateRequire\b|\brequire\(/, 'nor loaded with require');
});

test('its approved print changes with the launcher or a manifest, never with another file of scripts/', async () => {
  const t = await tempDir();
  try {
    const root = t.dir;
    await mkdir(join(root, 'scripts', 'daily'), { recursive: true });
    await cp(join(import.meta.dirname, '..', 'scripts', 'daily', 'daily-check.ts'), join(root, 'scripts', 'daily', 'daily-check.ts'));
    await writeFile(join(root, 'scripts', 'check.ts'), 'console.log(1);\n');
    await writeFile(join(root, 'package.json'), '{"name":"x"}\n');
    await writeFile(join(root, 'package-lock.json'), '{}\n');
    const print = async () => {
      const p = await commandPrint(COMMAND, { cwd: root, projectPath: root }, [], join(root, '.trash'));
      assert.ok(p.ok, JSON.stringify(p));
      return p.print;
    };
    const first = await print();
    await writeFile(join(root, 'scripts', 'check.ts'), 'console.log(2);\n');
    await writeFile(join(root, 'scripts', 'new-helper.ts'), 'export const x = 1;\n');
    assert.equal(await print(), first, 'another file of scripts/, changed or new: the same approval');
    await writeFile(join(root, 'package.json'), '{"name":"y"}\n');
    const afterManifest = await print();
    assert.notEqual(afterManifest, first, 'a manifest up to the root: asks again');
    await writeFile(join(root, 'scripts', 'daily', 'daily-check.ts'), '// changed\n', { flag: 'a' });
    assert.notEqual(await print(), afterManifest, 'the launcher itself: asks again');
  } finally { await t.cleanup(); }
});
