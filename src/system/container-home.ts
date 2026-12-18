/**
 * Battuta's home folder in the container, as a last resort. An odd volume, a link or a failed start
 * could leave it missing, and Battuta would start with no HOME. The container setup, as root, makes it
 * here.
 *
 * Root works in a folder Battuta owns, so nothing is ever made or chowned through a link: every
 * path from the home folder down is looked at with lstat first; a missing one is made with a
 * plain mkdir (one level, never -p) and given to Battuta with lchown; a link, something that is not
 * a folder, or a folder of someone else's stops everything, untouched.
 */
import { lchownSync, lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

export interface HomeEntry { kind: 'dir' | 'link' | 'other'; uid: number; gid: number }

/** What this needs from the disk. Tests pass one that records the lchown (they do not run as root). */
export interface HomeOps {
  lstat(path: string): HomeEntry | null;
  /** One folder, with exactly this mode (no umask), not its parents. */
  mkdir(path: string, mode: number): void;
  lchown(path: string, uid: number, gid: number): void;
}

export const systemHomeOps: HomeOps = {
  lstat: (path) => {
    try {
      const s = lstatSync(path);
      return { kind: s.isSymbolicLink() ? 'link' : s.isDirectory() ? 'dir' : 'other', uid: s.uid, gid: s.gid };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw e;
    }
  },
  mkdir: (path, mode) => {
    const old = process.umask(0);
    try { mkdirSync(path, { mode }); } finally { process.umask(old); }
  },
  lchown: (path, uid, gid) => lchownSync(path, uid, gid),
};

/** A user's numbers, from /etc/passwd; null if there is no such user. */
export function userIds(name: string, passwd = '/etc/passwd'): { uid: number; gid: number } | null {
  for (const line of readFileSync(passwd, 'utf8').split('\n')) {
    const f = line.split(':');
    if (f[0] === name && f.length >= 7) return { uid: Number(f[2]), gid: Number(f[3]) };
  }
  return null;
}

export type HomeResult = { ok: true; created: string[] } | { ok: false; created: string[]; reason: string };

/**
 * Makes sure `target` (the home folder, or a folder inside it such as BATTUTA_HOME) is a real folder
 * of `owner`'s, making what is missing from `home` down. The home folder's parent must be a real
 * folder (not a link); it is not changed. Idempotent: a second call makes and changes nothing.
 */
export function ensureOwnedFolder(home: string, target: string, owner: { uid: number; gid: number }, ops: HomeOps = systemHomeOps): HomeResult {
  const created: string[] = [];
  const rel = relative(home, target);
  if (rel.startsWith('..') || isAbsolute(rel)) return { ok: false, created, reason: `${target} is not inside ${home}` };
  const parent = ops.lstat(dirname(home));
  if (!parent || parent.kind !== 'dir') return { ok: false, created, reason: `${dirname(home)} is ${parent ? (parent.kind === 'link' ? 'a symbolic link' : 'not a folder') : 'missing'}` };
  const steps = [home, ...(rel ? rel.split(sep) : []).map((_, i, parts) => join(home, ...parts.slice(0, i + 1)))];
  for (const p of steps) {
    const e = ops.lstat(p);
    if (!e) {
      ops.mkdir(p, 0o700);
      ops.lchown(p, owner.uid, owner.gid);
      const made = ops.lstat(p);
      if (!made || made.kind !== 'dir' || made.uid !== owner.uid || made.gid !== owner.gid) return { ok: false, created, reason: `${p} could not be made as ${owner.uid}:${owner.gid}` };
      created.push(p);
      continue;
    }
    if (e.kind === 'link') return { ok: false, created, reason: `${p} is a symbolic link: nothing was made or changed through it` };
    if (e.kind !== 'dir') return { ok: false, created, reason: `${p} is not a folder` };
    if (e.uid !== owner.uid) return { ok: false, created, reason: `${p} belongs to ${e.uid}:${e.gid}, not ${owner.uid}:${owner.gid}` };
  }
  return { ok: true, created };
}
