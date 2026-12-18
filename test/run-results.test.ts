import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runResults, saidOf } from '../src/core/run-results.ts';
import { tempDir } from './helpers.ts';

const pause = (ms: number) => new Promise((r) => setTimeout(r, ms));
const old = new Date('2026-01-01T00:00:00');

/**
 * Writes a file with a time inside the window. The disk's clock (modification and birth time) can
 * be one tick behind Date.now, so a file written just after `start` could fall before it on Linux:
 * the window is what the test means, not the filesystem's resolution.
 */
async function writeInside(path: string, text: string, start: number): Promise<void> {
  await writeFile(path, text);
  const at = new Date(start + 1);
  await utimes(path, at, at);
}

/** A project with older files, and a run window around what is written inside it. */
async function world() {
  const t = await tempDir();
  const cwd = join(t.dir, 'proyecto');
  await mkdir(join(cwd, 'informes'), { recursive: true });
  await mkdir(join(cwd, '.git'), { recursive: true });
  await writeFile(join(cwd, 'datos.csv'), 'a,b');
  await utimes(join(cwd, 'datos.csv'), old, old);
  // Its change time is now: the window starts a little later.
  await pause(30);
  return { ...t, cwd };
}

test('what a run left: the files that appeared or changed in its window, never .git, hidden or older ones', async () => {
  const w = await world();
  try {
    const start = Date.now();
    await writeInside(join(w.cwd, 'informes', 'informe-2026-11-04.md'), '# Hoy', start);
    await writeFile(join(w.cwd, '.git', 'index'), 'x');
    await writeFile(join(w.cwd, 'informes', '.borrador.md'), 'x');
    await pause(5);
    const end = Date.now();
    const r = await runResults({ cwd: w.cwd, start, end, text: '', slackMs: 5 });
    assert.deepEqual(r.files.map((f) => f.path), ['informes/informe-2026-11-04.md']);
    assert.equal(r.partial, false);
  } finally { await w.cleanup(); }
});

test('named wins over found: a file another program wrote at the same time is left out when the log names its own', async () => {
  const w = await world();
  try {
    const start = Date.now();
    await writeInside(join(w.cwd, 'informes', 'informe-2026-11-04.md'), '# Hoy', start);
    await writeInside(join(w.cwd, 'otro-programa.log.txt'), 'ruido', start);
    await pause(5);
    const end = Date.now();
    // It read datos.csv (named, but older): not something it left.
    const text = 'Leído datos.csv (3 filas)\nEscrito informes/informe-2026-11-04.md';
    const r = await runResults({ cwd: w.cwd, start, end, text, slackMs: 5 });
    assert.deepEqual(r.files.map((f) => f.path), ['informes/informe-2026-11-04.md']);
    // Named but untouched: what was found stays.
    const r2 = await runResults({ cwd: w.cwd, start, end, text: 'Leído datos.csv', slackMs: 5 });
    assert.deepEqual(r2.files.map((f) => f.path).sort(), ['informes/informe-2026-11-04.md', 'otro-programa.log.txt']);
  } finally { await w.cleanup(); }
});

test('a named path is found beyond the walk\'s limits; one outside the run\'s folder is not', async () => {
  const w = await world();
  try {
    await mkdir(join(w.cwd, 'a', 'b', 'c'), { recursive: true });
    const start = Date.now();
    await writeInside(join(w.cwd, 'a', 'b', 'c', 'hondo.md'), 'x', start);
    await writeFile(join(w.dir, 'fuera.md'), 'x');
    await pause(5);
    const end = Date.now();
    const text = `a/b/c/hondo.md\n${join(w.dir, 'fuera.md')}\n../fuera.md`;
    const r = await runResults({ cwd: w.cwd, start, end, text, slackMs: 5, limits: { maxEntries: 20_000, maxMs: 1500, maxDepth: 2 } });
    assert.deepEqual(r.files.map((f) => f.path), ['a/b/c/hondo.md']);
    assert.equal(r.partial, false, 'what it named is all it left: nothing missing');
    // Without names, the walk stops at its limits and says so.
    const r2 = await runResults({ cwd: w.cwd, start, end, text: '', slackMs: 5, limits: { maxEntries: 20_000, maxMs: 1500, maxDepth: 2 } });
    assert.deepEqual(r2.files, []);
    assert.equal(r2.partial, true);
  } finally { await w.cleanup(); }
});

test('a folder that is gone (a run that could not start) leaves nothing', async () => {
  const w = await world();
  try {
    const r = await runResults({ cwd: join(w.dir, 'no-existe'), start: Date.now() - 1000, end: Date.now(), text: 'x.md' });
    assert.deepEqual(r, { files: [], partial: false });
  } finally { await w.cleanup(); }
});

