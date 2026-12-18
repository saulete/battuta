import { execFile } from 'node:child_process';
import { access, mkdir, realpath, rename, rm } from 'node:fs/promises';
import { dirname, join, normalize, sep } from 'node:path';
import { run, which, withoutSecrets } from './exec.ts';
import { within } from './fsinfo.ts';

/**
 * The oldest rclone this module knows how to drive. The flags it
 * uses are older than this; the check keeps a very old binary from looking fine until the first
 * copy fails.
 */
export const MIN_RCLONE = '1.60.0';

export interface RcloneStatus {
  /** Absolute path of the program, or null when it is not on PATH. */
  path: string | null;
  /** The version rclone reports, or null when it is missing or says something unexpected. */
  version: string | null;
  /** Whether rclone is there and new enough for this module. */
  ok: boolean;
}

/** The first line of `rclone version` is `rclone v1.65.2`; anything else is not a version we know. */
export function parseRcloneVersion(out: string | null): string | null {
  const m = /^rclone v?(\d+(?:\.\d+){1,3})/m.exec(out ?? '');
  return m ? m[1]! : null;
}

/** Compares dotted versions part by part, missing parts as zero: `1.60` is `1.60.0`. */
export function atLeast(version: string, min: string): boolean {
  const a = version.split('.').map(Number);
  const b = min.split('.').map(Number);
  for (let i = 0; i < Math.max(a.length, b.length); i++) {
    const x = a[i] ?? 0;
    const y = b[i] ?? 0;
    if (x !== y) return x > y;
  }
  return true;
}

/**
 * Finds rclone and asks its version, without a shell and without secrets in the command line.
 * It never runs a copy or reads a configuration; that is for the module itself.
 */
export async function rcloneStatus(env: Record<string, string | undefined> = process.env): Promise<RcloneStatus> {
  const path = await which('rclone', env);
  if (!path) return { path: null, version: null, ok: false };
  const version = parseRcloneVersion(await run(path, ['version'], { timeoutMs: 8000 }));
  return { path, version, ok: version !== null && atLeast(version, MIN_RCLONE) };
}

export interface RcloneRun {
  /** Exit code, or null when rclone could not start or hit the timeout. */
  code: number | null;
  stdout: string;
  stderr: string;
}

export interface CopyOptions {
  /** Absolute path to rclone, as rcloneStatus found it. */
  rclone: string;
  /** Source: a local path or `remote:path`. */
  from: string;
  /** Destination: a local path or `remote:path`. */
  to: string;
  /** Ask rclone what it would do, without writing. */
  dryRun?: boolean;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

/** A path that starts with "-" would be read as a flag by rclone; it never gets there. */
function pathArg(p: string): string {
  if (!p || p.startsWith('-')) throw new Error('rclone: a path cannot be empty or start with "-"');
  return p;
}

/** `copy` never deletes anything on the destination; the first passes use it. */
export function copyArgs(from: string, to: string, dryRun = false): string[] {
  return ['copy', ...(dryRun ? ['--dry-run'] : []), pathArg(from), pathArg(to)];
}

/** `sync` makes the destination equal to the source, deleting what is not there: only a dedicated folder. */
export function syncArgs(from: string, to: string): string[] {
  return ['sync', pathArg(from), pathArg(to)];
}

/**
 * Runs rclone without a shell and without Battuta's secrets in its environment. The program is the
 * one rcloneStatus found, so a PATH change between the check and the copy cannot swap it.
 */
function runRclone(rclone: string, args: string[], o: { env?: Record<string, string | undefined>; timeoutMs?: number } = {}): Promise<RcloneRun> {
  const isCmd = process.platform === 'win32' && /\.(cmd|bat)$/i.test(rclone);
  return new Promise((resolve) => {
    execFile(rclone, args, { timeout: o.timeoutMs ?? 30 * 60_000, windowsHide: true, maxBuffer: 16 * 1024 * 1024, shell: isCmd, env: withoutSecrets(o.env ?? process.env) }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as NodeJS.ErrnoException).code === 'number' ? (err as unknown as { code: number }).code : null) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') });
    });
  });
}

