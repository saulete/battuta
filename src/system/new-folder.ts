import { lstat, mkdir, realpath, rmdir, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, resolve } from 'node:path';
import { anyForbiddenPlace, type ForbiddenRoots } from './changed-files.ts';
import { isFolderName, withSuffix } from '../shared/folder-name.ts';

/**
 * «Nuevo» (spec 6): an empty project folder, exactly one level inside the projects
 * folder (the one «Clonar» uses). Never through a link at the new folder itself, never in or under a
 * forbidden place (spec 6), by spelling and by identity (forbiddenPlace: a bind mount or another
 * way to reach one counts), always with a plain non-recursive `mkdir`: a folder that appears
 * between the look and the create is someone else's and is never taken over.
 */
export type NewFolderCode = 'bad-name' | 'bad-parent' | 'forbidden' | 'exists';

export class NewFolderError extends Error {
  readonly code: NewFolderCode;
  /** For `exists`: the next free name (`slug-2`), and the folder that is there when it is a real one. */
  readonly suggestion: string | null;
  readonly existingPath: string | null;
  constructor(code: NewFolderCode, extra: { suggestion?: string | null; existingPath?: string | null } = {}) {
    super(code);
    this.code = code;
    this.suggestion = extra.suggestion ?? null;
    this.existingPath = extra.existingPath ?? null;
  }
}

export interface NewFolderOptions {
  /** The forbidden places; tests may pass ForbiddenRoots with identities of their own (anyForbiddenPlace). */
  forbidden: string[] | ForbiddenRoots;
  /** Tests only: runs right before each `mkdir`, to plant something there in between. */
  beforeMkdir?: (path: string) => Promise<void>;
}

const code = (e: unknown) => (e as NodeJS.ErrnoException).code;
/** A real folder, not a link to one (lstat: a link is never a directory). */
const isRealDir = async (p: string) => { try { return (await lstat(p)).isDirectory(); } catch { return false; } };

/** The nearest part of `target` that is there (lstat: a link counts as there), and the levels missing below it. */
async function nearestExisting(target: string): Promise<{ existing: string; missing: string[] }> {
  const missing: string[] = [];
  let p = target;
  for (;;) {
    try { await lstat(p); return { existing: p, missing }; } catch (e) {
      if (code(e) !== 'ENOENT') throw new NewFolderError('bad-parent');
    }
    const up = dirname(p);
    if (up === p) throw new NewFolderError('bad-parent');
    missing.unshift(basename(p));
    p = up;
  }
}

/** What the dialog says of the projects folder before anything is made: there, to be made, or not usable. */
export interface ProjectsFolderState {
  exists: boolean;
  refused: 'bad-parent' | 'forbidden' | null;
  /** Where it really is (or will be), through the links above it; null when refused. */
  realDir: string | null;
  /** Its nearest part that is there, resolved: where git is asked who it would sign as. */
  nearest: string | null;
}

export async function projectsFolderState(dir: string, o: NewFolderOptions): Promise<ProjectsFolderState> {
  const no = (refused: 'bad-parent' | 'forbidden'): ProjectsFolderState => ({ exists: false, refused, realDir: null, nearest: null });
  if (!isAbsolute(dir)) return no('bad-parent');
  try {
    const { existing, missing } = await nearestExisting(resolve(dir));
    const real = await realpath(existing);
    if (!(await stat(real)).isDirectory()) return no('bad-parent');
    const result = join(real, ...missing);
    // As given and where it really is (or will be): `real` and each part above it are looked at by identity too.
    if (await anyForbiddenPlace([resolve(dir), result], o.forbidden)) return no('forbidden');
    return { exists: missing.length === 0, refused: null, realDir: result, nearest: real };
  } catch {
    return no('bad-parent');
  }
}

/**
 * The projects folder, made if it is not there yet (a fresh install): only the missing levels of
 * that one path, one at a time, each a plain `mkdir` checked with lstat afterwards (a level that
 * appears as a link meanwhile is refused, never followed). Links above, where it starts, are fine:
 * the nearest existing part goes through realpath. Returns the folder's real path.
 */
export async function ensureProjectsFolder(dir: string, o: NewFolderOptions): Promise<string> {
  if (!isAbsolute(dir)) throw new NewFolderError('bad-parent');
  const given = resolve(dir);
  const { existing, missing } = await nearestExisting(given);
  let cur: string;
  try { cur = await realpath(existing); } catch { throw new NewFolderError('bad-parent'); }
  if (!(await stat(cur).then((s) => s.isDirectory(), () => false))) throw new NewFolderError('bad-parent');
  if (await anyForbiddenPlace([given, join(cur, ...missing)], o.forbidden)) throw new NewFolderError('forbidden');
  // The levels this call made, to take back (empty, newest first) if a check after them fails: a level
  // swapped for a link between two mkdirs would otherwise leave an empty folder where it led.
  const made: string[] = [];
  const fail = async (why: NewFolderCode): Promise<never> => {
    for (const p of made.reverse()) {
      // Only the plain folder this call made: a link put there meanwhile is not ours to remove.
      const st = await lstat(p).catch(() => null);
      if (st?.isDirectory() && !st.isSymbolicLink()) await rmdir(p).catch(() => {});
    }
    throw new NewFolderError(why);
  };
  for (const name of missing) {
    cur = join(cur, name);
    await o.beforeMkdir?.(cur);
    try { await mkdir(cur); made.push(cur); } catch (e) {
      // Made meanwhile by someone else: fine if it is a real folder, checked just below.
      if (code(e) !== 'EEXIST') return fail('bad-parent');
    }
    if (!(await isRealDir(cur))) return fail('bad-parent');
  }
  // Nothing on the way turned into a link: the folder is where it was meant to be.
  if ((await realpath(cur).catch(() => '')) !== cur) return fail('bad-parent');
  if (await anyForbiddenPlace([cur], o.forbidden)) return fail('forbidden');
  return cur;
}

/** The first `slug-n` free in `parent` (nothing there, not even a broken link), from 2. */
export async function nextFreeName(parent: string, slug: string): Promise<string | null> {
  for (let n = 2; n < 1000; n++) {
    const name = withSuffix(slug, n);
    try { await lstat(join(parent, name)); } catch (e) { if (code(e) === 'ENOENT') return name; }
  }
  return null;
}

/**
 * The new folder `folder` (already clean, isFolderName) right inside `parent` (a real path, from
 * ensureProjectsFolder). Exclusive: anything there already, a folder, a file or a link, is
 * `exists`, with the next free name. Returns its path.
 */
export async function makeProjectFolder(parent: string, folder: string, o: NewFolderOptions): Promise<string> {
  if (!isFolderName(folder)) throw new NewFolderError('bad-name');
  const target = join(parent, folder);
  if (dirname(target) !== parent) throw new NewFolderError('bad-name');
  if (await anyForbiddenPlace([target], o.forbidden)) throw new NewFolderError('forbidden');
  await o.beforeMkdir?.(target);
  try { await mkdir(target); } catch (e) {
    if (code(e) === 'EEXIST') {
      throw new NewFolderError('exists', { suggestion: await nextFreeName(parent, folder), existingPath: (await isRealDir(target)) ? target : null });
    }
    throw new NewFolderError('bad-parent');
  }
  // Ours, a real folder, where it was meant to be; if not (the parent swapped for a link meanwhile),
  // the empty folder just made is taken back.
  if (!(await isRealDir(target)) || (await realpath(target).catch(() => '')) !== target) {
    await rmdir(target).catch(() => {});
    throw new NewFolderError('bad-parent');
  }
  return target;
}
