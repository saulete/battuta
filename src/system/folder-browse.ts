import { lstat, opendir, realpath, stat } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { forbiddenPlace, type ForbiddenRoots } from './changed-files.ts';
import { systemFolder, type SystemFolderOpts } from './system-folders.ts';
import { isDenied } from './fsinfo.ts';
import type { FolderListingView } from '../shared/api.ts';

/**
 * The folder browser of «Carpeta de este equipo» (spec 6): the folders of one folder of this
 * computer, by name. Only names: folders, and the plain files of it when the picker takes one
 * (`files`); files are never opened nor read (a repository is told by an entry called `.git` being
 * there, never by reading it). Forbidden places (spec 6) are never listed nor entered, checked as
 * everywhere else (forbiddenPlace: spelling, real path, case, identity).
 */
export type BrowseCode = 'bad-folder' | 'forbidden';

export class BrowseError extends Error {
  readonly code: BrowseCode;
  constructor(code: BrowseCode) { super(code); this.code = code; }
}

export interface BrowseOptions {
  /** The folder asked for; null or empty: `start`. */
  path: string | null;
  /** Where it starts when no path is given: the projects folder (or its nearest existing parent). */
  start: string;
  /** Where it starts when `start` cannot be used: the home folder. */
  fallback: string;
  forbidden: ForbiddenRoots;
  /** The projects' folders, to mark the ones that already are one. */
  projects: readonly string[];
  /** Dot folders too (forbidden ones stay out). */
  hidden?: boolean;
  /** Also list the plain files of the folder (their names and sizes), for a picker that takes one: never read. */
  files?: boolean;
  /** At most this many folders are answered (default 500). */
  max?: number;
  /** At most this many names are read from the folder (default 10 000). */
  maxScan?: number;
  /** At most this many links are followed and checked (default 1 000); the rest are left out, with `truncated`. */
  maxLinks?: number;
  platform?: NodeJS.Platform;
  /** A server: its system folders (and whole homes) are not offered as projects. Absent on a desktop. */
  systemFolders?: SystemFolderOpts;
}

export const BROWSE_MAX = 500;
export const BROWSE_SCAN_MAX = 10_000;
/**
 * Links cost more than folders (each one followed: a stat, a realpath and, when allowed, the marks),
 * and a folder can hold thousands of them into a forbidden place, none ever shown: past
 * this many, the rest are left out and the listing says there are more.
 */
export const BROWSE_LINK_MAX = 1_000;
/** How many entries are checked at once (each check is a realpath and a few stats). */
const BATCH = 32;

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const isDir = (p: string) => stat(p).then((s) => s.isDirectory(), () => false);
const there = (p: string) => lstat(p).then(() => true, () => false);
const realOf = (p: string) => realpath(p).catch(() => p);

/** The nearest folder of `p` and its parents that is there, or null. */
async function nearestFolder(p: string): Promise<string | null> {
  for (let cur = resolve(p); ; cur = dirname(cur)) {
    if (await isDir(cur)) return cur;
    if (dirname(cur) === cur) return null;
  }
}

/**
 * A server's system folder, never offered as a project: its spelling and, because a link inside an
 * allowed folder may lead there, its real path too.
 */
const inSystemFolder = async (path: string, o: BrowseOptions): Promise<boolean> => {
  if (!o.systemFolders) return false;
  const opts = { ...o.systemFolders, platform: o.systemFolders.platform ?? o.platform };
  return systemFolder(path, opts) || systemFolder(await realOf(path), opts);
};

/** The folder to list: the one asked for (checked), or where it starts. */
async function target(o: BrowseOptions): Promise<string> {
  if (o.path) {
    if (!isAbsolute(o.path)) throw new BrowseError('bad-folder');
    const abs = resolve(o.path);
    if (await forbiddenPlace(abs, o.forbidden) || await inSystemFolder(abs, o)) throw new BrowseError('forbidden');
    if (!(await isDir(abs))) throw new BrowseError('bad-folder');
    return abs;
  }
  for (const p of [o.start, o.fallback]) {
    if (!p || !isAbsolute(p)) continue;
    const near = await nearestFolder(p);
    if (near && !(await forbiddenPlace(near, o.forbidden)) && !(await inSystemFolder(near, o))) return near;
  }
  throw new BrowseError('bad-folder');
}

