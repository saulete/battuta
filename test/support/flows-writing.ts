import type { TestContext } from 'node:test';
import { mkdir, mkdtemp, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';

/** The disk of the tests of «Cómo se escribe cada salida» (flows-writing*.test.ts). */

/** A folder of its own, removed after the test. */
export async function temp(t: TestContext): Promise<string> {
  const dir = await realpath(await mkdtemp(join(tmpdir(), 'battuta-writing-')));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** A step's work folder with salida/ holding these files, and the folder the person chose. */
export async function step(t: TestContext) {
  const dir = await temp(t);
  const dest = join(dir, 'elegida');
  await mkdir(dest);
  const w = join(dir, 'w');
  const put = async (files: Record<string, string>) => {
    await rm(join(w, 'salida'), { recursive: true, force: true });
    for (const [rel, body] of Object.entries(files)) {
      await mkdir(join(w, 'salida', ...rel.split('/').slice(0, -1)), { recursive: true });
      await writeFile(join(w, 'salida', ...rel.split('/')), body);
    }
  };
  const trashDir = join(dir, 'papelera');
  await mkdir(trashDir);
  const trash = async (abs: string) => { await rename(abs, join(trashDir, basename(abs))); return true; };
  return { dir, dest, w, put, trashDir, trash };
}
