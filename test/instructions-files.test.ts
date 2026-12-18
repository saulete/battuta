import { test } from 'node:test';
import assert from 'node:assert/strict';
import { lstat, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Files } from '../src/system/files.ts';
import { readInstructions } from '../src/system/instructions-files.ts';
import { instructionsState } from '../src/shared/instructions.ts';
import { tempDir } from './helpers.ts';

/** A project folder, with Files over it as the panel builds one. */
async function place() {
  const t = await tempDir();
  const root = join(t.dir, 'proyecto');
  await mkdir(root, { recursive: true });
  const files = () => new Files(root, join(t.dir, 'trash'), [join(t.dir, 'prohibido'), join(root, 'privado')]);
  return { ...t, root, files };
}

test('reading the two files: each state, a folder with the name, and links inside and out', async () => {
  const p = await place();
  try {
    const look = async () => readInstructions(p.files());
    let v = await look();
    assert.deepEqual(v.map((f) => [f.name, f.kind]), [['AGENTS.md', 'none'], ['CLAUDE.md', 'none']]);
    assert.equal(instructionsState(v), 'none');

    await writeFile(join(p.root, 'AGENTS.md'), '# Reglas\n');
    v = await look();
    assert.equal(instructionsState(v), 'common');
    assert.equal(v[0]!.text, '# Reglas\n');
    assert.equal(v[0]!.etag, (await p.files().read('AGENTS.md')).etag, 'the same tag Ficheros saves against');

    await writeFile(join(p.root, 'CLAUDE.md'), '  @./AGENTS.md \n');
    v = await look();
    assert.equal(v[1]!.kind, 'imports');
    assert.equal(instructionsState(v), 'linked');

    await writeFile(join(p.root, 'CLAUDE.md'), 'Otras reglas\n');
    assert.equal(instructionsState(await look()), 'both');

    // A link inside the folder: its text is shown.
    await mkdir(join(p.root, 'docs'));
    await writeFile(join(p.root, 'docs', 'reglas.md'), 'enlazadas\n');
    await rm(join(p.root, 'AGENTS.md'));
    await symlink(join('docs', 'reglas.md'), join(p.root, 'AGENTS.md'));
    v = await look();
    assert.equal(instructionsState(v), 'symlink');
    assert.deepEqual([v[0]!.kind, v[0]!.text, v[0]!.unread], ['link', 'enlazadas\n', undefined]);

    // A link that leads out of the folder: never read through.
    const outside = join(p.dir, 'fuera.md');
    await writeFile(outside, 'secreto\n');
    await rm(join(p.root, 'CLAUDE.md'));
    await symlink(outside, join(p.root, 'CLAUDE.md'));
    v = await look();
    assert.deepEqual([v[1]!.kind, v[1]!.text, v[1]!.etag, v[1]!.unread], ['link', null, null, 'outside']);

    // A folder with the name.
    const q = await place();
    try {
      await mkdir(join(q.root, 'CLAUDE.md'));
      await writeFile(join(q.root, 'AGENTS.md'), 'a\n');
      const w = await readInstructions(q.files());
      assert.equal(w[1]!.kind, 'other');
      assert.equal(instructionsState(w), 'common');
    } finally { await q.cleanup(); }
  } finally { await p.cleanup(); }
});

test('a link whose text is not shown says why: outside, to nothing, to a folder, into .git or a forbidden place, not text', async () => {
  const p = await place();
  try {
    const why = async (target: string) => {
      await rm(join(p.root, 'AGENTS.md'), { force: true });
      await symlink(target, join(p.root, 'AGENTS.md'));
      const f = (await readInstructions(p.files()))[0]!;
      assert.equal(f.kind, 'link', target);
      assert.equal(f.text, null, target);
      return f.unread;
    };
    await writeFile(join(p.dir, 'fuera.md'), 'x');
    assert.equal(await why(join(p.dir, 'fuera.md')), 'outside');
    assert.equal(await why(join(p.root, 'nada.md')), 'missing');
    await mkdir(join(p.root, 'carpeta'));
    assert.equal(await why(join(p.root, 'carpeta')), 'folder');
    await mkdir(join(p.root, '.git'));
    await writeFile(join(p.root, '.git', 'config'), 'x');
    assert.equal(await why(join(p.root, '.git', 'config')), 'forbidden');
    await mkdir(join(p.root, 'privado'));
    await writeFile(join(p.root, 'privado', 'clave'), 'x');
    // A forbidden place inside the folder.
    assert.equal(await why(join(p.root, 'privado', 'clave')), 'forbidden');
    await writeFile(join(p.root, 'foto.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]));
    assert.equal(await why(join(p.root, 'foto.png')), 'not-text');
  } finally { await p.cleanup(); }
});

test('«Sustituirlo por una copia»: written aside and renamed over the link; what it pointed to is left as it was', async () => {
  const p = await place();
  try {
    const outside = join(p.dir, 'fuera.md');
    await writeFile(outside, 'de fuera\n');
    await symlink(outside, join(p.root, 'CLAUDE.md'));
    const r = await p.files().replaceLink('CLAUDE.md', '');
    assert.ok(r.etag);
    const st = await lstat(join(p.root, 'CLAUDE.md'));
    assert.equal(st.isSymbolicLink(), false);
    assert.equal(st.isFile(), true);
    assert.equal(await readFile(join(p.root, 'CLAUDE.md'), 'utf8'), '');
    assert.equal(await readFile(outside, 'utf8'), 'de fuera\n', 'the file outside is untouched');

    // A link inside: the copy takes the text, and the file it pointed to stays.
    await writeFile(join(p.root, 'reglas.md'), 'dentro\n');
    await symlink('reglas.md', join(p.root, 'AGENTS.md'));
    await p.files().replaceLink('AGENTS.md', 'dentro\n');
    assert.equal((await lstat(join(p.root, 'AGENTS.md'))).isSymbolicLink(), false);
    assert.equal(await readFile(join(p.root, 'AGENTS.md'), 'utf8'), 'dentro\n');
    assert.equal(await readFile(join(p.root, 'reglas.md'), 'utf8'), 'dentro\n');

    // Not a link (any more): refused, nothing written.
    await assert.rejects(p.files().replaceLink('AGENTS.md', 'x'), /not-a-link/);
    assert.equal(await readFile(join(p.root, 'AGENTS.md'), 'utf8'), 'dentro\n');
    // Only a name at the folder's root.
    await assert.rejects(p.files().replaceLink('docs/AGENTS.md', 'x'), /outside/);
    await assert.rejects(p.files().replaceLink('../AGENTS.md', 'x'), /outside/);
    // Nothing left behind.
    assert.deepEqual((await readdir(p.root)).sort(), ['AGENTS.md', 'CLAUDE.md', 'reglas.md']);
  } finally { await p.cleanup(); }
});
