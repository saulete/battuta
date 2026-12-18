import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { foldCase, realSpelling, realSpellingNative, realSpellingNow } from './fsinfo.ts';

export { foldCase };

/** A time span in ms (Date.now() clock), inclusive. */
export type Span = [number, number];
export interface Changed { abs: string; at: number }
export interface ScanLimits { maxEntries: number; maxMs: number; maxDepth: number }

/** Folders never walked: tools' own stores, caches and every hidden folder (.git, .venv, .cache…). */
export const SKIP_DIRS = new Set(['node_modules', '__pycache__', 'venv', 'env', 'site-packages', 'bower_components', 'Pods', 'DerivedData']);
/** Files that are noise, never a result: system litter, editor swaps, lock and placeholder files. */
export const SKIP_FILE = /^(\.DS_Store|Thumbs\.db|desktop\.ini|~\$.*|.*\.(pyc|pyo|swp|swo|tmp|battuta-tmp|icloud|crdownload|part|lock))$|^\./i;

/**
 * When a file appeared or changed, for the walk: the later of its modification and birth times.
 * The change time (ctime) is left out on purpose: reading a cloud placeholder (OneDrive, iCloud)
 * downloads it and moves its ctime, and sync clients set attributes; a script that reads fifty
 * synced files would list them all. The price: what keeps an old modification time (`cp -p`,
 * `unzip`) is found only when its path is named (namedFileTime).
 */
const timeOf = (st: { mtimeMs: number; birthtimeMs: number }) => Math.max(st.mtimeMs, st.birthtimeMs || 0);

/** Within one of the spans, with `slackMs` either side (FAT and HFS+ round times to 1–2 s). */
export const inSpans = (t: number, spans: Span[], slackMs: number) => spans.some(([a, b]) => t >= a - slackMs && t <= b + slackMs);

/** `child` is `parent` or inside it; a name that only starts with two dots (`..env`) is inside. */
export const inside = (child: string, parent: string) => { const r = relative(parent, child); return r === '' || (r !== '..' && !r.startsWith('..' + sep) && !isAbsolute(r)); };

/** The forbidden roots of one look, each as given and with its links resolved, case folded (forbiddenRoots). */
export interface ForbiddenRoots {
  readonly roots: readonly string[];
  /**
   * The identity (device and inode) of each root that exists, and of any path, both worked out once
   * per look (forbiddenPlace): what no spelling of a path can hide.
   */
  readonly ids?: () => Promise<ReadonlySet<string>>;
  readonly idOf?: (abs: string) => Promise<string | null>;
}

/**
 * macOS reaches the data volume also through /System/Volumes/Data, and realpath does not undo that
 * firmlink: each root counts in both spellings there, so every check that
 * compares paths (the Files panel's too) sees the home folder through `/System/Volumes/Data` as the home folder.
 */
const DATA_VOLUME = '/System/Volumes/Data';
export const firmlinked = (p: string, platform: string = process.platform): string[] => {
  if (platform !== 'darwin') return [p];
  if (p === DATA_VOLUME || p.startsWith(DATA_VOLUME + '/')) return [p, p.slice(DATA_VOLUME.length) || '/'];
  return [p, DATA_VOLUME + p];
};

/** A path's identity, `dev:ino` through its links (bigint: NTFS file ids do not fit a double), or null when it is not there. */
const identityOf = (p: string) => stat(p, { bigint: true }).then((s) => `${s.dev}:${s.ino}`, () => null);

/**
 * The forbidden roots, worked out once per look, not once per path: each one as given
 * (resolved) and as it really is (realSpelling: its nearest existing ancestor through its links,
 * so a `~/.ssh` not made yet under a home reached by a link still counts), case folded, and on
 * macOS also through the data volume's firmlink. A path is forbidden when it, or its real spelling,
 * is inside any of them (underForbidden). Their identities are read only when forbiddenPlace asks.
 */
export async function forbiddenRoots(list: string[], platform: string = process.platform): Promise<ForbiddenRoots> {
  let ids: Promise<ReadonlySet<string>> | null = null;
  return withIds(spellingsOf(list, platform), () => (ids ??= rootIdentities(list).then(present)));
}

/**
 * Each root as given and as it really is, case folded, on macOS also through the firmlink
 * (synchronous: realSpelling). As it really is in both spellings: Node's (realSpelling) and the
 * system's (realSpellingNative), the one forbiddenPlace resolves paths with.
 */
const spellingsOf = (list: string[], platform: string): readonly string[] =>
  [...new Set(list.flatMap((f) => [resolve(f), realSpelling(f), realSpellingNative(f)]).flatMap((p) => firmlinked(p, platform)).map(foldCase))];
