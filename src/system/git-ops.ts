import { AsyncLocalStorage } from 'node:async_hooks';
import { execFile, spawn } from 'node:child_process';
import { lstat, readFile, stat } from 'node:fs/promises';
import { resolve } from 'node:path';
import { withoutSecrets } from './exec.ts';
import { gitBinary } from './git-bin.ts';
import { configEnv, gitNowhere, hardenedGit, safeDirectories } from './git-head.ts';
import { globalExcludesFile } from './git-excludes.ts';
import { CONFIG_ONLY, NO_IDENTITY } from './git-author.ts';
import { syncFailure } from './git-errors.ts';
import { WORKTREE_DIRS } from '../shared/worktree-dirs.ts';
import { SAFE_REF } from '../shared/git-ref.ts';

/**
 * Control de versiones (spec 6): the git command line, without a shell, with every argument
 * checked and `--` before paths. Battuta writes to a repo only when the user asks (rule 2.2/5).
 */
export interface GitResult { ok: boolean; out: string; err: string }
export interface FileStatus { path: string; index: string; worktree: string; untracked: boolean }
export interface GitStatus {
  branch: string | null; upstream: string | null; ahead: number; behind: number; files: FileStatus[];
  /** Where «Subir» would make a branch that follows none yet (pushRemote); null when there is nowhere. */
  pushTo: string | null;
  /** «Abrir un PR en GitHub»: only for a pushed non-main branch on a GitHub remote. */
  prUrl: string | null;
}
export interface LogLine { graph: string; hash: string | null; subject: string; author: string; /** Commit time, ms since the epoch (the page writes it in its language). */ at: number; refs: string }

const git = () => gitBinary();

/** A path from `status` (relative to the folder), taken literally: no wildcards, no magic. */
const spec = (p: string) => `:(literal)${p}`;
/** A path the page may act on: relative, inside the folder, and never an option or a jump upwards. */
const safePath = (p: string) => p.length > 0 && !p.includes('\0') && !p.startsWith('-')
  && !p.startsWith('/') && !p.startsWith('\\') && !/^[A-Za-z]:[\\/]/.test(p)
  && !p.split(/[\\/]/).includes('..');

/** Variables that send git to another repository than the folder's. */
const REPO_ENV = ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX'];

