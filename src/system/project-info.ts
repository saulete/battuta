import { lstat, readFile, readdir, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { isDirectory } from './fsinfo.ts';

/** A project's default name (spec 6): its package.json name, else the folder name. */
export async function defaultProjectName(path: string): Promise<string> {
  try {
    const pkg = JSON.parse(await readFile(join(path, 'package.json'), 'utf8')) as { name?: unknown };
    if (typeof pkg.name === 'string' && pkg.name.trim()) return pkg.name.trim();
  } catch { /* none */ }
  return basename(path) || path;
}

export const folderExists = isDirectory;

/**
 * The folder's real path when it is there and is a real folder; null otherwise. A link at the path
 * itself is refused, never followed (`lstat`): the parent chosen for a new project (Mi
 * Espacio) must be a folder, not a way into another one.
 */
export async function realFolder(path: string): Promise<string | null> {
  try {
    if (!(await lstat(path)).isDirectory()) return null;
    return await realpath(path);
  } catch {
    return null;
  }
}

/** Something at the path: a file, a folder, a link (even a dangling one). `lstat`: the link itself. */
export async function anythingThere(path: string): Promise<boolean> {
  try { await lstat(path); return true; } catch { return false; }
}

/**
 * Whether the folder is there and has anything in it (hidden ones count): said in the state for Mi
 * Espacio's parent, which the guide uses all the same, without asking. A file, a link or a
 * missing folder is false: what is not a folder is refused later, with its own reason.
 */
export async function folderHasContent(path: string): Promise<boolean> {
  try {
    // A link is not followed (the guide refuses it later): only a real folder is looked into.
    if (!(await lstat(path)).isDirectory()) return false;
    return (await readdir(path)).length > 0;
  } catch { return false; }
}
