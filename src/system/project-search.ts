import { lstat, readdir, realpath } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { foldCase, forbiddenRoots, inside, SKIP_DIRS, underForbidden } from './changed-files.ts';
import { secretName } from './history.ts';
import { isHiddenName, isHiddenPath } from '../shared/hidden-files.ts';
import { hardenedGit, safeDirectoriesChanged } from './git-head.ts';
import { globalExcludesFile, repoOf } from './git-excludes.ts';
import { foldersAreReal } from './no-links.ts';
import { WorkerFailure, WorkerHost } from './worker-host.ts';
import { compile, MAX_REPLACEMENT, QueryError, type SearchOptions, type Spot } from './text-search.ts';
import type { FileHit, ReplaceDone, SearchChunk, Task } from './project-search-worker.ts';

export { QueryError, type SearchOptions, type Spot, type FileHit };

/**
 * «Buscar en el proyecto» (spec 6): text in the files of a panel's folder, and
 * replacing it. What is looked in is what the Files tree shows, less what it hides by default:
 *
 * - Never: `.git` (in any case of its letters), the forbidden places (spec 6, case folded, the
 *   list resolved once per search), names that look like keys (Historial's `secretName`, the common
 *   list), links (never followed: a linked file or folder is not looked in), anything that is not a
 *   plain file, binaries, and files over 2 MB (what the editor opens).
 * - Unless the tree shows them («Ver ocultos e ignorados»): what the shared rule hides
 *   (src/shared/hidden-files.ts) — names that start with a dot anywhere in the path, `node_modules` —
 *   and what git ignores there (.gitignore, the repository's info/exclude and the person's global
 *   excludes file); and, in Battuta's own walk only, the other tools' folders (SKIP_DIRS: `venv`,
 *   `Pods`…). A file git lists in one of those (versioned, not ignored) is searched, as the tree shows it.
 *
 * In a git repository the list comes from `git ls-files --cached --others --exclude-standard`, run
 * as git-head.ts runs git (nothing of the repository is executed: no hooks, fsmonitor, attributes,
 * filters, textconv, system or global config, GIT_* of Battuta's environment; literal paths). git only
 * lists: it never reads a file's content for the search, so no driver can apply. Outside a
 * repository (or showing what is ignored) Battuta walks the folder itself, never following a link.
 * When git will not list a repository (another user's not trusted with safe.directory, a broken
 * one), safe.directory is read again and git asked once more; failing that, Battuta walks it and the
 * answer says so (`note: 'git-refused'`): what git ignores is then searched too.
 *
 * Each file is read and matched in a worker thread (project-search-worker.ts), so a pattern that
 * takes exponential time holds that thread and not the server: a file that takes longer than
 * `fileMs` is left out (and said), the whole search stops at `maxMs`, and it never looks at more
 * than `maxFiles` files or shows more than `maxMatches` matches (`more`).
 */

export const SEARCH_LIMITS = {
  /** Files looked at, at most. */
  maxFiles: 20_000,
  /** Matches shown, at most; past it the answer says there are more. */
  maxMatches: 2_000,
  /** A file bigger than this is not looked in (the editor opens up to 2 MB). */
  maxFileBytes: 2 * 1024 * 1024,
  /** The longest line shown around a match. */
  previewChars: 240,
  /** The whole search, at most. */
  maxMs: 10_000,
  /** One file, at most (a pattern that backtracks without end). */
  fileMs: 2_000,
  /** Entries a walk outside git looks at, and how deep it goes. */
  maxEntries: 200_000,
  maxDepth: 32,
};
export type SearchLimits = typeof SEARCH_LIMITS;

/** At most this many files in one «Reemplazar todos» call (the page sends more calls). */
export const MAX_REPLACE_FILES = 200;
/** Searches running at once in the whole server: each one has its own worker thread. */
export const MAX_RUNNING = 4;

