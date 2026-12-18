import { lstat } from 'node:fs/promises';
import { join } from 'node:path';
import { Files, FilesError } from './files.ts';
import { INSTRUCTIONS_NAMES, OWN_INSTRUCTIONS, importsCommon, type InstructionsFileView, type InstructionsName, type LinkUnread } from '../shared/instructions.ts';

/**
 * The two instruction files at the root of a panel's folder, as the tab shows them:
 * whether each is there and what it is, looked at without following links, and its text and tag
 * read through Files, so a link is read only while it stays inside the folder (and never into .git
 * or a forbidden place). Nothing is written here.
 */
export async function readInstructions(files: Files): Promise<InstructionsFileView[]> {
  const root = await files.realRoot();
  return Promise.all(INSTRUCTIONS_NAMES.map((name) => one(files, root, name)));
}

/** Why Files would not read a link's target, as the tab says it; null for any other failure. */
function unreadOf(e: unknown): LinkUnread | null {
  if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'missing';
  if (!(e instanceof FilesError)) return null;
  if (e.message === 'outside') return 'outside';
  if (e.message === 'forbidden') return 'forbidden';
  if (e.message === 'not-found') return 'missing';
  if (e.message === 'not-a-file') return 'folder';
  return null;
}

async function one(files: Files, root: string, name: InstructionsName): Promise<InstructionsFileView> {
  const st = await lstat(join(root, name)).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' || e.code === 'ENOTDIR' ? null : Promise.reject(e)));
  if (!st) return { name, kind: 'none', text: null, etag: null };
  if (!st.isSymbolicLink() && !st.isFile()) return { name, kind: 'other', text: null, etag: null };
  const link = st.isSymbolicLink();
  let read;
  try { read = await files.read(name); } catch (e) {
    // A link whose target Files does not read: shown as a link, unread, and why.
    if (link) {
      const unread = unreadOf(e);
      if (unread) return { name, kind: 'link', text: null, etag: null, unread };
    }
    if (e instanceof FilesError && e.message === 'not-a-file') return { name, kind: 'other', text: null, etag: null };
    throw e;
  }
  const text = read.text;
  if (link) return text === null ? { name, kind: 'link', text, etag: read.etag, unread: 'not-text' } : { name, kind: 'link', text, etag: read.etag };
  return { name, kind: name === OWN_INSTRUCTIONS && importsCommon(text) ? 'imports' : 'file', text, etag: read.etag };
}