/**
 * The listing of one folder. Throws BrowseError: `bad-folder` (not a full path, not there, not a
 * folder) or `forbidden` (in or under a forbidden place, however it is spelt or reached). A folder
 * the system does not let Battuta read (EACCES or EPERM: on a Mac, the Desktop or Documents without
 * permission) is answered with `unreadable`, not an error.
 */
export async function browseFolder(o: BrowseOptions): Promise<FolderListingView> {
  const max = o.max ?? BROWSE_MAX;
  const maxScan = o.maxScan ?? BROWSE_SCAN_MAX;
  const maxLinks = o.maxLinks ?? BROWSE_LINK_MAX;
  const platform = o.platform ?? process.platform;
  const path = await target(o);
  const up = dirname(path);
  const parent = up === path ? null : up;
  const known = new Set<string>([...o.projects.map((p) => resolve(p)), ...(await Promise.all(o.projects.map(realOf)))]);
  const marked = async (p: string) => known.has(p) || known.has(await realOf(p));
  const base = { path, parent, isProject: await marked(path) };

  // The names, at most `maxScan` of them (a folder of a million files is not read whole).
  const names: { name: string; dir: boolean; link: boolean; file: boolean; size?: number }[] = [];
  let scanTruncated = false;
  let read = 0;
  try {
    const d = await opendir(path);
    try {
      for await (const e of d) {
        if (read++ >= maxScan) { scanTruncated = true; break; }
        if (!o.hidden && e.name.startsWith('.')) continue;
        let dir = e.isDirectory(); let link = e.isSymbolicLink();
        // A file system that does not say the type in the listing: asked with lstat (never followed).
        if (!dir && !link && !e.isFile()) { const s = await lstat(join(path, e.name)).catch(() => null); dir = !!s?.isDirectory(); link = !!s?.isSymbolicLink(); }
        if (dir || link) names.push({ name: e.name, dir, link, file: false });
        // A plain file, only when the picker takes one: its name and size, never its contents.
        else if (o.files && e.isFile()) {
          const s = await lstat(join(path, e.name)).catch(() => null);
          if (s?.isFile()) names.push({ name: e.name, dir: false, link: false, file: true, size: s.size });
        }
      }
    } finally {
      // Leaving the loop early closes it already; closing twice throws.
      await d.close().catch(() => {});
    }
  } catch (e) {
    if (isDenied(e)) {
      const code = (e as NodeJS.ErrnoException).code;
      return { ...base, entries: [], truncated: false, unreadable: true, reason: platform === 'darwin' && code === 'EPERM' ? 'mac-privacy' : 'denied' };
    }
    throw new BrowseError('bad-folder');
  }
  // Folders (and links) first, then files, each by name: a folder of many files never hides its subfolders under the cap.
  names.sort((a, b) => Number(a.file) - Number(b.file) || collator.compare(a.name, b.name) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

  const entries: FolderListingView['entries'] = [];
  let truncated = scanTruncated;
  let links = 0;
  const check = async (n: (typeof names)[number]) => {
    // Counted before any wait: the checks of a batch start one after the other.
    if (n.link && links++ >= maxLinks) { truncated = true; return null; }
    const p = join(path, n.name);
    // A link counts only when what it leads to is a folder; then, like any folder, when it is not
    // forbidden by its spelling, its real path or its identity (forbiddenPlace through the link).
    if (n.link && !(await isDir(p))) return null;
    if (await forbiddenPlace(p, o.forbidden) || await inSystemFolder(p, o)) return null;
    if (n.file) return { name: n.name, path: p, kind: 'file' as const, size: n.size ?? 0, isProject: false, isRepo: false };
    const [isProject, isRepo] = await Promise.all([marked(p), there(join(p, '.git'))]);
    return { name: n.name, path: p, kind: 'dir' as const, isProject, isRepo, ...(n.link ? { link: true as const } : {}) };
  };
  // In order, a batch at a time; one more allowed folder past the cap says there are more, and the
  // rest is not checked.
  batches: for (let i = 0; i < names.length; i += BATCH) {
    for (const g of await Promise.all(names.slice(i, i + BATCH).map(check))) {
      if (!g) continue;
      if (entries.length >= max) { truncated = true; break batches; }
      entries.push(g);
    }
  }
  return { ...base, entries, truncated };
}