test('what it said: the last lines of a log, short; an empty log says nothing', () => {
  assert.equal(saidOf(['Copiando…', '', '1204 ficheros copiados', 'Escrito informes/informe-2026-11-04.md', '   ']), 'Copiando…\n1204 ficheros copiados\nEscrito informes/informe-2026-11-04.md');
  assert.equal(saidOf(['a', 'b', 'c', 'd']), 'b\nc\nd');
  assert.equal(saidOf([]), undefined);
  assert.equal(saidOf(['  ', '']), undefined);
  assert.ok(saidOf(['x'.repeat(5000)])!.length <= 500);
});

test('nothing from before the run started counts, even within the slack (a worktree\'s checkout, another program a moment before)', async () => {
  const w = await world();
  try {
    await writeFile(join(w.cwd, 'checkout.ts'), 'x');
    await pause(10);
    const start = Date.now();
    await pause(5);
    await writeInside(join(w.cwd, 'nuevo.md'), 'x', start);
    const r = await runResults({ cwd: w.cwd, start, end: Date.now(), text: 'checkout.ts' });
    assert.deepEqual(r.files.map((f) => f.path), ['nuevo.md']);
  } finally { await w.cleanup(); }
});

test('a named path keeps the walk\'s rules: never inside a hidden folder (.git, .claude…), never noise, never a forbidden root', async () => {
  const w = await world();
  try {
    await mkdir(join(w.cwd, '.hidden'), { recursive: true });
    await mkdir(join(w.cwd, 'claude-home'), { recursive: true });
    const start = Date.now();
    await writeFile(join(w.cwd, '.git', 'x.md'), 'x');
    await writeFile(join(w.cwd, '.hidden', 'x.md'), 'x');
    await writeFile(join(w.cwd, 'claude-home', 'settings.json'), '{}');
    await writeFile(join(w.cwd, 'cache.tmp'), 'x');
    await writeInside(join(w.cwd, 'informe.md'), 'x', start);
    await pause(5);
    const end = Date.now();
    const text = '.git/x.md .hidden/x.md claude-home/settings.json cache.tmp';
    const r = await runResults({ cwd: w.cwd, start, end, text, slackMs: 5, forbidden: [join(w.cwd, 'claude-home')] });
    assert.deepEqual(r.files.map((f) => f.path), ['informe.md'], 'none of them is named for real: what was found stays');
    const r2 = await runResults({ cwd: w.cwd, start, end, text: `${text} informe.md`, slackMs: 5, forbidden: [join(w.cwd, 'claude-home')] });
    assert.deepEqual(r2.files.map((f) => f.path), ['informe.md']);
  } finally { await w.cleanup(); }
});

test('the walk keeps out a forbidden root however it is spelt: through a link to the folder, or a forbidden link into it', async () => {
  const w = await world();
  try {
    await mkdir(join(w.cwd, 'claude-home'), { recursive: true });
    await mkdir(join(w.cwd, 'config'), { recursive: true });
    const alias = join(w.dir, 'alias');
    await symlink(w.cwd, alias);
    // A forbidden root that is a link to a folder inside the project (a dotfiles checkout, say).
    const linked = join(w.dir, 'dot-config');
    await symlink(join(w.cwd, 'config'), linked);
    const real = await realpath(w.cwd);
    const start = Date.now();
    await writeInside(join(w.cwd, 'claude-home', 'settings.json'), '{}', start);
    await writeInside(join(w.cwd, 'config', 'token.txt'), 'x', start);
    await writeInside(join(w.cwd, 'informe.md'), 'x', start);
    await pause(5);
    const end = Date.now();
    const look = (cwd: string, forbidden: string[]) => runResults({ cwd, start, end, text: '', slackMs: 5, forbidden }).then((r) => r.files.map((f) => f.path).sort());
    // The folder through a link, the forbidden root spelt real; and the other way round.
    assert.deepEqual(await look(alias, [join(real, 'claude-home'), linked]), ['informe.md']);
    assert.deepEqual(await look(real, [join(alias, 'claude-home'), linked]), ['informe.md']);
    assert.deepEqual(await look(w.cwd, [join(w.cwd, 'claude-home'), linked]), ['informe.md']);
    // Named, the same rules (namedAllowed): the forbidden list is worked out once for the look.
    const named = await runResults({ cwd: alias, start, end, text: 'claude-home/settings.json config/token.txt informe.md', slackMs: 5, forbidden: [join(real, 'claude-home'), linked] });
    assert.deepEqual(named.files.map((f) => f.path), ['informe.md']);
    // Without them, both are found: it is the forbidden list that keeps them out.
    assert.deepEqual(await look(alias, []), ['claude-home/settings.json', 'config/token.txt', 'informe.md']);
    // A forbidden root that holds the folder keeps out all of it, spelt either way; one elsewhere, nothing.
    assert.deepEqual(await look(alias, [w.dir]), []);
    assert.deepEqual(await look(alias, [await realpath(w.dir)]), []);
    assert.deepEqual(await look(alias, [join(w.dir, 'elsewhere')]), ['claude-home/settings.json', 'config/token.txt', 'informe.md']);
  } finally { await w.cleanup(); }
});