/** The identity of each root, in the list's order (null for one that is not there), read in parallel. */
const rootIdentities = (list: string[]) => Promise.all(list.map((f) => identityOf(resolve(f))));
const present = (all: (string | null)[]): ReadonlySet<string> => new Set(all.filter((x): x is string => x !== null));
/** Roots with their identities, and a lookup of paths' identities kept for this look only. */
function withIds(roots: readonly string[], ids: () => Promise<ReadonlySet<string>>): ForbiddenRoots {
  const seen = new Map<string, Promise<string | null>>();
  return { roots, ids, idOf: (abs) => { let id = seen.get(abs); if (!id) { id = identityOf(abs); seen.set(abs, id); } return id; } };
}

/**
 * The forbidden roots of a long-lived checker (a session's every launch): their spellings
 * (realSpelling, synchronous, the costly part) are kept and reused while they still hold. On each
 * call the roots' identities are read again (in parallel, without blocking); if any differs from
 * the kept ones (a root made, removed or swapped) or they are older than `maxAgeMs`, all is worked
 * out again. Each call gives a new lookup for the checked paths: a path's own identity is never
 * kept from one check to the next, so a folder swapped for a link since is seen.
 */
export function forbiddenRootsCache(list: string[], o: { maxAgeMs?: number; now?: () => number; platform?: string } = {}): () => Promise<ForbiddenRoots> {
  const maxAgeMs = o.maxAgeMs ?? 60_000;
  const now = o.now ?? Date.now;
  let kept: { at: number; key: string; roots: readonly string[]; ids: ReadonlySet<string> } | null = null;
  return async () => {
    const all = await rootIdentities(list);
    const key = all.map((x) => x ?? '-').join('|');
    const t = now();
    if (!kept || kept.key !== key || t - kept.at > maxAgeMs) kept = { at: t, key, roots: spellingsOf(list, o.platform ?? process.platform), ids: present(all) };
    const ids = Promise.resolve(kept.ids);
    return withIds(kept.roots, () => ids);
  };
}

/**
 * `abs` (absolute) is one of the roots or inside one, whatever its case (foldCase). Compared as
 * text, the path resolved once: the roots are resolved already, and `inside` (path.relative, which
 * resolves both sides again) for each of the hundreds of roots' spellings was what a folder of
 * thousands of links spent its time on.
 */
export const underForbidden = (abs: string, f: ForbiddenRoots): boolean => {
  const p = foldCase(resolve(abs));
  return f.roots.some((r) => p === r || p.startsWith(r.endsWith(sep) ? r : r + sep));
};

const isForbidden = (paths: string[], f: ForbiddenRoots) => paths.some((p) => underForbidden(p, f));

/**
 * A folder about to become a project, the clone folder or a session's folder: forbidden when
 * it, or its real path (realSpellingNow: through its links, or its nearest existing parent's plus the
 * rest when it is not there yet; resolved without blocking the server), is one of the
 * roots or inside one, whatever its case. Then by
 * identity: the path and each of its existing parents are looked at (stat, through links), and one
 * that is a root is forbidden, however it was reached (a firmlink, a bind mount, a Windows short
 * name). A folder that only holds a forbidden one (the home folder) is not. A check of one
 * moment: what changes between it and the use (a folder swapped for a link) is seen at the next one.
 */
export async function forbiddenPlace(path: string, list: string[] | ForbiddenRoots): Promise<boolean> {
  const f = Array.isArray(list) ? await forbiddenRoots(list) : list;
  const given = resolve(path);
  if (underForbidden(given, f) || underForbidden(await realSpellingNow(given), f)) return true;
  if (!f.ids || !f.idOf) return false;
  const ids = await f.ids();
  if (!ids.size) return false;
  const chain: string[] = [];
  for (let p = given; ; p = dirname(p)) { chain.push(p); if (dirname(p) === p) break; }
  // All at once: one wait for the whole chain, not one per level.
  const idOf = f.idOf;
  return (await Promise.all(chain.map((p) => idOf(p)))).some((id) => id !== null && ids.has(id));
}

/**
 * Any of `paths` forbidden (forbiddenPlace), the roots worked out once for all of them. A list is
 * worked out afresh on each call, so nothing seen by an earlier check (an identity, a link) is
 * reused; tests may pass ForbiddenRoots with identities of their own (a stand-in for a bind mount).
 */
export async function anyForbiddenPlace(paths: string[], list: string[] | ForbiddenRoots): Promise<boolean> {
  const f = Array.isArray(list) ? await forbiddenRoots(list) : list;
  for (const p of new Set(paths)) if (await forbiddenPlace(p, f)) return true;
  return false;
}

