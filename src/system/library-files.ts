import { constants } from 'node:fs';
import { cp, lstat, mkdir, open, readdir, readFile, readlink, realpath, rename, rm, stat, symlink, unlink, writeFile, chmod } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomBytes } from 'node:crypto';
import { realSpelling, realSpellingNative, within, withinFolded } from './fsinfo.ts';

/**
 * The Library's disk: every function receives the folder it works in as data, never a
 * path of its own. Nothing here knows where BATTUTA_HOME or ~/.claude are.
 */

/** Sub-folders of `dir` (a link to a folder counts, as Claude Code follows them), without hidden ones. */
export async function listFolders(dir: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith('.')) continue;
    if (e.isDirectory() || (e.isSymbolicLink() && (await stat(join(dir, e.name)).then((s) => s.isDirectory(), () => false)))) out.push(e.name);
  }
  return out.sort();
}

/** Files of `dir` with that ending, without hidden ones. */
export async function listFilesEnding(dir: string, ending: string): Promise<string[]> {
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
    if (e.name.startsWith('.') || !e.name.endsWith(ending)) continue;
    if (e.isFile() || (e.isSymbolicLink() && (await stat(join(dir, e.name)).then((s) => s.isFile(), () => false)))) out.push(e.name);
  }
  return out.sort();
}

/** A text file, up to `max` bytes (the rest is cut); null when it is not there or not a file. */
export async function readTextCapped(file: string, max: number): Promise<string | null> {
  const fh = await open(file, 'r').catch(() => null);
  if (!fh) return null;
  try {
    if (!(await fh.stat()).isFile()) return null;
    const buf = Buffer.alloc(max);
    const { bytesRead } = await fh.read(buf, 0, max, 0);
    return buf.subarray(0, bytesRead).toString('utf8');
  } finally { await fh.close(); }
}

/**
 * Where a skill folder really is, when it may be read, else `unsafe`; null when
 * it has no SKILL.md. The SKILL.md is never a link nor a hard link; the folder, if it is a link, must
 * end inside its skills folder or one of `allowed` (the person's ~/.claude/skills), or else outside
 * every forbidden root and not around one (a link to the home folder would hold ~/.ssh). A skills
 * folder or an allowed one that is itself a link into (or around) a forbidden root counts for nothing.
 * Run it right before each read or copy: what was safe a moment ago may have been swapped since.
 */
export async function safeSkillFolder(skillsDir: string, name: string, forbidden: string[], allowed: string[] = []): Promise<string | null | 'unsafe'> {
  const base = await safeBase(skillsDir, forbidden);
  if (!base) return 'unsafe';
  const folder = join(skillsDir, name);
  const st = await lstat(join(folder, 'SKILL.md')).catch(() => null);
  if (!st) return null;
  if (st.isSymbolicLink() || st.nlink > 1) return 'unsafe';
  if (!st.isFile()) return null;
  // A linked skill folder: what the link itself names is checked too, not only where the system
  // resolves it (on Windows a directory link may resolve to a path that does not compare as the
  // forbidden one). A link into one of `allowed` is exactly what is expected there.
  const link = await lstat(folder).catch(() => null);
  if (link?.isSymbolicLink()) {
    const target = await readlink(folder).catch(() => null);
    if (target) {
      const named = isAbsolute(target) ? target : resolve(dirname(folder), target);
      // The link's text, its real path and the system's own: on Windows only the last expands a
      // short name, and the allowed folder may come spelt the other way.
      const spellings = [named, realSpelling(named), realSpellingNative(named)];
      let aloud = spellings.some((p) => withinFolded(p, base));
      for (const a of allowed) {
        if (aloud) break;
        const b = await safeBase(a, forbidden);
        if (b && spellings.some((p) => withinFolded(p, b))) aloud = true;
      }
      if (!aloud && nearForbidden(named, forbidden)) return 'unsafe';
    }
  }
  const real = await realpath(folder).catch(() => null);
  if (!real) return null;
  let ok = within(real, base);
  for (const a of allowed) { if (ok) break; const b = await safeBase(a, forbidden); if (b && within(real, b)) ok = true; }
  if (!ok && nearForbidden(real, forbidden)) return 'unsafe';
  const again = await lstat(join(real, 'SKILL.md')).catch(() => null);
  if (!again?.isFile() || again.nlink > 1) return 'unsafe';
  return real;
}

