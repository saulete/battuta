import { copyFile, lstat, mkdir, readdir } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { secretLooking } from './opencode-reads.ts';

/**
 * The other files of a recipe, for an assistant that gets its instructions in the message and has no
 * folder of the recipe's own: they are copied into a folder of that session's (its recipe folder, which
 * only that session may read) and the message says where each one is.
 *
 * Copied by hand and checked at every level: no link is followed nor copied down, a name that looks
 * like a secret is never copied, the recipe's own `SKILL.md` and form are left out (the message carries
 * the first, the form is the recipe's), and there is a cap on depth, files and bytes. What is left out
 * is said, with its reason, so the chat can tell the person instead of the assistant missing a file in
 * silence.
 */

/** The folder under the run folder where a session's recipe files go (kept across a restart). */
export const RECIPE_FILES_DIR = 'opencode-recipe-files';

/** What a recipe's folder may give: depth below it, files and bytes in all. */
export interface RecipeFilesLimits { depth: number; files: number; bytes: number }

export const RECIPE_FILES_LIMITS: RecipeFilesLimits = { depth: 4, files: 200, bytes: 20 * 1024 * 1024 };

/** A name the copy leaves out, and why. */
export interface LeftFile { name: string; why: 'link' | 'secret' | 'hidden' | 'deep' | 'big' | 'copy' }

export interface CopiedRecipeFiles {
  /** The files copied, each with its name below the folder and the path to read. */
  files: { name: string; path: string }[];
  left: LeftFile[];
}

/** The recipe's own files, never the instructions or the form. */
const OWN = new Set(['SKILL.md', 'inputs.schema.json']);

/**
 * Copies `from`'s files into `to` (made if it is not there), keeping the subfolders' names. A folder
 * that is a link, or a file that is one, is left out: what it points at is not the recipe's.
 */
export async function copyRecipeFiles(from: string, to: string, limits: RecipeFilesLimits = RECIPE_FILES_LIMITS): Promise<CopiedRecipeFiles> {
  const out: CopiedRecipeFiles = { files: [], left: [] };
  const root = await lstat(from).catch(() => null);
  if (!root || !root.isDirectory() || root.isSymbolicLink()) {
    out.left.push({ name: basename(from), why: 'link' });
    return out;
  }
  await mkdir(to, { recursive: true });
  let bytes = 0;
  let files = 0;
  const walk = async (dir: string, rel: string, depth: number): Promise<void> => {
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const e of entries.sort((a, b) => a.name.localeCompare(b.name))) {
      const name = rel ? `${rel}/${e.name}` : e.name;
      const src = join(dir, e.name);
      const st = await lstat(src).catch(() => null);
      if (!st || st.isSymbolicLink() || (st.isFile() && st.nlink > 1)) { out.left.push({ name, why: 'link' }); continue; }
      if (st.isDirectory()) {
        if (depth + 1 > limits.depth) { out.left.push({ name, why: 'deep' }); continue; }
        await walk(src, name, depth + 1);
        continue;
      }
      if (!st.isFile()) continue;
      if (OWN.has(e.name) || e.name.startsWith('SKILL.md')) continue;
      if (secretLooking(name, src)) { out.left.push({ name, why: 'secret' }); continue; }
      // A dot file or folder (`.DS_Store`, `.git`): never copied, and said.
      if (name.split('/').some((p) => p.startsWith('.'))) { out.left.push({ name, why: 'hidden' }); continue; }
      if (files + 1 > limits.files || bytes + st.size > limits.bytes) { out.left.push({ name, why: 'big' }); continue; }
      const dst = join(to, name);
      try {
        await mkdir(dirname(dst), { recursive: true });
        await copyFile(src, dst);
      } catch {
        out.left.push({ name, why: 'copy' });
        continue;
      }
      files++;
      bytes += st.size;
      out.files.push({ name, path: dst });
    }
  };
  await walk(from, '', 0);
  return out;
}
