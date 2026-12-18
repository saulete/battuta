import { execFile } from 'node:child_process';
import { access, constants, lstat } from 'node:fs/promises';
import { isAbsolute } from 'node:path';
import { withoutSecrets } from './exec.ts';

/**
 * The system's Trash (spec 6): a project's folder goes there when it is deleted on a
 * Mac, so it can be taken back by hand. Ok only once the folder is gone from its place; otherwise
 * the reason, and nothing else is tried (never `rm`).
 */
export type OsTrash = (path: string) => Promise<{ ok: true } | { ok: false; reason: string }>;

/** How a program is run: its file, its arguments, and what it said. Tests swap it. */
export type Runner = (file: string, args: string[]) => Promise<{ code: number | null; err: string }>;

/** macOS 15 and later: `trash`, by its full path, never one found on the PATH. */
export const MAC_TRASH = '/usr/bin/trash';
export const OSASCRIPT = '/usr/bin/osascript';
/**
 * Older macOS: Finder deletes it (to the Trash). The path is the script's argument, never part of
 * its text, so no name can turn into AppleScript.
 */
export const FINDER_SCRIPT = ['on run argv', 'tell application "Finder" to delete (POSIX file (item 1 of argv))', 'end run'];

const runFile: Runner = (file, args) => new Promise((resolve) => {
  execFile(file, args, { timeout: 120_000, windowsHide: true, env: withoutSecrets() }, (err, _out, stderr) => {
    // A non-zero exit has its number in `code`; a program that could not start, a word (ENOENT).
    const c = (err as { code?: unknown } | null)?.code;
    const code = !err ? 0 : typeof c === 'number' ? c : 1;
    resolve({ code, err: (stderr?.toString() || (err ? err.message : '')).trim().slice(0, 500) });
  });
});

const executable = (p: string) => access(p, constants.X_OK).then(() => true, () => false);
const gone = (p: string) => lstat(p).then(() => false, (e: NodeJS.ErrnoException) => e.code === 'ENOENT');

/**
 * The Mac's Trash, or null elsewhere (a server: Battuta's own trash is used instead). `/usr/bin/trash`
 * when there (no Finder, no «Automation» permission, works without a screen); Finder through
 * osascript on older systems. The path must be absolute, so it is never read as an option.
 */
export function systemTrash(o: { platform?: string; run?: Runner; has?: (file: string) => Promise<boolean> } = {}): OsTrash | null {
  if ((o.platform ?? process.platform) !== 'darwin') return null;
  const run = o.run ?? runFile;
  const has = o.has ?? executable;
  return async (path) => {
    if (!isAbsolute(path)) return { ok: false, reason: 'not an absolute path' };
    const r = (await has(MAC_TRASH))
      ? await run(MAC_TRASH, ['-s', path])
      : await run(OSASCRIPT, [...FINDER_SCRIPT.flatMap((l) => ['-e', l]), path]);
    // Whatever it answered, what counts is whether the folder left its place.
    if (await gone(path)) return { ok: true };
    return { ok: false, reason: r.code === 0 ? 'the folder is still in its place' : r.err || `exit ${r.code}` };
  };
}