/** Into or around a forbidden root, whatever the case of the letters (as the Files panel). */
const nearForbidden = (real: string, forbidden: string[]) => forbidden.some((f) => withinFolded(real, f) || withinFolded(f, real));

/** A skills folder's real path; null when it is a link into or around a forbidden root (then nothing in it is read). */
export async function safeBase(dir: string, forbidden: string[]): Promise<string | null> {
  const st = await lstat(dir).catch(() => null);
  const real = await realpath(dir).catch(() => dir);
  if (st?.isSymbolicLink() && nearForbidden(real, forbidden)) return null;
  return real;
}

/** The `SKILL.md` of `<skillsDir>/<name>`, read by the rule of `safeSkillFolder`; `unsafe` when refused. */
export async function readSkillText(skillsDir: string, name: string, max: number, forbidden: string[], allowed: string[] = []): Promise<string | null | 'unsafe'> {
  const real = await safeSkillFolder(skillsDir, name, forbidden, allowed);
  return real === null || real === 'unsafe' ? real : readTextCapped(join(real, 'SKILL.md'), max);
}

/**
 * Copies a folder that was just checked, from its real path: plain files and folders only. Links and
 * hard-linked files inside are left out, so nothing reaches the copy from elsewhere.
 */
export async function copyPlainTree(from: string, to: string): Promise<void> {
  await mkdir(to, { recursive: true });
  for (const e of await readdir(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const st = await lstat(src).catch(() => null);
    if (!st || st.isSymbolicLink()) continue;
    if (st.isDirectory()) await copyPlainTree(src, join(to, e.name));
    else if (st.isFile() && st.nlink <= 1) await cp(src, join(to, e.name), { force: true, preserveTimestamps: true });
  }
}

/** A plain file: not a link, not a hard link. */
export async function isPlainFile(path: string): Promise<boolean> {
  const st = await lstat(path).catch(() => null);
  return !!st?.isFile() && st.nlink <= 1;
}

/** Whether a path is a link (a linked skill folder in «Tuya» is read only: it is changed where it points). */
export async function isLink(path: string): Promise<boolean> {
  return lstat(path).then((s) => s.isSymbolicLink(), () => false);
}

/** Whether a folder (followed if it is a link) holds at most these many plain files and bytes; links inside are not followed. */
export async function folderFits(dir: string, limits: { files: number; bytes: number }): Promise<boolean> {
  let files = 0;
  let bytes = 0;
  const walk = async (d: string): Promise<boolean> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      const st = await lstat(join(d, e.name)).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) { if (!(await walk(join(d, e.name)))) return false; continue; }
      files++;
      bytes += st.size;
      if (files > limits.files || bytes > limits.bytes) return false;
    }
    return true;
  };
  const real = await realpath(dir).catch(() => null);
  return real ? walk(real) : false;
}

/** A file read only when it is a plain file, never through a link. */
export async function readPlainText(file: string, max: number): Promise<string | null> {
  const st = await lstat(file).catch(() => null);
  return st?.isFile() && st.nlink <= 1 ? readTextCapped(file, max) : null;
}

/** A text file whole, or null when it is missing or bigger than `max` (never cut). */
export async function readTextWhole(file: string, max: number): Promise<{ text: string; mode: number } | null> {
  const st = await lstat(file).catch(() => null);
  if (!st?.isFile() || st.size > max) return null;
  return { text: await readFile(file, 'utf8'), mode: st.mode & 0o777 };
}

/** The real path of each folder, next to the one given (a link or /private/var must not slip past). */
export async function withRealPaths(dirs: string[]): Promise<string[]> {
  return [...new Set([...dirs, ...(await Promise.all(dirs.map((d) => realpath(d).catch(() => d))))])];
}

export async function folderExists(dir: string): Promise<boolean> {
  return stat(dir).then((s) => s.isDirectory(), () => false);
}

/** Makes a folder (and its parents); `mode` for the last one (0700: only this user, spec 32). */
export async function makeFolder(dir: string, mode?: number): Promise<void> {
  await mkdir(dir, { recursive: true, ...(mode !== undefined ? { mode } : {}) });
  if (mode !== undefined && process.platform !== 'win32') await chmod(dir, mode);
}

/** Writes a file whole: a temporary one beside it, then renamed over it (spec 4). */
export async function writeFileAtomic(file: string, data: string | Buffer, mode = 0o644): Promise<void> {
  await mkdir(dirname(file), { recursive: true });
  const tmp = join(dirname(file), `.${randomBytes(6).toString('hex')}.tmp`);
  const fh = await open(tmp, 'w', mode);
  try { await fh.writeFile(data); if (process.platform !== 'win32') await fh.chmod(mode); await fh.sync(); } finally { await fh.close(); }
  await rename(tmp, file);
}