export interface SearchAnswer {
  files: FileHit[];
  /** Files looked at. */
  scanned: number;
  /** More matches than shown (the list stopped at `maxMatches`). */
  more: boolean;
  /** The search did not look at everything: its time ran out, or the files were more than `maxFiles`. */
  partial: boolean;
  /** Files left out because the pattern took too long on them. */
  slow: string[];
  binary: number;
  tooBig: number;
  /** `git-refused`: the folder is in a repository git would not list; Battuta walked it, without knowing what git ignores. */
  note: SearchNote | null;
}
export type SearchNote = 'git-refused';

const workerUrl = new URL('./project-search-worker.ts', import.meta.url);
const newHost = (o: { fileMs: number; maxMs: number }) => new WorkerHost<Task, SearchChunk | ReplaceDone>({
  url: workerUrl, itemTimeoutMs: o.fileMs, taskTimeoutMs: o.maxMs + 1000,
  // A file that fills this ends the worker, not Battuta.
  resourceLimits: { maxOldGenerationSizeMb: 256 },
});

/**
 * `rel` (with «/») has a part that is `.git` in any case, or, unless shown, a part the shared rule hides
 * (a dot name, `node_modules`: src/shared/hidden-files.ts), as the tree hides it. The other tools'
 * folders (SKIP_DIRS: `venv`, `env`, `Pods`…) are only left out of Battuta's own walk; a file of git's
 * list there (a versioned `src/env/production.ts`) is listed, as the tree shows it and git does not ignore it.
 */
const hiddenPart = (rel: string, showHidden: boolean) => rel.split('/').some((p) => foldCase(p) === '.git') || (!showHidden && isHiddenPath(rel));

/**
 * What git lists in the folder (tracked, and new not ignored); `refused` when the folder is in a
 * repository but git would not list it (one of another user not trusted with `safe.directory`, a
 * broken one, git missing or too slow); null outside any repository.
 */
async function gitList(root: string, env: Record<string, string | undefined>, maxMs: number): Promise<string[] | 'refused' | null> {
  const ex = await globalExcludesFile(env);
  const list = () => hardenedGit(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], {
    max: 64 * 1024 * 1024, timeoutMs: Math.max(1000, maxMs), ...(ex ? { config: [['core.excludesFile', ex]] } : {}),
  });
  let r = await list();
  // A repository of another user trusted since Battuta read safe.directory: read again, ask once more (as headEntry).
  if (r.code !== 0 && (await safeDirectoriesChanged())) r = await list();
  if (r.code !== 0) return (await repoOf(root)) ? 'refused' : null;
  // A nested repository comes as «folder/»: its files are not this one's.
  return [...new Set(r.out.toString('utf8').split('\0').filter((p) => p && !p.endsWith('/')))];
}

/** Battuta's own walk of the folder: breadth first, links never followed, `.git` and (unless shown) the tools' folders skipped. */
async function walk(root: string, o: { showHidden: boolean; banned: (abs: string) => boolean; maxEntries: number; maxDepth: number; deadline: number }): Promise<{ files: string[]; partial: boolean }> {
  const files: string[] = [];
  let level = [''];
  let entries = 0;
  let partial = false;
  for (let depth = 0; level.length && depth < o.maxDepth; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (entries >= o.maxEntries || Date.now() > o.deadline) { partial = true; break; }
      const list = await readdir(join(root, dir), { withFileTypes: true }).catch(() => []);
      entries += list.length;
      for (const d of list) {
        const rel = dir ? `${dir}/${d.name}` : d.name;
        if (foldCase(d.name) === '.git' || o.banned(join(root, rel))) continue;
        if (!o.showHidden && isHiddenName(d.name)) continue;
        if (d.isDirectory()) { if (o.showHidden || !SKIP_DIRS.has(d.name)) next.push(rel); }
        else if (d.isFile()) files.push(rel);
      }
    }
    if (partial) break;
    if (depth + 1 >= o.maxDepth && next.length) partial = true;
    level = next.sort();
  }
  return { files, partial };
}

