import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { projectFolderReal, removeProjectFolder } from '../src/system/project-erase-folder.ts';
import { tempDir } from './helpers.ts';

/**
 * The one check of a project's folder before it is erased for good (docs/spec.md, «Borrar un proyecto
 * para siempre»), here an app's project: only a folder inside the folder its projects live in,
 * as it really is, links resolved; never empty, never that folder itself, never another place. All
 * invented.
 */
const unix = process.platform !== 'win32';

test('only a folder inside the cases\' folder passes, as it really is, also behind a link', { skip: !unix && 'symbolic links' }, async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const base = await realpath(dir);
    const real = join(base, 'disco', 'proyectos');
    await mkdir(join(real, 'Casos', 'caso-1'), { recursive: true });
    await mkdir(join(base, 'fuera'), { recursive: true });
    // The projects folder behind a link, as a person may have it.
    await symlink(real, join(base, 'proyectos'));
    const cases = join(base, 'proyectos', 'Casos');
    assert.equal(await projectFolderReal(cases, join(cases, 'caso-1')), join(real, 'Casos', 'caso-1'), 'the real path, for every owner');
    assert.equal(await projectFolderReal(join(real, 'Casos'), join(cases, 'caso-1')), join(real, 'Casos', 'caso-1'));
    for (const bad of ['', '   ', 'caso-1', cases, join(cases, '..'), join(base, 'fuera'), '/']) assert.equal(await projectFolderReal(cases, bad), null, `«${bad}»`);
    assert.equal(await projectFolderReal('', join(cases, 'caso-1')), null);
    // A case folder that is a link to another place: refused.
    await symlink(join(base, 'fuera'), join(real, 'Casos', 'enlace'));
    assert.equal(await projectFolderReal(cases, join(cases, 'enlace')), null);
    // A case folder that is a link to another case's, inside the cases' folder too: refused, so the
    // other case is never erased by its path.
    await mkdir(join(real, 'Casos', 'caso-b-222222'), { recursive: true });
    await symlink(join(real, 'Casos', 'caso-b-222222'), join(real, 'Casos', 'caso-a-111111'));
    assert.equal(await projectFolderReal(cases, join(cases, 'caso-a-111111')), null);
    assert.equal(await removeProjectFolder(cases, join(cases, 'caso-a-111111')), false);
    // A file in place of the folder: refused.
    await writeFile(join(real, 'Casos', 'fichero'), 'x');
    assert.equal(await projectFolderReal(cases, join(cases, 'fichero')), null);
    // Already gone (a stop after it was removed): its parent resolved, only inside.
    assert.equal(await projectFolderReal(cases, join(cases, 'ya-no-esta')), join(real, 'Casos', 'ya-no-esta'));
    assert.equal(await projectFolderReal(cases, join(base, 'fuera', 'ya-no-esta')), null);
    // Removing: never through the link, never outside.
    await writeFile(join(base, 'fuera', 'queda.txt'), 'x');
    assert.equal(await removeProjectFolder(cases, join(cases, 'enlace')), false);
    assert.equal(await removeProjectFolder(cases, join(cases, 'caso-1')), true);
    await rm(join(real, 'Casos', 'enlace'));
  } finally { await cleanup(); }
});
