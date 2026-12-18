import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { execFile } from 'node:child_process';
import { hardenedGit } from './git-head.ts';
import { gitBinary } from './git-bin.ts';
import { withoutSecrets } from './exec.ts';

/**
 * What a repository would run on a write of Battuta's: the panel's stage, unstage,
 * discard, commit and switch, «Juntar con main», and making or removing a worktree. Battuta does
 * none of those writes in a repository its person does not trust (repoTrusted); this only decides
 * what the notice lists and WHEN to ask again (a changed fingerprint is untrusted until a new yes).
 * It never lets anything through: a repository with nothing detected still needs trust once.
 *
 * Counted: the hooks (the executable files of the hooks folder: `core.hooksPath` of the
 * repository's own config, or the person's global one when it is relative or points inside the
 * repository, else the common git dir's `hooks/`), and in the repository's own config (its `config`
 * and the worktree's `config.worktree`) the filters, merge drivers, signing programs, and the ssh,
 * askpass, credential and upload/receive-pack programs it names.
 *
 * The fingerprint covers every hook's name and whole content (streamed, no cap) and those config
 * entries. Throws whenever it cannot tell for sure (a timeout, an old git, a folder it cannot
 * resolve): the caller then says it could not check, and nothing is trusted.
 */

export type RunnerKind = 'hook' | 'filter' | 'signing' | 'other';
export interface Runner { kind: RunnerKind; name: string; detail?: string }
export interface RepoRunners {
  /** The repository's common git dir, resolved: where the decision is kept. */
  repo: string;
  /** The top of the worktree asked about, resolved: whose folder trust counts (never a subfolder's). */
  top: string;
  items: Runner[];
  fingerprint: string;
}

const sha = (s: string) => createHash('sha256').update(s).digest('hex');

async function git(cwd: string, args: string[]): Promise<{ code: number | null; out: string; err: string }> {
  const r = await hardenedGit(cwd, args, { max: 4 * 1024 * 1024, timeoutMs: 10_000, literal: false });
  return { code: r.code, out: r.out.toString('utf8'), err: r.err };
}

/** One path git printed, whole (a folder may have a newline in its name: only the last one goes). */
const onePath = (out: string) => out.replace(/\n$/, '');

/** `key\nvalue` pairs of one config file, with its includes; none when it is not there. */
async function configOf(cwd: string, file: string, pattern: string): Promise<[string, string][]> {
  const s = await stat(file).catch(() => null);
  if (!s) return [];
  if (!s.isFile()) throw new Error('config-unreadable');
  const r = await git(cwd, ['config', '--file', file, '--includes', '-z', '--get-regexp', pattern]);
  // Exit 1 with nothing is «no such key»; anything else means it could not be read for sure.
  if (r.code === 1 && !r.out) return [];
  if (r.code !== 0) throw new Error('config-unreadable');
  return r.out.split('\0').filter(Boolean).map((e) => {
    const nl = e.indexOf('\n');
    return nl < 0 ? [e, ''] as [string, string] : [e.slice(0, nl), e.slice(nl + 1)] as [string, string];
  });
}

/** A file's whole content, hashed as it is read. */
function hashFile(path: string): Promise<string> {
  return new Promise((done, fail) => {
    const h = createHash('sha256');
    createReadStream(path).on('data', (b) => h.update(b)).on('error', fail).on('end', () => done(h.digest('hex')));
  });
}

/** The executable files of a hooks folder (any file on Windows, where git runs them by name), each hashed whole. */
async function hooksIn(dir: string): Promise<{ name: string; hash: string }[]> {
  const names = await readdir(dir).catch((e: NodeJS.ErrnoException) => {
    if (e.code === 'ENOENT' || e.code === 'ENOTDIR') return [] as string[];
    throw e;
  });
  const out: { name: string; hash: string }[] = [];
  for (const name of names.sort()) {
    if (name.endsWith('.sample')) continue;
    const path = join(dir, name);
    const l = await lstat(path).catch(() => null);
    if (!l) continue;
    // A link: what it leads to is what would run.
    const target = l.isSymbolicLink() ? await realpath(path).catch(() => null) : path;
    const s = target ? await stat(target).catch(() => null) : null;
    if (!s?.isFile()) continue;
    if (process.platform !== 'win32' && (s.mode & 0o111) === 0) continue;
    out.push({ name, hash: sha(`${l.isSymbolicLink() ? `link:${target}` : ''}\n${await hashFile(target!)}`) });
  }
  return out;
}

/** A hooks folder named in config, resolved as git does; throws for one it cannot place (`~other/`). */
function hooksDirOf(value: string, top: string): string {
  if (value.startsWith('~/')) return join(homedir(), value.slice(2));
  if (value.startsWith('~')) throw new Error('hooks-path-unknown');
  return isAbsolute(value) ? value : resolve(top, value);
}