/**
 * The files of a panel's folder as Ficheros shows them, the one list behind its search and «@» in the
 * chat: relative to the folder's real path, sorted, at most `maxFiles` (`partial` then). Never `.git`,
 * a forbidden place, a link or anything but a plain file; until `showHidden`, nothing the shared rule
 * hides (src/shared/hidden-files.ts): dot names, `node_modules` and, in a git repository, what git
 * ignores. `secrets: false` leaves out names that look like keys (the search does: it reads contents).
 */
export async function projectFiles(root: string, o: { forbidden: string[]; showHidden: boolean; env: Record<string, string | undefined>; limits?: Partial<SearchLimits>; deadline?: number; secrets?: boolean }): Promise<{ realRoot: string; files: string[]; partial: boolean; note: SearchNote | null }> {
  const lim = { ...SEARCH_LIMITS, ...o.limits };
  const deadline = o.deadline ?? Date.now() + lim.maxMs;
  const realRoot = await realpath(root);
  const given = resolve(root);
  const f = await forbiddenRoots(o.forbidden);
  // Only the roots that touch this folder: a normal project has none, and nothing is checked per file.
  const [g, r] = [foldCase(given), foldCase(realRoot)];
  const near = { roots: f.roots.filter((x) => inside(x, g) || inside(x, r) || inside(g, x) || inside(r, x)) };
  const banned = (abs: string) => near.roots.length > 0 && (underForbidden(abs, near) || underForbidden(join(given, relative(realRoot, abs)), near));
  const fromGit = o.showHidden ? null : await gitList(realRoot, o.env, deadline - Date.now());
  // git would not list a repository: the walk instead, which does not know what git ignores, and the answer says so.
  const note: SearchNote | null = fromGit === 'refused' ? 'git-refused' : null;
  let listed = fromGit === 'refused' ? null : fromGit;
  let partial = false;
  // git lists nothing (a folder it ignores whole, an empty one): the walk decides.
  if (listed && !listed.length) listed = null;
  if (!listed) {
    const w = await walk(realRoot, { showHidden: o.showHidden, banned, maxEntries: lim.maxEntries, maxDepth: lim.maxDepth, deadline });
    listed = w.files;
    partial = w.partial;
  }
  const allowed = listed
    .filter((rel) => !rel.split('/').some((p) => p === '' || p === '.' || p === '..'))
    .filter((rel) => !hiddenPart(rel, o.showHidden) && (o.secrets !== false || secretName(rel) === null) && !banned(join(realRoot, ...rel.split('/'))))
    .sort();
  if (allowed.length > lim.maxFiles) partial = true;
  return { realRoot, files: allowed.slice(0, lim.maxFiles), partial, note };
}

/** The files a search looks in: Ficheros' list (projectFiles), never a name that looks like a key. */
export const searchable = (root: string, o: { forbidden: string[]; showHidden: boolean; env: Record<string, string | undefined>; home?: string; limits?: Partial<SearchLimits>; deadline?: number }) =>
  projectFiles(root, { forbidden: o.forbidden, showHidden: o.showHidden, env: o.env, ...(o.limits ? { limits: o.limits } : {}), ...(o.deadline !== undefined ? { deadline: o.deadline } : {}), secrets: false });

let running = 0;
export class BusyError extends Error {}
/**
 * One of the MAX_RUNNING places for a worker thread, shared by searches and replaces (each has its
 * own worker of up to 256 MB): taken at once or BusyError. Give it back with the function returned.
 */
function takePlace(): () => void {
  if (running >= MAX_RUNNING) throw new BusyError('busy');
  running++;
  let given = false;
  return () => { if (!given) { given = true; running--; } };
}