/** Copies from one place to another; with dryRun, rclone only lists what it would copy. */
export function copyFolder(o: CopyOptions): Promise<RcloneRun> {
  return runRclone(o.rclone, copyArgs(o.from, o.to, o.dryRun), o);
}

/** Makes the destination equal to the source. The caller must have chosen a dedicated folder. */
export function syncFolder(o: Omit<CopyOptions, 'dryRun'>): Promise<RcloneRun> {
  return runRclone(o.rclone, syncArgs(o.from, o.to), o);
}

/** Copies one file; the route uses it to land the file in a temporary name first. */
export function copyToArgs(from: string, to: string): string[] {
  return ['copyto', pathArg(from), pathArg(to)];
}

export function copyTo(o: { rclone: string; from: string; to: string; env?: Record<string, string | undefined>; timeoutMs?: number }): Promise<RcloneRun> {
  return runRclone(o.rclone, copyToArgs(o.from, o.to), o);
}

export class BringError extends Error {
  readonly code: 'exists' | 'bad-path' | 'failed';
  constructor(code: 'exists' | 'bad-path' | 'failed') {
    super(code);
    this.code = code;
  }
}

/** The place a file will take inside the project; `..` or an absolute dest cannot climb out. */
export function projectTarget(project: string, dest: string, name: string): string {
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new BringError('bad-path');
  const clean = dest.replace(/^[\\/]+/, '');
  if (clean.split(/[\\/]/).includes('..')) throw new BringError('bad-path');
  const target = normalize(join(project, clean, name));
  if (target !== project && !target.startsWith(project + sep)) throw new BringError('bad-path');
  return target;
}

/** A file inside the project; `..`, an absolute path or a drive cannot climb out. */
export function projectFile(project: string, rel: string): string {
  if (!rel || rel.startsWith('/') || rel.startsWith('\\') || /^[A-Za-z]:[\\/]/.test(rel)) throw new BringError('bad-path');
  if (rel.split(/[\\/]/).includes('..')) throw new BringError('bad-path');
  const file = normalize(join(project, rel));
  if (file === project || !file.startsWith(project + sep)) throw new BringError('bad-path');
  return file;
}

/**
 * A file of the project to upload, by its real path: a link inside the project (the file, or a folder
 * on its way) that ends outside it is refused, so nothing outside is read. The real path is what is
 * sent, so a link swapped afterwards changes nothing.
 */
export async function projectFileReal(project: string, rel: string): Promise<string> {
  const file = projectFile(project, rel);
  const [root, real] = await Promise.all([realpath(project).catch(() => null), realpath(file).catch(() => null)]);
  if (!root || !real || real === root || !within(real, root)) throw new BringError('bad-path');
  return real;
}

/**
 * Whether a place about to be written is really inside the project: the nearest folder on its way
 * that exists, by its real path (a link inside the project that ends outside it does not count),
 * as the connection's side does.
 */
async function landsInside(project: string, path: string): Promise<boolean> {
  const [root, at] = await Promise.all([realOnTheWay(project), realOnTheWay(path)]);
  return !!root && !!at && within(at, root);
}

/** A path by the real path of the part of it that exists, with the rest (not there yet) as written. */
async function realOnTheWay(path: string): Promise<string | null> {
  const rest: string[] = [];
  let at = path;
  for (;;) {
    try { return join(await realpath(at), ...rest.reverse()); } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') return null;
      const up = dirname(at);
      if (up === at) return null;
      rest.push(at.slice(up.length).replace(/^[\\/]+/, ''));
      at = up;
    }
  }
}