/**
 * The files under `root` that changed inside `spans`, walking the folder breadth first
 * with lstat (symlinks are never followed), skipping hidden folders, tools' stores and `forbidden`
 * paths. A big or synced folder stops at the limits: `partial` says the list may miss something.
 * Only metadata is read: a cloud placeholder (OneDrive, iCloud) is never downloaded.
 *
 * Forbidden like namedAllowed: a path counts as spelt and as it really is, against each
 * root as given and through its links. As the walk never follows a link, the real spelling of what
 * it meets is the root's real path plus the same steps: one realpath per look, never one per entry.
 */
export async function changedFiles(root: string, spans: Span[], opts: { limits: ScanLimits; slackMs: number; forbidden?: string[] | ForbiddenRoots; now?: () => number }): Promise<{ files: Changed[]; partial: boolean }> {
  const now = opts.now ?? Date.now;
  const start = now();
  const files: Changed[] = [];
  const top = resolve(root);
  const given = opts.forbidden ?? [];
  const [forbidden, realTop] = await Promise.all([Array.isArray(given) ? forbiddenRoots(given) : given, realpath(top).catch(() => top)]);
  // Only the roots that touch this folder (inside it, or holding it): a normal project has none, and
  // its walk checks nothing per entry (a check per entry doubled a big walk).
  const [topF, realTopF] = [foldCase(top), foldCase(realTop)];
  const near = { roots: forbidden.roots.filter((r) => inside(r, topF) || inside(r, realTopF) || inside(topF, r) || inside(realTopF, r)) };
  const banned = (abs: string) => near.roots.length > 0 && isForbidden([abs, join(realTop, relative(top, abs))], near);
  let entries = 0;
  let partial = false;
  let level: string[] = [top];
  for (let depth = 0; level.length && !partial; depth++) {
    const next: string[] = [];
    for (const dir of level) {
      if (entries >= opts.limits.maxEntries || now() - start > opts.limits.maxMs) { partial = true; break; }
      const list = await readdir(dir, { withFileTypes: true }).catch(() => []);
      entries += list.length;
      const stats = await Promise.all(list.map(async (d) => {
        const abs = join(dir, d.name);
        if (banned(abs)) return null;
        if (d.isDirectory()) {
          if (d.name.startsWith('.') || SKIP_DIRS.has(d.name)) return null;
          if (depth + 1 >= opts.limits.maxDepth) { partial = true; return null; }
          next.push(abs);
          return null;
        }
        if (!d.isFile() || SKIP_FILE.test(d.name)) return null;
        const st = await lstat(abs).catch(() => null);
        return st && st.isFile() ? { abs, at: timeOf(st) } : null;
      }));
      for (const s of stats) if (s && inSpans(s.at, spans, opts.slackMs)) files.push(s);
    }
    level = next;
  }
  return { files, partial };
}

/**
 * The time of a file a command or its output names, when it is a plain file really inside `root`
 * (no symlink on the way leads out). Named, its change time counts too: `cp -p` and `unzip` keep an
 * old modification time, but the ctime of what they write is now.
 */
export async function namedFileTime(abs: string, root: string): Promise<number | null> {
  const st = await lstat(abs).catch(() => null);
  if (!st || !st.isFile()) return null;
  const [real, realRoot] = await Promise.all([realpath(abs).catch(() => null), realpath(root).catch(() => null)]);
  if (!real || !realRoot || !inside(real, realRoot)) return null;
  return Math.max(timeOf(st), st.ctimeMs);
}

/**
 * Whether a path a command or a log names follows the walk's rules: inside `root`,
 * never through a hidden folder (.git, .claude, .venv…), never noise (SKIP_FILE), never under a
 * `forbidden` root (Claude Code's and Battuta's folders, credential stores), also once its symlinks
 * are resolved. `forbidden` comes from forbiddenRoots, once for all the paths of a look.
 */
export async function namedAllowed(abs: string, root: string, forbidden: ForbiddenRoots): Promise<boolean> {
  const rel = relative(root, abs);
  if (!rel || !inside(abs, root) || rel.split(sep).some((c) => c.startsWith('.')) || SKIP_FILE.test(basename(abs))) return false;
  const real = await realpath(abs).catch(() => abs);
  return !isForbidden([abs, real], forbidden);
}

/** Whether these paths still exist (the list greys out what is gone). */
export async function existing(paths: string[]): Promise<boolean[]> {
  return Promise.all(paths.map((p) => lstat(p).then(() => true, () => false)));
}

export const posixRel = (abs: string, root: string) => relative(root, abs).split(sep).join('/');
