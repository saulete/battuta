import { createHash } from 'node:crypto';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { gitIn } from './git-ops.ts';

/**
 * The commit the page in `web/dist` was built from, and the apps built into it. scripts/build-web.ts
 * writes it next to the bundle, so «Actualizar Battuta» can tell a checkout that moved on (a `git pull`
 * by hand) from the page Battuta hands out, and the start can tell whether the page has the screens of
 * the apps installed now. Imports nothing but Node and git-ops: build-web runs it. The extension is not
 * one the page server hands out (system/static.ts).
 */
export const STAMP_FILE = 'build.stamp';

/** An app whose screens are in the page: the files the build read for it (its manifest too) and their hash. */
export interface BuiltApp {
  id: string;
  /** Its folder, by its real path. */
  folder: string;
  files: string[];
  hash: string;
}

/**
 * An app the build named and left out of the page, with why; and, when it got that far, the files it
 * read of it (its manifest at least) and their hash: while they stay the same, a start does not build
 * the page again for it.
 */
export interface LeftApp {
  folder: string;
  problem: string;
  files?: string[];
  hash?: string;
}

export interface BuildStamp {
  /** HEAD when it was built; null when the folder is not the top of a git checkout. */
  commit: string | null;
  /** Tracked changes in what the page is built from: the page is not any commit. */
  dirty: boolean;
  /** The apps in it; an older stamp has none. */
  apps: BuiltApp[];
  left: LeftApp[];
}

/** What goes into the page: the same paths that make «Actualizar» rebuild it. */
const PAGE_PATHS = ['web', 'scripts', 'src', 'package.json', 'package-lock.json'];

export async function stampOf(root: string): Promise<Pick<BuildStamp, 'commit' | 'dirty'>> {
  const top = await gitIn(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return { commit: null, dirty: false };
  const [a, b] = await Promise.all([realpath(top.out.trim()).catch(() => ''), realpath(root).catch(() => root)]);
  if (!a || a !== b) return { commit: null, dirty: false };
  const head = await gitIn(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  const st = await gitIn(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no', '--', ...PAGE_PATHS]);
  return { commit: head.ok ? head.out.trim() || null : null, dirty: !st.ok || st.out.length > 0 };
}

/** One hash of some files as they are now: a missing one counts as missing. */
export async function hashFiles(files: readonly string[]): Promise<string> {
  const h = createHash('sha256');
  for (const f of [...files].sort()) {
    h.update(f).update('\0');
    h.update(await readFile(f).catch(() => Buffer.from('\0missing\0'))).update('\0');
  }
  return h.digest('hex');
}

export async function writeBuildStamp(root: string, outDir: string, apps: { built: BuiltApp[]; left: LeftApp[] } = { built: [], left: [] }): Promise<BuildStamp> {
  const s: BuildStamp = { ...(await stampOf(root)), apps: apps.built, left: apps.left };
  await writeFile(join(outDir, STAMP_FILE), JSON.stringify(s) + '\n');
  return s;
}

const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string');

/** Null: no stamp (an older page, or one built by hand). */
export async function readBuildStamp(outDir: string): Promise<BuildStamp | null> {
  try {
    const v = JSON.parse(await readFile(join(outDir, STAMP_FILE), 'utf8')) as Partial<Record<keyof BuildStamp, unknown>>;
    const apps = (Array.isArray(v.apps) ? v.apps : []).filter((a): a is BuiltApp => !!a && typeof a.id === 'string' && typeof a.folder === 'string' && typeof a.hash === 'string' && strings(a.files));
    const left = (Array.isArray(v.left) ? v.left : []).filter((a): a is LeftApp => !!a && typeof a.folder === 'string' && typeof a.problem === 'string')
      .map((a) => (strings(a.files) && typeof a.hash === 'string' ? { folder: a.folder, problem: a.problem, files: a.files, hash: a.hash } : { folder: a.folder, problem: a.problem }));
    return { commit: typeof v.commit === 'string' ? v.commit : null, dirty: v.dirty === true, apps, left };
  } catch { return null; }
}

export const NOT_IN_PAGE = 'its screens are not in the page Battuta serves: whoever administers Battuta builds the page again (npm run build:web) and restarts it';
export const CHANGED_SINCE = 'its screens changed since the page was built: whoever administers Battuta builds the page again (npm run build:web) and restarts it';

/**
 * Whether the page in `outDir` has the screens of each app as its folder has them now: a problem by
 * app id for each one it lacks or has old; and whether building it again would change it (`rebuild`):
 * one it lacks or has old, one it has that is no longer installed, or one the build left out whose
 * files changed since. One left out with the same files would be left out again.
 */
export async function pageApps(outDir: string, apps: readonly { id: string; folder: string }[]): Promise<{ problems: Map<string, string>; rebuild: boolean }> {
  const stamp = await readBuildStamp(outDir);
  const problems = new Map<string, string>();
  let rebuild = false;
  for (const a of apps) {
    const left = stamp?.left.find((l) => l.folder === a.folder);
    const built = stamp?.apps.find((b) => b.id === a.id && b.folder === a.folder);
    if (left && !built) {
      problems.set(a.id, `the page was built without it: ${left.problem}. Whoever administers Battuta fixes it, builds the page again (npm run build:web) and restarts it`);
      if (!left.files || !left.hash || (await hashFiles(left.files)) !== left.hash) rebuild = true;
      continue;
    }
    const why = !built ? NOT_IN_PAGE : (await hashFiles(built.files)) !== built.hash ? CHANGED_SINCE : null;
    if (why) { problems.set(a.id, why); rebuild = true; }
  }
  if ((stamp?.apps ?? []).some((b) => !apps.some((a) => a.id === b.id && a.folder === b.folder))) rebuild = true;
  return { problems, rebuild };
}