/** Copies a folder (a linked folder is copied from where it points, so the copy is a real folder); links inside are copied as links. */
export async function copyFolder(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await cp(await realpath(from), to, { recursive: true, force: true, errorOnExist: false, verbatimSymlinks: true });
}

export async function copyFile(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true });
  await cp(from, to, { force: true });
}

export async function removeFolder(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

export async function removeFile(file: string): Promise<void> {
  await rm(file, { force: true });
}

/**
 * Points `link` at `target` in one step (the package swap of the bridge proof): a new link beside
 * it, renamed over the old one, so a reader never sees a missing or half-written package. Windows
 * gets a junction, which needs no special rights.
 */
export async function swapLink(link: string, target: string): Promise<void> {
  const tmp = `${link}.${randomBytes(4).toString('hex')}.tmp`;
  await symlink(target, tmp, process.platform === 'win32' ? 'junction' : 'dir');
  try {
    await rename(tmp, link);
  } catch (e) {
    // Windows cannot rename over a junction: remove it and rename (a short gap, the CLI reads on reload only).
    if (process.platform !== 'win32') { await unlink(tmp).catch(() => {}); throw e; }
    await rm(link, { force: true, recursive: false }).catch(() => {});
    await rename(tmp, link);
  }
}

/** Plain files under `dir` (no links, no hidden names), with their path inside it, up to the limits. */
export async function readTree(dir: string, limits: { files: number; bytes: number }): Promise<{ rel: string; data: Buffer }[]> {
  const out: { rel: string; data: Buffer }[] = [];
  let bytes = 0;
  const walk = async (d: string): Promise<void> => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.name.startsWith('.')) continue;
      const p = join(d, e.name);
      const st = await lstat(p).catch(() => null);
      if (!st || st.isSymbolicLink()) continue;
      if (st.isDirectory()) { await walk(p); continue; }
      if (!st.isFile()) continue;
      if (out.length >= limits.files || bytes + st.size > limits.bytes) throw new Error('too-big');
      bytes += st.size;
      const fh = await open(p, 'r');
      try { out.push({ rel: relative(dir, p).split(sep).join('/'), data: await fh.readFile() }); } finally { await fh.close(); }
    }
  };
  await walk(dir);
  return out;
}

/** Writes bytes under `root` at a path the caller already checked (no `..`, no absolute). */
export async function writeUnder(root: string, rel: string, data: Buffer): Promise<void> {
  const file = join(root, ...rel.split('/'));
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, data);
}

/** A real folder, never a link to one: throws otherwise (or when it is not there). */
export async function assertPlainFolder(dir: string): Promise<void> {
  const st = await lstat(dir);
  if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`library files: ${dir} is not a plain folder`);
}

/**
 * Whether `dir` is a real folder that may be walked and emptied. A link (or anything that is not a
 * folder) is removed itself, never followed: what it points to is left as it is. False when it is
 * not there or was such a thing.
 */
export async function plainFolderOrGone(dir: string): Promise<boolean> {
  const st = await lstat(dir).catch(() => null);
  if (!st) return false;
  if (st.isDirectory() && !st.isSymbolicLink()) return true;
  await unlink(dir).catch(() => {});
  return false;
}

/** A private folder made here and now: EEXIST if anything is already there, a link included. */
export async function makeNewFolder(dir: string): Promise<void> {
  await mkdir(dir, { mode: 0o700 });
  await assertPlainFolder(dir);
}

/** A private folder, made if missing (its parents too), and a real folder either way. */
export async function ensurePlainFolder(dir: string): Promise<void> {
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await assertPlainFolder(dir);
}

/** A new private file, created exclusively and never through a link (O_NOFOLLOW; O_EXCL alone on Windows). */
export async function writeNewFile(file: string, data: string): Promise<void> {
  const flags = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | (constants.O_NOFOLLOW ?? 0);
  const fh = await open(file, flags, 0o600);
  try { await fh.writeFile(data); } finally { await fh.close(); }
}

/** The folders directly inside `dir`, oldest name first (time stamps sort as text). */
export async function childNames(dir: string): Promise<string[]> {
  return (await readdir(dir).catch(() => [])).sort();
}
