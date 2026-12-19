import { copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import { constants } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { readTextFile, writeJsonAtomic } from './store.ts';

/**
 * The apps installed from the page (docs/spec.md, «Aplicaciones»), on the disk: Battuta's own copy of
 * each, in one folder next to the data folder (`<data>-apps/<id>`), never a link to where it came
 * from, and what was copied from where (`installed.json` in that folder). Outside the data folder and
 * the projects folder, so no session in a project can edit code that runs inside Battuta.
 */

export const COPIES_FILE = 'installed.json';

/** Where the copies live: next to the data folder, named after it (`~/.battuta` → `~/.battuta-apps`). */
export const appCopiesRoot = (dataRoot: string): string => `${resolve(dataRoot)}-apps`;

/** One copy: the folder it was copied from, when (ISO), and its names then (shown before it loads). */
export interface CopyEntry { source: string; copiedAt: string; names?: { es: string; en: string } }

const Names = z.object({ es: z.string().max(200), en: z.string().max(200) }).strict();
const Entry = z.object({ source: z.string().min(1).max(4096), copiedAt: z.string().min(1).max(40), names: Names.optional() }).strict();
const File = z.object({ version: z.literal(1), apps: z.record(z.string().regex(/^[a-z][a-z0-9-]{2,31}$/), Entry) }).strict();

/** What was copied, by app id: empty without the file; throws when it cannot be read (never replaced then). */
export async function readCopies(root: string): Promise<Record<string, CopyEntry>> {
  const text = await readTextFile(join(root, COPIES_FILE));
  if (text === null) return {};
  try { return File.parse(JSON.parse(text)).apps; } catch (e) {
    throw new Error(`${COPIES_FILE} cannot be read (${e instanceof Error ? e.message.slice(0, 200) : 'unreadable'})`);
  }
}

/** The folder of the copies, made the first time something is copied. */
export async function makeCopiesRoot(root: string): Promise<void> {
  await mkdir(root, { recursive: true });
}

export async function writeCopies(root: string, apps: Record<string, CopyEntry>): Promise<void> {
  await makeCopiesRoot(root);
  await writeJsonAtomic(join(root, COPIES_FILE), { version: 1, apps });
}

/** Why a folder was not copied, with the part of it that stopped the copy. */
export class CopyRefused extends Error {
  readonly code: 'link' | 'too-big';
  readonly path: string;
  constructor(code: 'link' | 'too-big', path: string) { super(`${code}: ${path}`); this.code = code; this.path = path; }
}

/** Far above any app; a folder beyond it is a repository or a home folder, not an app. */
export const COPY_LIMITS = { files: 20_000, bytes: 500 * 1024 * 1024 };

const inside = (p: string, folder: string) => p === folder || p.startsWith(folder + sep);

/**
 * Copies `source` into `dest` (made here, must not exist): folders and plain files, without `.git`.
 * A link to a file inside the source is copied as that file; any other link (one that leads out,
 * leads nowhere or leads to a folder) refuses the copy, so the copy holds no link at all. Sockets
 * and the like are left out. `dest` is removed again when the copy is refused or fails.
 */
export async function copyAppFolder(source: string, dest: string, limits = COPY_LIMITS): Promise<void> {
  const root = await realpath(source);
  const count = { files: 0, bytes: 0 };
  const walk = async (from: string, to: string): Promise<void> => {
    await mkdir(to);
    for (const e of await readdir(from, { withFileTypes: true })) {
      if (e.name === '.git') continue;
      const src = join(from, e.name);
      const out = join(to, e.name);
      let file = src;
      if (e.isSymbolicLink()) {
        const target = await realpath(src).catch(() => null);
        if (!target || !inside(target, root) || !(await stat(target)).isFile()) throw new CopyRefused('link', relative(root, src));
        file = target;
      } else if (e.isDirectory()) { await walk(src, out); continue; } else if (!e.isFile()) continue;
      count.files++;
      count.bytes += (await stat(file)).size;
      if (count.files > limits.files || count.bytes > limits.bytes) throw new CopyRefused('too-big', relative(root, src));
      await copyFile(file, out, constants.COPYFILE_EXCL);
    }
  };
  try { await walk(root, dest); } catch (e) { await rm(dest, { recursive: true, force: true }); throw e; }
}

/** A fresh name in `root` for a copy on its way (`.incoming-…`) or one on its way out (`.old-…`). */
export const passingName = (root: string, what: 'incoming' | 'old', id: string): string => join(root, `.${what}-${id}-${randomBytes(4).toString('hex')}`);

/** Puts `incoming` where `dest` is, the old one out of the way first and back if it cannot. */
export async function replaceFolder(root: string, incoming: string, dest: string, id: string): Promise<void> {
  const there = await lstat(dest).then(() => true, () => false);
  const old = passingName(root, 'old', id);
  if (there) await rename(dest, old);
  try { await rename(incoming, dest); } catch (e) {
    if (there) await rename(old, dest).catch(() => {});
    throw e;
  }
  if (there) await rm(old, { recursive: true, force: true });
}

export async function removeFolder(path: string): Promise<void> {
  await rm(path, { recursive: true, force: true });
}

/** What an operation cut short left in `root` (`.incoming-…`, `.old-…`): removed. */
export async function sweepPassing(root: string): Promise<void> {
  const names = await readdir(root).catch(() => [] as string[]);
  for (const n of names) if (n.startsWith('.incoming-') || n.startsWith('.old-')) await rm(join(root, n), { recursive: true, force: true }).catch(() => {});
}

/**
 * A folder named to install from, before anything of it is read: its real path and its manifest as
 * written, or why not (`not-there`: no such folder or not absolute; `no-manifest`: none readable).
 */
export async function peekAppFolder(named: string, manifestFile: string): Promise<{ folder: string; raw: unknown } | 'not-there' | 'no-manifest'> {
  if (!isAbsolute(named)) return 'not-there';
  const folder = await realpath(named).catch(() => null);
  if (!folder || !(await stat(folder)).isDirectory()) return 'not-there';
  try { return { folder, raw: JSON.parse(await readFile(join(folder, manifestFile), 'utf8')) }; } catch { return 'no-manifest'; }
}

/** How `folder` stands to `place`, both by real path: inside it, holding it, or neither. */
export async function placeOf(folder: string, place: string): Promise<'inside' | 'holds' | null> {
  const real = await realpath(place).catch(() => resolve(place));
  if (inside(folder, real)) return 'inside';
  if (inside(real, folder)) return 'holds';
  return null;
}