export async function gitIn(cwd: string, args: string[], timeoutMs = 60_000, config: [string, string][] = [], extraEnv: Record<string, string> = {}): Promise<GitResult> {
  const g = await git();
  if (!g) return { ok: false, out: '', err: 'git-missing' };
  return new Promise((resolve) => {
    // No prompts, no optional locks (reading never rewrites .git/index), and no program the repo's
    // own config could start on a plain read (core.fsmonitor).
    const env: NodeJS.ProcessEnv = { ...withoutSecrets(), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes', ...extraEnv };
    // A person's git env: their ssh agent, ssh command and askpass are not the administrator's.
    if (extraEnv.GIT_CONFIG_COUNT !== undefined) for (const k of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_ASKPASS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[k];
    // The folder decides which repository: never one that Battuta's own environment points at.
    for (const k of REPO_ENV) delete env[k];
    execFile(g, [...config.flatMap(([k, v]) => ['-c', `${k}=${v}`]), '-c', 'core.fsmonitor=false', '-C', cwd, ...args], { timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, windowsHide: true, env }, (err, out, e) => {
      resolve({ ok: !err, out: out.toString(), err: e.toString() });
    });
  });
}

/**
 * The config a read-only call goes with, on top of git-head.ts's hardening:
 *
 * - Every filter driver the folder's own config names points at `false`, so `status` or `diff`
 *   cannot start one of its programs. With no scope named, git reads the worktree's own config too
 *   (`extensions.worktreeConfig`: `.git/config.worktree`), which an agent can write.
 * - The person's global ignores file is read again, as `status` had it before the hardening
 *   (git-head.ts turns every global path off): a file they ignore stays out of the panel.
 */
const sharedConfig = new AsyncLocalStorage<Map<string, Promise<[string, string][]>>>();

/**
 * One pass over a repository and its worktrees (listing them, sweeping them, counting what deleting
 * a project would lose): the config of each checkout is read once for the pass instead of once per
 * call, which was 3 to 4 times the cost of the git calls themselves. The
 * map lives no longer than the pass, so nothing is kept between two.
 */
export function inOnePass<T>(fn: () => Promise<T>): Promise<T> {
  return sharedConfig.run(new Map(), fn);
}

async function readConfig(cwd: string): Promise<[string, string][]> {
  const store = sharedConfig.getStore();
  if (!store) return readConfigNow(cwd);
  let p = store.get(cwd);
  if (!p) { p = readConfigNow(cwd); store.set(cwd, p); }
  return p;
}

async function readConfigNow(cwd: string): Promise<[string, string][]> {
  const out: [string, string][] = [];
  // Through hardenedGit: the same env (no system or global config) and the trusted `safe.directory`
  // values, so a repository of another user is read, and only it. With no scope named, git reads the
  // worktree's own config too (`extensions.worktreeConfig`: `.git/config.worktree`).
  const keys = await hardenedGit(cwd, ['config', '--includes', '-z', '--get-regexp', '^(filter\\..*\\.(clean|process|smudge|required)|merge\\..*\\.driver|diff\\..*\\.(textconv|command)|remote\\..*\\.(proxy|vcs))$'], { max: 8 * 1024 * 1024, timeoutMs: 10_000 });
  // Exit 1 with nothing is «no such key». Anything else (a broken config, a time-out, an answer cut
  // at `max`) means the list is not known: the read fails instead of going on with a program still
  // named in the part it did not see.
  if (!(keys.code === 0 || (keys.code === 1 && keys.out.length === 0))) throw new Error(keys.err.trim() || 'config-unreadable');
  // `key\nvalue\0` each: the key is kept whole (a subsection may have spaces). A filter points at
  // nothing, and not required; a merge driver or a textconv is left empty, which takes git back to
  // its own merge and to plain bytes; a remote's proxy or vcs helper is left empty, so a network
  // call starts neither. All of it wins over the repository's own values.
  for (const entry of keys.out.toString('utf8').split('\0').filter(Boolean)) {
    const nl = entry.indexOf('\n');
    if (nl > 0) { const key = entry.slice(0, nl); out.push([key, key.startsWith('filter.') ? 'false' : '']); }
  }
  const excludes = await globalExcludesFile(process.env);
  if (excludes) out.push(['core.excludesFile', excludes]);
  return out;
}

/** A read-only call with the hardening of git-head.ts: the folder's own config never names a program
 * it runs. `literal` false when the pathspecs are Battuta's own (`:(exclude)` in status). */
export async function gitRead(cwd: string, args: string[], o: { timeoutMs?: number; max?: number; literal?: boolean; extra?: [string, string][]; input?: Buffer } = {}): Promise<GitResult> {
  const config = await readConfig(cwd).catch((e: Error) => e);
  if (config instanceof Error) return { ok: false, out: '', err: config.message };
  const r = await hardenedGit(cwd, args, { max: o.max ?? 20 * 1024 * 1024, timeoutMs: o.timeoutMs ?? 60_000, config: [...config, ...(o.extra ?? [])], ...(o.literal === false ? { literal: false } : {}), ...(o.input ? { input: o.input } : {}) });
  return { ok: r.code === 0, out: r.out.toString('utf8'), err: r.code === 0 ? '' : r.err.trim() || 'git-failed' };
}

/** A read-only call whose config was resolved once (status asks git twice). */
async function readWith(cwd: string, args: string[], config: [string, string][], o: { timeoutMs?: number; max?: number; extra?: [string, string][]; literal?: boolean } = {}): Promise<GitResult> {
  const r = await hardenedGit(cwd, args, { max: o.max ?? 20 * 1024 * 1024, timeoutMs: o.timeoutMs ?? 60_000, config: [...config, ...(o.extra ?? [])], ...(o.literal === false ? { literal: false } : {}) });
  return { ok: r.code === 0, out: r.out.toString('utf8'), err: r.code === 0 ? '' : r.err.trim() || 'git-failed' };
}

/** A read-only call: the folder's own config never names a program it runs. */
async function readIn(cwd: string, args: string[], o: { timeoutMs?: number; max?: number; extra?: [string, string][] } = {}): Promise<GitResult> {
  return gitRead(cwd, args, o);
}

export async function status(cwd: string): Promise<GitStatus> {
  // Paths go from the folder, as the page's tree does: status names them from the repo
  // top, so the folder's own prefix is cut off, and a file outside the folder is not listed.
  // Battuta's worktrees folder is left out, as the cleanup does (worktrees.ts isClean): a worktree
  // with new files is someone's work in its own checkout, never a «new file» of this one to stage or
  // delete. The pathspecs are Battuta's own, so not literal.
  const config = await readConfig(cwd);
  const [r, prefix, remotes] = await Promise.all([
    readWith(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=dirty', '--', '.', ...WORKTREE_DIRS.map((d) => `:(top,exclude)${d}`)], config, { literal: false }),
    readWith(cwd, ['rev-parse', '--show-prefix'], config, { max: 64 * 1024 }),
    readWith(cwd, ['remote'], config, { max: 64 * 1024 }),
  ]);
  if (!r.ok) throw new Error(r.err || 'not-a-repo');
  const from = prefix.ok ? prefix.out.replace(/\r?\n$/, '') : '';
  const rel = (p: string) => from ? (p.startsWith(from) ? p.slice(from.length) : null) : p;
  const st: GitStatus = { branch: null, upstream: null, ahead: 0, behind: 0, files: [], pushTo: remotes.ok ? pushRemote(remotes.out) : null, prUrl: null };
  const parts = r.out.split('\0');
  for (let i = 0; i < parts.length; i++) {
    const line = parts[i]!;
    if (line.startsWith('# branch.head ')) st.branch = line.slice(14) === '(detached)' ? null : line.slice(14);
    else if (line.startsWith('# branch.upstream ')) st.upstream = line.slice(18);
    else if (line.startsWith('# branch.ab ')) { const m = line.match(/\+(\d+) -(\d+)/); if (m) { st.ahead = Number(m[1]); st.behind = Number(m[2]); } }
    else if (line.startsWith('1 ')) { const f = line.split(' '); const path = rel(f.slice(8).join(' ')); if (path) st.files.push({ path, index: f[1]![0]!, worktree: f[1]![1]!, untracked: false }); }
    else if (line.startsWith('2 ')) { const f = line.split(' '); const path = rel(f.slice(9).join(' ')); if (path) st.files.push({ path, index: f[1]![0]!, worktree: f[1]![1]!, untracked: false }); i++; }
    else if (line.startsWith('u ')) { const f = line.split(' '); const path = rel(f.slice(10).join(' ')); if (path) st.files.push({ path, index: 'U', worktree: 'U', untracked: false }); }
    else if (line.startsWith('? ')) { const path = rel(line.slice(2)); if (path) st.files.push({ path, index: '?', worktree: '?', untracked: true }); }
  }
  st.prUrl = await prUrlFor(cwd, st, config);
  return st;
}

/** A GitHub remote's compare page for opening a PR of `branch`, or null for any other remote. */
function githubPrUrl(url: string, branch: string): string | null {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url.trim());
  if (!m) return null;
  const encoded = branch.split('/').map(encodeURIComponent).join('/');
  return `https://github.com/${m[1]}/${m[2]}/compare/${encoded}?expand=1`;
}

async function prUrlFor(cwd: string, st: GitStatus, config: [string, string][]): Promise<string | null> {
  if (!st.branch || st.branch === 'main' || st.branch === 'master' || !st.upstream || st.ahead !== 0) return null;
  if (!SAFE_REF.test(st.branch)) return null;
  const remote = await readWith(cwd, ['config', '--get', `branch.${st.branch}.remote`], config, { max: 4096 });
  const name = remote.out.trim();
  if (!remote.ok || !SAFE_REF.test(name)) return null;
  const url = await readWith(cwd, ['config', '--get', `remote.${name}.url`], config, { max: 4096 });
  return url.ok ? githubPrUrl(url.out, st.branch) : null;
}

export async function stage(cwd: string, paths: string[]): Promise<GitResult> {
  if (!paths.length || !paths.every(safePath)) return { ok: false, out: '', err: 'bad-path' };
  return gitIn(cwd, ['add', '--', ...paths.map(spec)]);
}

export async function unstage(cwd: string, paths: string[]): Promise<GitResult> {
  if (!paths.length || !paths.every(safePath)) return { ok: false, out: '', err: 'bad-path' };
  return gitIn(cwd, ['restore', '--staged', '--', ...paths.map(spec)]);
}

/** Descartar (after the page confirms): back to what the index has; untracked files are not touched here. */
export async function discard(cwd: string, paths: string[]): Promise<GitResult> {
  if (!paths.length || !paths.every(safePath)) return { ok: false, out: '', err: 'bad-path' };
  return gitIn(cwd, ['restore', '--worktree', '--', ...paths.map(spec)]);
}

/**
 * Whether git knows who signs a commit here without guessing (author and committer, git-author.ts).
 * `git var` fails, whatever git's language, when it would have to guess; it runs nothing of the repository's.
 */
export async function hasAuthor(cwd: string, env: Record<string, string> = {}): Promise<boolean> {
  const [a, c] = await Promise.all([
    gitIn(cwd, ['var', 'GIT_AUTHOR_IDENT'], 15_000, [CONFIG_ONLY], env),
    gitIn(cwd, ['var', 'GIT_COMMITTER_IDENT'], 15_000, [CONFIG_ONLY], env),
  ]);
  return a.ok && c.ok;
}

/** «Hacer el commit»: never with a guessed author (`no-identity` instead, nothing written). */
export async function commit(cwd: string, message: string, env: Record<string, string> = {}): Promise<GitResult> {
  if (!message.trim()) return { ok: false, out: '', err: 'empty-message' };
  if (!(await hasAuthor(cwd, env))) return { ok: false, out: '', err: NO_IDENTITY };
  const r = await gitIn(cwd, ['commit', '-m', message], 60_000, [CONFIG_ONLY], env);
  // The author went away between the two calls: said the same way.
  return r.ok || (await hasAuthor(cwd, env)) ? r : { ok: false, out: '', err: NO_IDENTITY };
}

export async function diffFile(cwd: string, path: string, staged: boolean): Promise<GitResult> {
  if (!safePath(path)) return { ok: false, out: '', err: 'bad-path' };
  // Literal paths (git-head.ts's `--literal-pathspecs`): the path is a file's name, never magic.
  return readIn(cwd, ['diff', ...(staged ? ['--cached'] : []), '--relative', '--no-color', '--no-ext-diff', '--no-textconv', '--ignore-submodules=dirty', '--', path]);
}

const SEP = '\x1f';
/** History with its graph (spec 6). A signed commit is listed without verifying it (no gpg). */
export async function log(cwd: string, limit = 200): Promise<LogLine[]> {
  const r = await readIn(cwd, ['log', '--graph', '--all', `-n${Math.min(Math.max(1, limit), 2000)}`, '--no-show-signature', `--format=${SEP}%h${SEP}%s${SEP}%an${SEP}%ct${SEP}%D`],
    { extra: [['log.showSignature', 'false'], ['gpg.program', 'false']] });
  if (!r.ok) return [];
  return r.out.split('\n').filter(Boolean).map((line) => {
    const i = line.indexOf(SEP);
    if (i < 0) return { graph: line, hash: null, subject: '', author: '', at: 0, refs: '' };
    const [, hash = '', subject = '', author = '', ct = '0', refs = ''] = line.slice(i).split(SEP);
    return { graph: line.slice(0, i), hash, subject, author, at: Number(ct) * 1000, refs };
  });
}

/** The local main branch, main or master, whichever exists; null when neither does. */
async function localMain(cwd: string): Promise<string | null> {
  for (const name of ['main', 'master']) {
    if ((await readIn(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).ok) return name;
  }
  return null;
}

/** Local branches, current marked: one cheap read, with no merge check (that is done per delete). */
export async function branches(cwd: string): Promise<{ name: string; current: boolean }[]> {
  const r = await readIn(cwd, ['branch', '--format=%(HEAD)%(refname:short)'], { max: 1024 * 1024 });
  return r.ok ? r.out.split('\n').filter(Boolean).map((l) => ({ current: l.startsWith('*'), name: l.slice(1) })) : [];
}

export async function switchBranch(cwd: string, name: string, create: boolean): Promise<GitResult> {
  if (!SAFE_REF.test(name)) return { ok: false, out: '', err: 'bad-ref' };
  return gitIn(cwd, ['switch', ...(create ? ['-c'] : []), name]);
}

/**
 * Deletes a local branch only after checking again that it is merged into main (normal or as a
 * squash). `-D` follows because `-d` would compare against the current branch, not main, and fail
 * from any other branch that does not contain the work. The current branch and an unmerged one are
 * refused before git touches anything.
 */
export async function deleteBranch(cwd: string, name: string): Promise<GitResult> {
  if (!SAFE_REF.test(name)) return { ok: false, out: '', err: 'bad-ref' };
  const current = (await readIn(cwd, ['branch', '--show-current'])).out.trim();
  if (current === name) return { ok: false, out: '', err: 'current-branch' };
  const main = await localMain(cwd);
  if (!main || name === 'main' || name === 'master') return { ok: false, out: '', err: 'not-merged' };
  if (!(await readIn(cwd, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).ok) return { ok: false, out: '', err: 'not-merged' };
  const normal = await readIn(cwd, ['branch', '--merged', main, '--format=%(refname:short)']);
  const mergedNormally = normal.ok && normal.out.split('\n').map((l) => l.trim()).includes(name);
  if (!mergedNormally) {
    // Imported here because git-squash reads through git-ops: neither may load the other first.
    const { squashedInto } = await import('./git-squash.ts');
    if (!(await squashedInto(cwd, name, main))) return { ok: false, out: '', err: 'not-merged' };
  }
  return gitIn(cwd, ['branch', '-D', '--', name]);
}

/**
 * The three network calls are the person's (a button in the panel), but the folder's own config
 * could name a remote `ext::…`, which git runs as a shell command, and fetch also runs on read-only
 * scopes. Battuta runs no shell: that protocol stays off here, whatever the folder
 * says. The folder's `core.sshCommand` and `credential.helper` stay out too: Battuta's own reset wins
 * over them, and the person's own (their config, their GIT_SSH_COMMAND) is applied after it — their
 * ssh and their credential helper work, a program named by the folder never runs.
 */
export const NETWORK: [string, string][] = [['protocol.ext.allow', 'never']];
/**
 * `--upload-pack` and `--receive-pack` name the helper explicitly, which wins over
 * `remote.<x>.uploadpack` / `remote.<x>.receivepack` of the folder's own config: a local remote
 * could name any program there, and «Traer» also runs on read-only scopes.
 */
export const UPLOAD_PACK = '--upload-pack=git-upload-pack';
export const RECEIVE_PACK = '--receive-pack=git-receive-pack';
/** The helper pinned on the command line: what a remote could name in the folder's config wins no more. */
function pinned(args: string[]): string[] {
  const [op = ''] = args;
  if ((op === 'fetch' || op === 'pull') && !args.includes(UPLOAD_PACK)) return [op, UPLOAD_PACK, ...args.slice(1)];
  if (op === 'push' && !args.includes(RECEIVE_PACK)) return [op, RECEIVE_PACK, ...args.slice(1)];
  return args;
}

/**
 * A network call of the person's (fetch, pull, push), hardened as a read is: no `ext::` shell, the
 * upload/receive helper pinned, and the folder's own config never names a program it runs (a
 * remote proxy, a vcs helper, a filter). Any call site added later gets all of it without asking.
 */
export async function gitNetwork(cwd: string, args: string[], timeoutMs = 120_000, extra: [string, string][] = [], personConfig?: [string, string][], personGhDir?: string): Promise<GitResult> {
  const config = await readConfig(cwd).catch((e: Error) => e);
  if (config instanceof Error) return { ok: false, out: '', err: config.message };
  const r = await hardenedGit(cwd, pinned(args), { max: 20 * 1024 * 1024, timeoutMs, config: [...config, ...NETWORK, ...extra], network: true, ...(personConfig ? { personConfig } : {}), ...(personGhDir ? { personGhDir } : {}) });
  return { ok: r.code === 0, out: r.out.toString('utf8'), err: r.code === 0 ? '' : r.err.trim() || 'git-failed' };
}
export const fetch = (cwd: string, personConfig?: [string, string][], personGhDir?: string) => gitNetwork(cwd, ['fetch', '--prune'], 120_000, [], personConfig, personGhDir);
export const pull = (cwd: string, personConfig?: [string, string][], personGhDir?: string) => gitNetwork(cwd, ['pull', '--ff-only'], 120_000, [], personConfig, personGhDir);
/**
 * The remote a branch's first push goes to: `origin` when there is one, else the only remote there is.
 * With several and none called origin, Battuta does not guess (null), nor with none.
 */
export function pushRemote(remoteList: string): string | null {
  const names = remoteList.split('\n').map((l) => l.trim()).filter((l) => l && SAFE_REF.test(l));
  return names.includes('origin') ? 'origin' : names.length === 1 ? names[0]! : null;
}

/**
 * «Subir». A branch that follows a remote one: as before (`git push`). One that follows none yet: made
 * on the remote under its own name and followed from then on (`push --set-upstream <remote>
 * HEAD:refs/heads/<branch>`). Never forced: a remote branch of that name with other work refuses it, as
 * git does, and stays as it was. `no-branch` on a detached HEAD, `no-remote` with nowhere to push.
 */
export interface PushResult extends GitResult {
  /** Why it failed, among the usual reasons (git-errors.ts), `hook-refused` or `timeout`; absent when not known. */
  why?: string;
}

/**
 * Where «Subir» sends the current branch, always named (never a bare `git push`, which a repository's
 * `remote.<x>.push` could turn into a forced push of every branch): the remote branch it follows, from
 * `branch.<b>.remote` and `branch.<b>.merge`; or, following none yet, the same name on pushRemote.
 */
async function pushTarget(cwd: string, st: GitStatus): Promise<{ remote: string; ref: string; setUpstream: boolean } | { err: string }> {
  if (!st.branch || !SAFE_REF.test(st.branch)) return { err: 'no-branch' };
  if (st.upstream) {
    const [remote, merge] = await Promise.all([gitRead(cwd, ['config', '--get', `branch.${st.branch}.remote`]), gitRead(cwd, ['config', '--get', `branch.${st.branch}.merge`])]);
    const r = remote.out.trim();
    const m = merge.out.trim();
    if (!remote.ok || !merge.ok || !SAFE_REF.test(r) || !/^refs\/heads\/./.test(m) || !SAFE_REF.test(m)) return { err: 'no-remote' };
    return { remote: r, ref: m, setUpstream: false };
  }
  if (!st.pushTo) return { err: 'no-remote' };
  return { remote: st.pushTo, ref: `refs/heads/${st.branch}`, setUpstream: true };
}

export async function push(cwd: string, o: { hooks?: boolean; timeoutMs?: number; personConfig?: [string, string][]; ghDir?: string } = {}): Promise<PushResult> {
  const st = await status(cwd).catch(() => null);
  if (!st) return { ok: false, out: '', err: 'not-a-repo' };
  const t = await pushTarget(cwd, st);
  if ('err' in t) return { ok: false, out: '', err: t.err };
  const target = ['--', t.remote, `HEAD:${t.ref}`];
  // A mirror remote would push every ref and delete the rest: off for this push, which names its one ref.
  const own: [string, string][] = [[`remote.${t.remote}.mirror`, 'false']];
  if (!o.hooks) {
    const r = await gitNetwork(cwd, ['push', ...(t.setUpstream ? ['--set-upstream'] : []), ...target], 120_000, own, o.personConfig, o.ghDir);
    const why = r.ok ? null : syncFailure(r.err);
    return why ? { ...r, why } : r;
  }
  const r = await pushWithHooks(cwd, ['push', ...(t.setUpstream ? ['--set-upstream'] : []), ...target], own, o.timeoutMs ?? PUSH_WITH_HOOKS_MS, o.personConfig, o.ghDir);
  if (r.ok) return r;
  if (r.timedOut) return { ...r, why: 'timeout' };
  // Why, in words that do not depend on the person's language: the same push as a dry run that runs
  // nothing of the repository's and speaks English. It goes through: a hook said no. It does not: why.
  const dry = await gitNetwork(cwd, ['push', '--dry-run', ...target], 120_000, own, o.personConfig, o.ghDir);
  const why = dry.ok ? 'hook-refused' : syncFailure(dry.err) ?? syncFailure(r.err);
  return why ? { ...r, why } : r;
}

/** How long a push with the repository's hooks may take: a pre-push hook may run a long check. */
export const PUSH_WITH_HOOKS_MS = 2 * 60 * 60_000;
/** What is kept of what a push with hooks printed: its end, where a check says what failed. */
const PUSH_TAIL = 64 * 1024;

/**
 * «Subir» in a repository its person trusts, as git does it: with the person's own git
 * config, credentials and ssh, and the repository's hooks, so a pre-push hook (a project's check before
 * every push) runs and can say no. What stays Battuta's: no `ext::` shell and the receive-pack helper
 * pinned (NETWORK, pinned), only the named branch (`push.default=simple`), and no submodule pushed along
 * (its own hooks and config are not what the person trusted). Its own process group, so that past
 * `timeoutMs` the hook goes with everything it started; only the end of its output is kept, so a long
 * test run never cuts it short.
 */
async function pushWithHooks(cwd: string, args: string[], own: [string, string][], timeoutMs: number, personConfig?: [string, string][], personGhDir?: string): Promise<GitResult & { timedOut?: boolean }> {
  const g = await git();
  if (!g) return { ok: false, out: '', err: 'git-missing' };
  const config: [string, string][] = [...NETWORK, ['push.default', 'simple'], ['push.recurseSubmodules', 'no'], ['submodule.recurse', 'false'], ['core.fsmonitor', 'false'], ...own];
  const env: NodeJS.ProcessEnv = { ...withoutSecrets(), GIT_TERMINAL_PROMPT: '0', ...(personConfig ? {} : { GIT_SSH_COMMAND: process.env.GIT_SSH_COMMAND ?? 'ssh -o BatchMode=yes' }) };
  if (personConfig) {
    for (const k of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_ASKPASS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[k];
    for (const k of Object.keys(env)) if (/^GIT_CONFIG_/.test(k)) delete env[k];
    // The person's config by environment, not `-c`: a key may carry an «=» (url.<base>.insteadOf).
    Object.assign(env, configEnv([...personConfig, ...(await safeDirectories()).map((v): [string, string] => ['safe.directory', v])]));
    env.GIT_CONFIG_GLOBAL = gitNowhere().file;
    env.GIT_CONFIG_NOSYSTEM = '1';
    if (personGhDir) env.GH_CONFIG_DIR = personGhDir;
  }
  for (const k of REPO_ENV) delete env[k];
  const group = process.platform !== 'win32';
  return new Promise((done) => {
    const child = spawn(g, [...config.flatMap(([k, v]) => ['-c', `${k}=${v}`]), '-C', cwd, ...pinned(args)], { env, stdio: ['ignore', 'pipe', 'pipe'], detached: group, windowsHide: true });
    let out = '';
    let err = '';
    const keep = (s: string, c: Buffer) => (s + c.toString('utf8')).slice(-PUSH_TAIL);
    child.stdout!.on('data', (c: Buffer) => { out = keep(out, c); });
    child.stderr!.on('data', (c: Buffer) => { err = keep(err, c); });
    let timedOut = false;
    const timer = setTimeout(() => {
      timedOut = true;
      // The whole group: the hook and what it started (a test runner), not only git.
      if (group && child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } }
      else if (child.pid) execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, env: withoutSecrets() }, () => {});
    }, timeoutMs);
    child.on('error', (e) => { clearTimeout(timer); done({ ok: false, out, err: e.message }); });
    child.on('close', (code) => { clearTimeout(timer); done({ ok: code === 0 && !timedOut, out, err, ...(timedOut ? { timedOut } : {}) }); });
  });
}

/** Submodules looked at per checkout and levels deep: past it, not known (so not clean). */
const SUBMODULES_MAX = 20;
const SUBMODULE_DEPTH = 3;

/** Whether each index had gitlinks, with its stamp (mtime and size): a new gitlink changes it. */
const gitlinksSeen = new Map<string, { stamp: string; has: boolean }>();

/** A checkout's index: `.git/index`, or the git dir a worktree's `.git` file names. Null if not known. */
async function indexOf(cwd: string): Promise<string | null> {
  const dot = resolve(cwd, '.git');
  const marker = await lstat(dot).catch(() => null);
  if (!marker) return null;
  if (marker.isDirectory()) return resolve(dot, 'index');
  if (!marker.isFile()) return null;
  const text = await readFile(dot, 'utf8').catch(() => '');
  const m = /^gitdir:\s*(.+)$/m.exec(text);
  return m ? resolve(cwd, m[1]!.trim(), 'index') : null;
}

/**
 * Whether this checkout's index has any gitlink (mode 160000), asked once per index stamp: every
 * clean worktree otherwise paid a git call per look just to find out. Null
 * when it cannot be told.
 */
async function indexHasGitlinks(cwd: string): Promise<boolean | null> {
  const index = await indexOf(cwd);
  if (!index) return null;
  const st = await stat(index).catch(() => null);
  if (!st) return null;
  const stamp = `${st.mtimeMs}:${st.size}`;
  const seen = gitlinksSeen.get(index);
  if (seen && seen.stamp === stamp) return seen.has;
  const r = await gitRead(cwd, ['ls-files', '--stage', '-z'], { max: 16 * 1024 * 1024 });
  if (!r.ok) return null;
  const has = /(^|\0)160000 /.test(r.out);
  if (gitlinksSeen.size > 512) gitlinksSeen.clear();
  gitlinksSeen.set(index, { stamp, has });
  return has;
}

/** Its immediate submodules, as paths relative to it, from the 160000 entries of the index (no git runs inside them). */
async function submodulePaths(cwd: string): Promise<string[] | null> {
  const r = await gitRead(cwd, ['ls-files', '--stage', '-z'], { max: 16 * 1024 * 1024 });
  if (!r.ok) return null;
  const out: string[] = [];
  for (const entry of r.out.split('\0').filter(Boolean)) {
    const tab = entry.indexOf('\t');
    if (tab < 0 || !entry.startsWith('160000 ')) continue;
    out.push(entry.slice(tab + 1));
    if (out.length > SUBMODULES_MAX) return null;
  }
  return out;
}

/**
 * Whether the submodules of `cwd` hold uncommitted work. Their own `.git/config` is out of reach of
 * the hardening of the superproject (git reads it inside each one), so each initialized submodule is
 * read here with the same hardening, which neutralises its own config. An uninitialised
 * submodule holds nothing of the person's: clean. What cannot be told is `unknown`, never clean.
 */
export async function submodulesState(cwd: string, depth = 0): Promise<'clean' | 'dirty' | 'unknown'> {
  // The gitlinks come from the index, never from `.gitmodules`: a 160000 entry can be there without
  // that file (an agent, a tool), and skipping it hid work inside a checkout.
  // With none, there is nothing to look at (asked once per index stamp).
  const any = await indexHasGitlinks(cwd);
  if (any === false) return 'clean';
  if (any === null) return 'unknown';
  const paths = await submodulePaths(cwd);
  if (paths === null) return 'unknown';
  for (const rel of paths) {
    const dir = resolve(cwd, rel);
    // Initialized: a `.git` folder (or the `.git` file a worktree keeps its git dir in).
    const marker = await lstat(resolve(dir, '.git')).catch(() => null);
    if (!marker) continue;
    if (depth >= SUBMODULE_DEPTH) return 'unknown';
    const r = await gitRead(dir, ['status', '--porcelain=v1', '-z', '--untracked-files=all', '--ignore-submodules=dirty', '--', '.']);
    if (!r.ok) return 'unknown';
    if (r.out.length) return 'dirty';
    const inner = await submodulesState(dir, depth + 1);
    if (inner !== 'clean') return inner;
  }
  return 'clean';
}

/** Every file git knows in a folder (tracked and new, not ignored), for ⌘K (spec 6). */
export async function listFiles(cwd: string, max = 50_000): Promise<string[]> {
  const r = await readIn(cwd, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { timeoutMs: 20_000 });
  return r.ok ? r.out.split('\0').filter(Boolean).slice(0, max) : [];
}