/**
 * Searches `query` in the files of `root` (see above). Throws QueryError for a query that is not
 * valid, BusyError when MAX_RUNNING searches and replaces are already going. `signal`: the page went away.
 */
export async function searchProject(root: string, query: string, options: SearchOptions, o: { forbidden: string[]; showHidden: boolean; env: Record<string, string | undefined>; home?: string; limits?: Partial<SearchLimits>; signal?: AbortSignal }): Promise<SearchAnswer> {
  compile(query, options);
  const release = takePlace();
  const lim = { ...SEARCH_LIMITS, ...o.limits };
  const deadline = Date.now() + lim.maxMs;
  const host = newHost(lim);
  const out: SearchAnswer = { files: [], scanned: 0, more: false, partial: false, slow: [], binary: 0, tooBig: 0, note: null };
  // The page went away: one listener for the whole search, not one per chunk.
  const stopped = new Promise<'late'>((r) => {
    if (o.signal?.aborted) r('late');
    else o.signal?.addEventListener('abort', () => r('late'), { once: true });
  });
  try {
    const list = await searchable(root, { ...o, deadline });
    out.partial = list.partial;
    out.note = list.note;
    let i = 0;
    let shown = 0;
    const skip: string[] = [];
    while (i < list.files.length) {
      const left = deadline - Date.now();
      if (left <= 0 || o.signal?.aborted) { out.partial = true; break; }
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<'late'>((r) => { timer = setTimeout(() => r('late'), left); });
      let got: SearchChunk | 'late';
      try {
        got = await Promise.race([host.run({ kind: 'search', root: list.realRoot, files: list.files, from: i, skip, query, options, room: lim.maxMatches - shown, maxFileBytes: lim.maxFileBytes, previewChars: lim.previewChars, budgetMs: 200 }) as Promise<SearchChunk>, late, stopped]);
      } catch (e) {
        // One file the pattern took too long on: left out, and the chunk tried again without it.
        if (e instanceof WorkerFailure && e.kind === 'timeout' && e.item) { out.slow.push(e.item); skip.push(e.item); continue; }
        out.partial = true;
        break;
      } finally { clearTimeout(timer); }
      if (got === 'late') { out.partial = true; break; }
      out.files.push(...got.hits);
      out.binary += got.binary;
      out.tooBig += got.tooBig;
      shown += got.shown;
      i = got.next;
      if (shown >= lim.maxMatches) { out.more = i < list.files.length || got.hits.some((h) => h.count > h.matches.length); break; }
    }
    out.scanned = Math.min(i, list.files.length);
    return out;
  } finally {
    release();
    void host.stop(0).catch(() => {});
  }
}

/** One file of «Reemplazar»: its tag and how many matches the page showed; `only`, the one match to replace. */
export interface ReplaceFile { path: string; etag: string; count: number; only?: Spot }
export type ReplaceOutcome =
  | { path: string; status: 'done'; replaced: number; etag: string }
  | { path: string; status: 'changed' }
  | { path: string; status: 'refused'; why: string }
  | { path: string; status: 'failed'; why: string };

/** What «Reemplazar» needs of Ficheros: read a file as the editor does, and save it as «Guardar» does (with Historial). */
export interface ReplaceIo {
  read(rel: string): Promise<{ text: string | null; etag: string; damaged: boolean; tooBig: boolean; binary: boolean }>;
  save(rel: string, text: string, etag: string): Promise<{ etag: string } | { conflict: true; etag: string }>;
  /** Whether `rel` is reached through a link (the file or a folder on its way): a search never shows one. */
  isLink(rel: string): Promise<boolean>;
}

/**
 * «Reemplazar» and «Reemplazar todos» (spec 6): one file at a time, each read again; one changed
 * since the search (another tag, or other matches than the page showed) is left as it is and said
 * (`changed`), as is one gone; a forbidden place or a name that looks like a key is refused even if
 * the page sends it. Each one is written through `io.save`, the path of «Guardar» (Historial keeps
 * the version there was first), which checks the tag again right before the rename. A file done
 * stays done: nothing is undone if a later one fails.
 */