const inside = (path: string, root: string) => { const r = relative(root, path); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

/** The repository's own keys that name a program it would run on a write, as git prints them. */
const REPO_PATTERN = '^(core\\.hookspath|gpg\\.program|gpg\\..*\\.program|gpg\\.ssh\\.defaultkeycommand|filter\\..*\\.(clean|smudge|process)|merge\\..*\\.driver|core\\.sshcommand|core\\.askpass|core\\.gitproxy|credential\\.helper|credential\\..*\\.helper|remote\\..*\\.(uploadpack|receivepack))$';

/**
 * What the repository at `cwd` would run on a write, or null when `cwd` is not in a repository.
 * Throws when it cannot tell for sure.
 */
export async function repoRunners(cwd: string): Promise<RepoRunners | null> {
  const ask = async (flag: string) => {
    const r = await git(cwd, ['rev-parse', '--path-format=absolute', flag]);
    if (r.code !== 0) {
      if (r.code === 128 && /not a git repository/i.test(r.err)) return null;
      throw new Error('rev-parse');
    }
    const p = onePath(r.out);
    // An old git (before 2.31) prints the option back; any other answer that is not a full path too.
    if (!isAbsolute(p) || p.startsWith('--')) throw new Error('rev-parse');
    return p;
  };
  const common = await ask('--git-common-dir');
  if (common === null) return null;
  const gitDir = await ask('--absolute-git-dir');
  const top = await ask('--show-toplevel').catch(() => null) ?? cwd;
  if (!gitDir) return null;
  const repo = await realpath(common).catch(() => common);
  const topReal = await realpath(top).catch(() => top);
  const config = [...await configOf(cwd, join(common, 'config'), REPO_PATTERN), ...await configOf(cwd, join(gitDir, 'config.worktree'), REPO_PATTERN)];
  const items: Runner[] = [];
  const lines: string[] = [];
  let hooksPath: string | null = null;
  for (const [key, value] of config) {
    const k = key.toLowerCase();
    if (k === 'core.hookspath') { hooksPath = value; continue; }
    items.push({ kind: k.startsWith('filter.') ? 'filter' : k.startsWith('gpg.') ? 'signing' : 'other', name: key, ...(value ? { detail: value } : {}) });
    lines.push(`${key}=${value}`);
  }
  // The person's global hooks folder counts as the repository's when it is relative or points inside it.
  if (hooksPath === null) {
    const g = await effectiveHooksPath(top);
    if (g !== undefined && g !== '') {
      const dir = hooksDirOf(g, top);
      if (!isAbsolute(g) && !g.startsWith('~') || inside(await realpath(dir).catch(() => dir), topReal)) hooksPath = g;
    }
  }
  const hooksDir = hooksPath ? hooksDirOf(hooksPath, top) : join(common, 'hooks');
  if (hooksPath !== null) lines.push(`core.hooksPath=${hooksPath}`);
  // An empty hooks path runs no hook at all.
  for (const h of hooksPath === '' ? [] : await hooksIn(hooksDir)) {
    items.push({ kind: 'hook', name: h.name, ...(hooksPath ? { detail: hooksPath } : {}) });
    lines.push(`hook:${h.name}:${h.hash}`);
  }
  // Nothing detected still has a fingerprint: it is trusted once, and asks again when something appears.
  return { repo, top: topReal, items, fingerprint: sha(lines.sort().join('\n')) };
}

/**
 * The hooks folder git would use there, as the person's own config gives it (system, global with its
 * includes and XDG): read with git itself, which runs nothing to answer. Undefined when none is set.
 */
function effectiveHooksPath(cwd: string): Promise<string | undefined> {
  return new Promise((done, fail) => {
    void gitBinary().then((g) => {
      if (!g) { fail(new Error('git-missing')); return; }
      const env: NodeJS.ProcessEnv = { ...withoutSecrets(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
      for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_COMMON_DIR', 'GIT_CONFIG_COUNT']) delete env[k];
      execFile(g, ['config', '--get', 'core.hooksPath'], { cwd, env, timeout: 10_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, out) => {
        // Exit 1 is «not set»; anything else is not a value to guess at.
        if (err && (err as { code?: unknown }).code === 1) { done(undefined); return; }
        if (err) { fail(new Error('config-unreadable')); return; }
        done(String(out).replace(/\n$/, ''));
      });
    }, fail);
  });
}

/**
 * How the person's answers are asked: their decision for a fingerprint. A folder's «Sí, confío»
 * reaches here only as such a recorded answer, for what the repository brought then: a hook that
 * appears later asks again, and asking again for the folder leaves the repository's answer alone.
 */
export interface RepoTrustSource {
  decision(repo: string, fingerprint: string): 'trusted' | 'untrusted' | null;
}

/**
 * Whether Battuta may write in the repository at `root`: the person trusts exactly what it
 * brings now. Anything uncertain is «no»: nothing is written.
 */
export async function repoTrusted(root: string, src: RepoTrustSource): Promise<boolean> {
  const r = await repoRunners(root).catch(() => null);
  if (!r) return false;
  return src.decision(r.repo, r.fingerprint) === 'trusted';
}
