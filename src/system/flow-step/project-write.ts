import { createHash, randomBytes } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * Writing what a step left into the project (plan of Flujos, §2, «Lo que sale»): the disk side. The
 * folder is walked again part by part when writing, never through a link, and made where missing; a
 * file goes in under a temporary name and then takes its place in one step, never over a file unless
 * told it may (the rules of whose a file is are the core's, core/flows/code-step.ts).
 */

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;

/**
 * `root/parts…` as a real folder: each part a folder (made if missing), never a link nor a file.
 * Throws when one is not, naming only the part of the project.
 */
export async function projectFolder(root: string, parts: string[]): Promise<string> {
  let dir = root;
  for (const p of parts) {
    dir = join(dir, p);
    const st = await lstat(dir).catch((e) => { if (code(e) === 'ENOENT') return null; throw e; });
    if (!st) {
      await mkdir(dir).catch((e) => { if (code(e) !== 'EEXIST') throw e; });
      const again = await lstat(dir);
      if (!again.isDirectory() || again.isSymbolicLink()) throw new Error(`«${parts.join('/')}» is not a folder`);
      continue;
    }
    if (st.isSymbolicLink()) throw new Error(`«${parts.join('/')}» goes through a link`);
    if (!st.isDirectory()) throw new Error(`«${parts.join('/')}» is not a folder`);
  }
  return dir;
}

/** What is at `path` now: nothing, something that is not a plain file, or a file with its sha256. */
export async function presentFile(path: string): Promise<{ kind: 'none' } | { kind: 'other' } | { kind: 'file'; sha256: string }> {
  const st = await lstat(path).catch((e) => { if (code(e) === 'ENOENT') return null; throw e; });
  if (!st) return { kind: 'none' };
  if (!st.isFile()) return { kind: 'other' };
  return { kind: 'file', sha256: createHash('sha256').update(await readFile(path)).digest('hex') };
}

/**
 * What is at `path` now, with its bytes when it is a plain file of at most `max` bytes (`big` past
 * it): the version there is, to keep it before writing over it. Never through a link.
 */
export async function presentBytes(path: string, max: number): Promise<{ kind: 'none' } | { kind: 'other' } | { kind: 'big' } | { kind: 'file'; sha256: string; bytes: Buffer }> {
  const st = await lstat(path).catch((e) => { if (code(e) === 'ENOENT') return null; throw e; });
  if (!st) return { kind: 'none' };
  if (!st.isFile()) return { kind: 'other' };
  if (st.size > max) return { kind: 'big' };
  const bytes = await readFile(path, { flag: constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) });
  if (bytes.length > max) return { kind: 'big' };
  return { kind: 'file', sha256: createHash('sha256').update(bytes).digest('hex'), bytes };
}

/**
 * `bytes` as `dir/name`: written under a temporary name first, then put in its place in one step.
 * `replace: false` never takes the place of a file that appeared meanwhile (a hard link that fails if
 * the name exists, or an exclusive copy where the disk has no links).
 */
export async function placeFile(dir: string, name: string, bytes: Buffer, replace: boolean): Promise<void> {
  const temp = join(dir, `.battuta-${randomBytes(6).toString('hex')}.part`);
  await writeFile(temp, bytes, { flag: 'wx', mode: 0o644 });
  const dest = join(dir, name);
  try {
    if (replace) { await rename(temp, dest); return; }
    try { await link(temp, dest); } catch (e) {
      if (code(e) === 'EEXIST') throw new Error(`«${name}» appeared while it was being written`);
      await copyFile(temp, dest, constants.COPYFILE_EXCL);
    }
  } finally { await rm(temp, { force: true }); }
}

/** A plain file removed, never through a link put in its place (the caller read it by its real path just before). */
export async function removeFile(path: string): Promise<void> {
  const st = await lstat(path);
  if (!st.isFile()) throw new Error('not a plain file any more');
  await rm(path);
}