export async function replaceInFiles(files: ReplaceFile[], query: string, options: SearchOptions, replacement: string, io: ReplaceIo, o: { limits?: Partial<SearchLimits> } = {}): Promise<ReplaceOutcome[]> {
  compile(query, options);
  if (replacement.length > MAX_REPLACEMENT || files.length > MAX_REPLACE_FILES) throw new QueryError('too-many');
  // A place among the searches: each replace has its worker too.
  const release = takePlace();
  const lim = { ...SEARCH_LIMITS, ...o.limits };
  const host = newHost(lim);
  const out: ReplaceOutcome[] = [];
  try {
    for (const f of files) out.push(await replaceOne(f, query, options, replacement, io, host));
    return out;
  } finally {
    release();
    void host.stop(0).catch(() => {});
  }
}

async function replaceOne(f: ReplaceFile, query: string, options: SearchOptions, replacement: string, io: ReplaceIo, host: WorkerHost<Task, SearchChunk | ReplaceDone>): Promise<ReplaceOutcome> {
  const { path } = f;
  if (path.includes('\\') || isAbsolute(path) || path.split('/').some((p) => p === '' || p === '.' || p === '..')) return { path, status: 'refused', why: 'outside' };
  if (path.split('/').some((p) => foldCase(p) === '.git')) return { path, status: 'refused', why: 'forbidden' };
  if (secretName(path) !== null) return { path, status: 'refused', why: 'secret' };
  try {
    if (await io.isLink(path)) return { path, status: 'refused', why: 'link' };
    const now = await io.read(path);
    if (now.etag !== f.etag) return { path, status: 'changed' };
    if (now.text === null) return { path, status: 'refused', why: now.tooBig ? 'too-big' : 'binary' };
    if (now.damaged) return { path, status: 'refused', why: 'damaged' };
    let r: ReplaceDone;
    try {
      r = await host.run({ kind: 'replace', text: now.text, query, options, replacement, ...(f.only ? { only: f.only } : {}) }) as ReplaceDone;
    } catch (e) {
      return { path, status: 'failed', why: e instanceof WorkerFailure && e.kind === 'timeout' ? 'slow' : 'search' };
    }
    // Other matches than the page showed (or the one asked for is not one now): changed meanwhile.
    if (r.spots.length !== f.count || (f.only && r.replaced !== 1)) return { path, status: 'changed' };
    if (!r.replaced) return { path, status: 'changed' };
    const saved = await io.save(path, r.text, f.etag);
    if ('conflict' in saved) return { path, status: 'changed' };
    return { path, status: 'done', replaced: r.replaced, etag: saved.etag };
  } catch (e) {
    const why = e instanceof Error ? e.message : String(e);
    if (why === 'not-found' || (e as NodeJS.ErrnoException).code === 'ENOENT') return { path, status: 'changed' };
    if (['forbidden', 'outside', 'denied'].includes(why)) return { path, status: 'refused', why };
    return { path, status: 'failed', why: /^[a-z-]{1,40}$/.test(why) ? why : 'error' };
  }
}

/**
 * Whether `rel` inside `root` is reached through a symbolic link: the file itself, or a folder on
 * its way (each one asked by lstat, never by comparing spellings, which differ on a Mac for the
 * same folder: «año» decomposed, «Src» for «src»). A missing one is not.
 */
export async function isLinkIn(root: string, rel: string): Promise<boolean> {
  const real = await realpath(root).catch(() => null);
  if (!real) return false;
  const st = await lstat(join(real, ...rel.split('/'))).catch(() => null);
  if (!st) return false;
  return st.isSymbolicLink() || !(await foldersAreReal(real, rel));
}

/** For tests: the searches running now. */
export const runningSearches = () => running;