/** The folder a remote one will take inside the project; same rules as a file, and never the root. */
export function projectFolderTarget(project: string, dest: string, name: string): string {
  if (!name || name === '.' || name === '..' || /[\\/]/.test(name)) throw new BringError('bad-path');
  const clean = dest.replace(/^[\\/]+/, '');
  if (clean.split(/[\\/]/).includes('..')) throw new BringError('bad-path');
  const target = normalize(join(project, clean, name));
  if (target === project || !target.startsWith(project + sep)) throw new BringError('bad-path');
  return target;
}

export interface BringOptions {
  rclone: string;
  from: string;
  project: string;
  dest: string;
  name: string;
}

/**
 * Copies one remote file into the project, by a temporary name and a rename: a failed copy never
 * leaves a half file in place, and an existing file is never overwritten.
 */
export async function bringFile(o: BringOptions, copy: (from: string, to: string) => Promise<{ code: number | null }>): Promise<string> {
  const target = projectTarget(o.project, o.dest, o.name);
  // By its real path, before any folder is made: a link inside the project never takes it outside.
  if (!(await landsInside(o.project, dirname(target)))) throw new BringError('bad-path');
  await mkdir(dirname(target), { recursive: true });
  try {
    await access(target);
    throw new BringError('exists');
  } catch (e) {
    if (e instanceof BringError) throw e;
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  const temp = `${target}.battuta-part`;
  const got = await copy(o.from, temp);
  if (got.code !== 0) {
    await rm(temp, { force: true });
    throw new BringError('failed');
  }
  await rename(temp, target);
  return target;
}

/**
 * Copies a whole remote folder into a new folder of the project (dest/name). It never merges into an
 * existing one: if the target is there, it refuses; if the copy fails, the half folder is removed.
 */
export async function bringFolder(o: BringOptions, copy: (from: string, to: string) => Promise<{ code: number | null }>): Promise<string> {
  const target = projectFolderTarget(o.project, o.dest, o.name);
  if (!(await landsInside(o.project, dirname(target)))) throw new BringError('bad-path');
  try {
    await access(target);
    throw new BringError('exists');
  } catch (e) {
    if (e instanceof BringError) throw e;
    if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
  }
  await mkdir(target, { recursive: true });
  const got = await copy(o.from, target);
  if (got.code !== 0) {
    await rm(target, { recursive: true, force: true });
    throw new BringError('failed');
  }
  return target;
}

export interface RemoteEntry {
  path: string;
  name: string;
  size: number;
  isDir: boolean;
  modTime: string | null;
}

/** Lists one level of a remote; `lsjson` gives names, sizes and whether each entry is a folder. */
export function listArgs(path: string): string[] {
  return ['lsjson', '--max-depth', '1', pathArg(path)];
}

/** Reads `rclone lsjson` output; entries without a path and a name are skipped, not fatal. */
export function parseList(out: string): RemoteEntry[] {
  const raw: unknown = JSON.parse(out);
  if (!Array.isArray(raw)) throw new Error('rclone lsjson: not a list');
  const entries: RemoteEntry[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const r = item as Record<string, unknown>;
    if (typeof r.Path !== 'string' || typeof r.Name !== 'string') continue;
    entries.push({
      path: r.Path,
      name: r.Name,
      size: typeof r.Size === 'number' ? r.Size : 0,
      isDir: r.IsDir === true,
      modTime: typeof r.ModTime === 'string' ? r.ModTime : null,
    });
  }
  return entries;
}

export interface ListOptions {
  rclone: string;
  path: string;
  env?: Record<string, string | undefined>;
  timeoutMs?: number;
}

/** Lists one level of a remote, without a shell and without Battuta's secrets in the environment. */
export async function listRemote(o: ListOptions): Promise<{ code: number | null; entries: RemoteEntry[]; stderr: string }> {
  const got = await runRclone(o.rclone, listArgs(o.path), o);
  let entries: RemoteEntry[] = [];
  if (got.code === 0) {
    try {
      entries = parseList(got.stdout);
    } catch {
      entries = [];
    }
  }
  return { code: got.code, entries, stderr: got.stderr };
}
