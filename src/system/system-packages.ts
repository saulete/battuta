import { execFile } from 'node:child_process';
import { lchown, lstat } from 'node:fs/promises';
import { isAbsolute, relative } from 'node:path';
import { runScript } from './run-script.ts';
import { withoutSecrets } from './exec.ts';

/** A Debian package name (spec 6, server phase): nothing that could pass as an option or another command. */
export const PACKAGE_NAME = /^[a-z0-9][a-z0-9+.-]{0,62}$/;

export interface SystemPackagesStatus {
  at: number;
  /** What the list asked for when the container started. */
  requested: string[];
  installed: string[];
  failed: string[];
  /** Names refused before anything ran. */
  invalid: string[];
}

export interface PackageTools {
  /** Which of these names dpkg reports as installed. */
  installed(names: string[]): Promise<Set<string>>;
  /** Runs apt-get with these arguments; the exit code, or null if it could not start. */
  aptGet(args: string[]): Promise<number | null>;
}

/** The real tools: dpkg-query and apt-get, without a shell, apt-get's output to the log. */
export function debianTools(logFile: string): PackageTools {
  const env = { ...withoutSecrets(), DEBIAN_FRONTEND: 'noninteractive' };
  return {
    installed: (names) => new Promise((resolve) => {
      // dpkg-query exits non-zero when one of the names is unknown, but still lists the others.
      execFile('dpkg-query', ['-W', '-f=${Package} ${db:Status-Status}\n', ...names], { timeout: 30_000, env }, (_err, stdout) => {
        const out = new Set<string>();
        for (const line of String(stdout ?? '').split('\n')) {
          const [name, status] = line.trim().split(' ');
          if (name && status === 'installed') out.add(name.split(':')[0]!);
        }
        resolve(out);
      });
    }),
    aptGet: async (args) => (await runScript(['apt-get', ...args], '/', logFile, env, 15 * 60_000)).exitCode,
  };
}

/**
 * Installs what the list asks for and is missing (spec 6, server phase). Runs as root when the
 * container starts, before Battuta drops its privileges; never throws, so Battuta always starts.
 * One apt-get for all; if it fails, one by one, to tell which name is the problem.
 */
export async function installSystemPackages(list: string[], tools: PackageTools, now = Date.now): Promise<SystemPackagesStatus> {
  const requested = [...new Set(list)];
  const invalid = requested.filter((n) => !PACKAGE_NAME.test(n));
  const valid = requested.filter((n) => PACKAGE_NAME.test(n));
  const status = (installed: Set<string>): SystemPackagesStatus => ({
    at: now(), requested, invalid,
    installed: valid.filter((n) => installed.has(n)),
    failed: valid.filter((n) => !installed.has(n)),
  });
  if (valid.length === 0) return status(new Set());
  try {
    const before = await tools.installed(valid);
    const missing = valid.filter((n) => !before.has(n));
    if (missing.length === 0) return status(before);
    if ((await tools.aptGet(['update'])) !== 0) return status(before);
    if ((await tools.aptGet(['install', '-y', '--no-install-recommends', ...missing])) !== 0) {
      for (const n of missing) await tools.aptGet(['install', '-y', '--no-install-recommends', n]);
    }
    return status(await tools.installed(valid));
  } catch {
    return status(new Set());
  }
}

/**
 * Gives these paths the owner of `ref` (the container setup runs as root; Battuta does not). Never
 * through a link: Battuta owns the folder these live in, and a link it left there must not make root
 * hand it a file of the system.
 */
export async function chownLike(ref: string, targets: string[]): Promise<void> {
  const { uid, gid } = await lstat(ref);
  for (const t of targets) await lchown(t, uid, gid).catch(() => {});
}

/**
 * Whether root may work in Battuta's folder `dir`: it is inside `home`, and both are real folders
 * (not links) of the same owner. The container setup touches nothing else.
 */
export async function ownFolder(dir: string, home: string): Promise<boolean> {
  const rel = relative(home, dir);
  if (!rel || rel.startsWith('..') || isAbsolute(rel)) return false;
  const [d, h] = await Promise.all([lstat(dir).catch(() => null), lstat(home).catch(() => null)]);
  return !!d && !!h && d.isDirectory() && h.isDirectory() && d.uid === h.uid;
}

/**
 * Whether root may append to this log: missing, or a regular file with a single name. A link, or a
 * hard link to a file elsewhere, left by Battuta in its own folder, is not written through.
 */
export async function plainLog(file: string): Promise<boolean> {
  const s = await lstat(file).catch((e: NodeJS.ErrnoException) => (e.code === 'ENOENT' ? null : false as const));
  if (s === null) return true;
  return s !== false && s.isFile() && s.nlink === 1;
}
