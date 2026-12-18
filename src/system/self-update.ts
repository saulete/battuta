import { execFile, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath, writeFile, open } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { z } from 'zod';
import { gitIn, gitNetwork, type GitResult } from './git-ops.ts';
import { SAFE_REF } from '../shared/git-ref.ts';
import { which, withoutSecrets } from './exec.ts';
import { cmdInvocation } from './win-cmd.ts';
import { readJson, writeJsonAtomic } from './store.ts';
import { readBuildStamp } from './build-stamp.ts';
import type { SelfUpdateCommit, SelfUpdateRefusal, SelfUpdateResult, SelfUpdateSaved, SelfUpdateSwitch, SelfUpdateTarget } from '../shared/api.ts';

/**
 * Actualizar Battuta desde Battuta: the git side and the commands, for the checkout Battuta
 * runs from (recognised as the folder of the running code, never by name: rule 2.1). The decisions
 * (when, waiting until free) are in core/self-update.ts; the restart and the rollback, in the helper.
 */

export interface Facts {
  refusal: SelfUpdateRefusal | null;
  detail: string | null;
  branch: string | null;
  head: SelfUpdateCommit | null;
  /** The commit Battuta started with: what a rollback goes back to. */
  running: SelfUpdateCommit | null;
  target: SelfUpdateTarget | null;
  saved: SelfUpdateSaved[];
  /** main has commits the origin does not: going back must park them (never lose them). */
  local: boolean;
  /** On another branch: what «Volver a main» needs; null otherwise. */
  switchTo: SelfUpdateSwitch | null;
}

/** What the checkout was when this process started, taken once at start. */
export interface StartState {
  sha: string | null;
  /** Uncommitted changes then in what runs (the server, its dependencies). */
  dirty: string[];
}
export interface StepResult { ok: boolean; detail: string }

/** A full or abbreviated commit id: nothing an option or a revision expression could hide in. */
const SHA = /^[0-9a-f]{7,64}$/;
/** The commit this process started with, kept on a local ref so a rewritten branch cannot take it. */
const PREVIOUS = 'refs/battuta/previous';

/** The return point of one worktree (its top, resolved), never shared with another. */
export async function previousRef(root: string): Promise<string> {
  const top = await realpath(root).catch(() => root);
  return `${PREVIOUS}/${createHash('sha256').update(top).digest('hex').slice(0, 16)}`;
}
const SEP = '\x1f';
const tail = (s: string, n = 2000) => (s.length > n ? s.slice(-n) : s).trim();

/** What a set of changed paths needs. The page imports src/shared, so a server change rebuilds it too. */
export function classify(files: string[]): { install: boolean; build: boolean; restart: boolean } {
  const install = files.some((f) => f === 'package.json' || f === 'package-lock.json');
  const restart = install || files.some((f) => f.startsWith('src/'));
  const build = restart || files.some((f) => f.startsWith('web/') || f.startsWith('scripts/'));
  return { install, build, restart };
}

async function commitOf(root: string, rev: string): Promise<SelfUpdateCommit | null> {
  const r = await gitIn(root, ['log', '-n1', `--format=%H${SEP}%s${SEP}%ct`, rev, '--']);
  if (!r.ok || !r.out.trim()) return null;
  const [sha = '', subject = '', ct = '0'] = r.out.trim().split(SEP);
  return { sha, subject, at: Number(ct) * 1000 };
}

const trackedChanges = async (root: string): Promise<string[]> =>
  (await gitIn(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no'])).out.split('\0').filter(Boolean).map((l) => l.slice(3));

/** A git call as startState runs it (tests pass one that reports a time-out). */
export type GitRun = (cwd: string, args: string[], timeoutMs?: number) => Promise<GitResult>;

/** Taken once when Battuta starts: the commit it runs, and any uncommitted change in what runs. */
export async function startState(root: string, timeoutMs = 5000, run: GitRun = gitIn): Promise<StartState> {
  // At start, before anything listens: a stuck git (a huge repo, a network mount) does not hold
  // Battuta up. Not known in time: `sha` null, and an update says why it cannot go back.
  const unknown: StartState = { sha: null, dirty: [] };
  // Not the top of a checkout (inspect says not-git): nothing of a repo around it is read.
  const top = await run(root, ['rev-parse', '--show-toplevel'], timeoutMs);
  const [a, b] = top.ok ? await Promise.all([realpath(top.out.trim()).catch(() => ''), realpath(root).catch(() => root)]) : ['', root];
  if (!a || a !== b) return unknown;
  const head = await run(root, ['rev-parse', '--verify', '--quiet', 'HEAD'], timeoutMs);
  const sha = head.ok ? head.out.trim() || null : null;
  if (!sha) return unknown;
  const st = await run(root, ['status', '--porcelain=v1', '-z', '--untracked-files=no'], timeoutMs);
  if (!st.ok) return unknown;
  return { sha, dirty: st.out.split('\0').filter(Boolean).map((l) => l.slice(3)).filter((f) => classify([f]).restart) };
}

const commitsIn = async (root: string, range: string): Promise<SelfUpdateCommit[]> =>
  (await gitIn(root, ['log', '-n20', `--format=%H${SEP}%s${SEP}%ct`, range, '--'])).out.split('\n').filter(Boolean)
    .map((l) => { const [sha = '', subject = '', ct = '0'] = l.split(SEP); return { sha, subject, at: Number(ct) * 1000 }; });
const countIn = async (root: string, range: string): Promise<number> => Number((await gitIn(root, ['rev-list', '--count', range, '--'])).out.trim()) || 0;
const changedFiles = async (root: string, a: string, b: string): Promise<string[]> =>
  a === b ? [] : (await gitIn(root, ['diff', '--name-only', '-z', a, b, '--'])).out.split('\0').filter(Boolean);
const isAncestor = async (root: string, a: string, b: string): Promise<boolean> => (await gitIn(root, ['merge-base', '--is-ancestor', a, b])).ok;
const meet = async (root: string, a: string, ref: string): Promise<string | null> => {
  const r = await gitIn(root, ['merge-base', a, ref]);
  return r.ok ? r.out.trim() || null : null;
};

/**
 * Where the recipe of a saved ref starts: the newest of where it meets `from` and where it meets
 * the origin. A commit outside main (a rewritten history) would make `from..ref` replay that whole
 * history; what the origin already has must not be copied back either.
 */
export async function savedBase(root: string, from: string, ref: string, fallbackUp: string | null = null): Promise<string | null> {
  const direct = (await gitIn(root, ['rev-parse', '--verify', '--quiet', '@{upstream}'])).out.trim();
  const up = direct || fallbackUp;
  const [h, u] = await Promise.all([meet(root, from, ref), up ? meet(root, up, ref) : Promise.resolve(null)]);
  return h && u ? ((await isAncestor(root, h, u)) ? u : h) : h ?? u;
}

/**
 * The branch's commits are in main — local main, or the origin's (a PR merged but not pulled yet).
 * A false answer only warns on the page; it never stops the switch or loses the branch.
 */
async function mergedInMain(root: string, branch: string, main: string, remote: string): Promise<boolean> {
  if (await isAncestor(root, branch, main)) return true;
  return isAncestor(root, branch, `${remote || 'origin'}/${main}`);
}

const NOTHING = { install: false, build: false, restart: false };

/**
 * The commit the page in web/dist was built from. No stamp (an older build): taken as built with
 * the code that started. Null: not any commit main has (built with changes, or elsewhere): rebuild.
 */
async function pageBase(root: string, started: string, head: string): Promise<string | null> {
  const s = await readBuildStamp(join(root, 'web', 'dist'));
  if (!s) return started;
  if (s.dirty || !s.commit || !SHA.test(s.commit)) return null;
  return s.commit === head || (await isAncestor(root, s.commit, head)) ? s.commit : null;
}

/**
 * What there is to apply and what it takes, counted from what Battuta runs (`started`) and from the
 * page it hands out (`page`), not from the checkout: a `git pull` by hand without a
 * restart left the server, or the page, behind the checkout.
 */
async function targetOf(root: string, head: SelfUpdateCommit, started: string, page: string | null, behind: number): Promise<SelfUpdateTarget | null> {
  // Already in the checkout and not in use.
  const server = started === head.sha ? NOTHING : classify(await changedFiles(root, started, 'HEAD'));
  const pageBehind = page === null || (page !== head.sha && classify(await changedFiles(root, page, 'HEAD')).build);
  let unapplied = 0;
  let unappliedCommits: SelfUpdateCommit[] = [];
  if (server.restart || pageBehind) {
    // From the oldest of the two that is behind: the server's commit, the page's, or where they meet.
    let base = !server.restart ? page ?? started
      : pageBehind && page ? (await gitIn(root, ['merge-base', started, page])).out.trim() || started : started;
    // A running commit outside the checkout's line (a rewritten history): count from what both
    // have, so the list shows the commit the update will run, not an empty page-only reason.
    if (!(await isAncestor(root, started, 'HEAD'))) base = (await meet(root, started, 'HEAD')) ?? base;
    [unapplied, unappliedCommits] = await Promise.all([countIn(root, `${base}..HEAD`), commitsIn(root, `${base}..HEAD`)]);
  }
  if (behind === 0 && !server.restart && !pageBehind) return null;
  if (behind === 0) {
    return { ...head, behind: 0, commits: [], unapplied, unappliedCommits, install: server.install, build: true, restart: server.restart };
  }
  const tip = await commitOf(root, '@{upstream}');
  if (!tip) return null;
  const all = classify(await changedFiles(root, started, '@{upstream}'));
  const pageAll = page === null || classify(await changedFiles(root, page, '@{upstream}')).build;
  return {
    ...tip, behind, commits: await commitsIn(root, 'HEAD..@{upstream}'), unapplied, unappliedCommits,
    // A server change rebuilds the page too (it uses src/shared), and a rollback rebuilds the old one.
    install: all.install, build: all.restart || pageAll, restart: all.restart,
  };
}

/**
 * Where the checkout stands against its origin, and against what Battuta runs (`start`, taken when
 * it started; without it, the checkout's HEAD). `fetch` asks the origin first (the periodic check
 * and «Buscar ahora»); without it, what the last fetch brought. Every refusal comes with its reason.
 */
export async function inspect(root: string, fetch: boolean, start?: StartState): Promise<Facts> {
  const none: Facts = { refusal: 'not-git', detail: null, branch: null, head: null, running: null, target: null, saved: [], local: false, switchTo: null };
  const top = await gitIn(root, ['rev-parse', '--show-toplevel']);
  if (!top.ok) return none;
  // The folder Battuta runs from must be the top of its repo: a copy inside another repo is not a checkout.
  const [a, b] = await Promise.all([realpath(top.out.trim()).catch(() => ''), realpath(root).catch(() => root)]);
  if (!a || a !== b) return none;
  const branch = (await gitIn(root, ['symbolic-ref', '--quiet', '--short', 'HEAD'])).out.trim() || null;
  const head = await commitOf(root, 'HEAD');
  const facts: Facts = { refusal: null, detail: null, branch, head, running: head, target: null, saved: [], local: false, switchTo: null };
  const remote = branch ? (await gitIn(root, ['config', '--get', `branch.${branch}.remote`])).out.trim() : '';
  const remoteHead = (await gitIn(root, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote || 'origin'}/HEAD`])).out.trim();
  const main = remoteHead.includes('/') ? remoteHead.slice(remoteHead.indexOf('/') + 1) : 'main';
  // Detached (a rollback outside main): no @{upstream}; the origin's main is the line saved refs meet.
  facts.saved = await savedRefs(root, `refs/remotes/${remote || 'origin'}/${main}`);
  const dirty = await trackedChanges(root);
  // Another branch: says which, and what «Volver a main» needs. It is offered only
  // with a clean worktree; if the branch is not merged, the page warns that its work stays in it.
  if (branch !== main) {
    const merged = branch ? await mergedInMain(root, branch, main, remote) : false;
    return { ...facts, refusal: 'branch', detail: branch ?? 'HEAD', switchTo: { branch: branch ?? 'HEAD', main, merged, dirty } };
  }
  const upstream = await gitIn(root, ['rev-parse', '--verify', '--quiet', '@{upstream}']);
  if (!remote || !upstream.ok) return { ...facts, refusal: 'no-upstream', detail: branch };
  // Offline: what the last fetch brought is still shown, with the refusal next to it.
  const fetched = fetch ? await gitNetwork(root, ['fetch', '--quiet', '--no-tags', '--', remote], 60_000) : null;
  const counts = (await gitIn(root, ['rev-list', '--left-right', '--count', 'HEAD...@{upstream}'])).out.trim().split(/\s+/).map(Number);
  const [ahead = 0, behind = 0] = counts;
  facts.local = ahead > 0;
  if (!head) return { ...facts, refusal: 'not-git' };
  // What Battuta runs. Started with changes in what runs: there is no commit to go back to. A
  // commit the branch no longer has is kept on its own ref, so the update still goes and can return.
  const list = (xs: string[]) => xs.slice(0, 5).join(', ') + (xs.length > 5 ? ' …' : '');
  let startRefusal: { refusal: SelfUpdateRefusal; detail: string } | null = null;
  let started = head.sha;
  if (start) {
    const running = start.sha && SHA.test(start.sha) ? await commitOf(root, start.sha) : null;
    facts.running = running;
    // Not read at start (git did not answer in time): not known, which is not «gone».
    if (!start.sha) startRefusal = { refusal: 'started-unknown', detail: '' };
    else if (start.dirty.length) startRefusal = { refusal: 'started-dirty', detail: list(start.dirty) };
    else if (!running) startRefusal = { refusal: 'started-gone', detail: start.sha.slice(0, 7) };
    else {
      // The ref is written by a check before any update, and is checked again here. It is per
      // worktree: another worktree's return point is not overwritten. Only a commit that is nowhere
      // else needs it; a read-only checkout still updates when the commit is on main.
      const previous = await previousRef(root);
      const pinned = (await gitIn(root, ['rev-parse', '--verify', '--quiet', previous])).out.trim() === running.sha;
      if (!pinned) {
        const yes = await gitIn(root, ['update-ref', previous, running.sha]);
        if (!yes.ok && !(await isAncestor(root, running.sha, 'HEAD'))) startRefusal = { refusal: 'started-gone', detail: start.sha.slice(0, 7) };
      }
      started = running.sha;
    }
  }
  facts.target = await targetOf(root, head, started, startRefusal ? head.sha : await pageBase(root, started, head.sha), behind);
  if (dirty.length) return { ...facts, refusal: 'dirty', detail: list(dirty) };
  if (ahead > 0 && behind > 0) return { ...facts, refusal: 'diverged', detail: `${ahead}/${behind}` };
  if (startRefusal) return { ...facts, ...startRefusal };
  // Last: without network what the last fetch brought can still be applied (the forward is local).
  if (fetched && !fetched.ok) return { ...facts, refusal: 'offline', detail: tail(fetched.err, 300) };
  return facts;
}

const SAVED = 'refs/battuta/saved/';

/**
 * Commits an update parked before going back (`refs/battuta/saved/<time>-<commit>`), with where the
 * recipe `git cherry-pick <base>..<ref>` starts, worked out now and not from the name: the
 * newest of where the ref meets main and where it meets the origin. So it brings back exactly what
 * is in neither, whatever happened since (a retry that went forward again, a session commit, a
 * later update); with the origin's commits it would copy them onto main and part it from the
 * origin. Already all in main: `base` is the ref itself, and the recipe brings nothing.
 */
async function savedRefs(root: string, fallbackUp: string | null = null): Promise<SelfUpdateSaved[]> {
  const r = await gitIn(root, ['for-each-ref', '--format=%(refname)', SAVED]);
  if (!r.ok) return [];
  const refs = r.out.split('\n').filter(Boolean);
  if (!refs.length) return [];
  return Promise.all(refs.map(async (ref) => {
    const base = await savedBase(root, 'HEAD', ref, fallbackUp);
    return { ref, base: base ?? /-([0-9a-f]{7,64})$/.exec(ref)?.[1] ?? '' };
  }));
}

/** Keeps HEAD on a ref of its own, so going back never throws away a commit made meanwhile. */
export async function parkHead(root: string, base: string): Promise<string | null> {
  if (!SHA.test(base)) return null;
  const ref = `${SAVED}${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')}-${base.slice(0, 7)}`;
  const r = await gitIn(root, ['update-ref', ref, 'HEAD']);
  return r.ok ? ref : null;
}

/** Drops a parked ref, only if it still points at `sha` (git checks it in the same step). */
export async function unparkRef(root: string, ref: string, sha: string): Promise<boolean> {
  if (!ref.startsWith(SAVED) || !/^[\w./-]+$/.test(ref) || ref.includes('..') || !SHA.test(sha)) return false;
  return (await gitIn(root, ['update-ref', '-d', ref, sha])).ok;
}

/** The commit the checkout is on now. */
export async function headOf(root: string): Promise<string | null> {
  const r = await gitIn(root, ['rev-parse', '--verify', '--quiet', 'HEAD']);
  return r.ok ? r.out.trim() || null : null;
}

/**
 * «Volver a main»: only the branch, never an update nor a restart. `git switch` refuses
 * a dirty worktree; the caller checks first and says which files. The detail is git's last lines.
 */
export async function switchToMain(root: string, main: string): Promise<StepResult> {
  if (!SAFE_REF.test(main)) return { ok: false, detail: 'bad-branch' };
  const r = await gitIn(root, ['switch', '--quiet', main], 30_000);
  return { ok: r.ok, detail: tail(r.err || r.out) };
}

/** Only forward, and only to the commit the page showed. */
export async function fastForward(root: string, sha: string): Promise<StepResult> {
  if (!SHA.test(sha)) return { ok: false, detail: 'bad-sha' };
  const r = await gitIn(root, ['merge', '--ff-only', '--quiet', sha], 120_000);
  return { ok: r.ok, detail: tail(r.err || r.out) };
}

/** Back to the commit Battuta ran before. Not an ancestor of HEAD: detached, never moving the branch back. */
export async function resetTo(root: string, sha: string): Promise<StepResult & { detached?: boolean }> {
  if (!SHA.test(sha)) return { ok: false, detail: 'bad-sha' };
  // A rewritten history left `main` on new commits: resetting to the old one would move the branch
  // back over it. Detached, the old version runs and `main` stays available for «Volver a main».
  const onBranch = await isAncestor(root, sha, 'HEAD');
  const back = onBranch
    ? await gitIn(root, ['reset', '--quiet', '--keep', sha], 120_000)
    : await gitIn(root, ['checkout', '--quiet', '--detach', sha], 120_000);
  return { ok: back.ok, detail: tail(back.err || back.out), ...(onBranch ? {} : { detached: true }) };
}

/**
 * A command in the checkout. The detail is the end of what it said. A `.cmd` on Windows goes
 * through cmd.exe with the executable quoted (win-cmd.ts): it may live under a path with spaces.
 */
export function runCommand(root: string, cmd: string[], timeoutMs = 15 * 60_000, env: Record<string, string> = {}): Promise<StepResult> {
  const [file, ...args] = cmd;
  if (!file) return Promise.resolve({ ok: false, detail: 'no-command' });
  const inv = cmdInvocation(file, args);
  return new Promise((resolve) => {
    execFile(inv.file, inv.args, { cwd: root, timeout: timeoutMs, maxBuffer: 20 * 1024 * 1024, windowsHide: true, ...(inv.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}), env: { ...withoutSecrets(), ...env } }, (err, out, e) => {
      resolve({ ok: !err, detail: tail(`${out.toString()}\n${e.toString()}${err && !e.toString() ? `\n${err.message}` : ''}`) });
    });
  });
}

export interface Commands { install: string[]; build: string[]; start: string[] }

/**
 * `npm ci` and the page build in the checkout, and how Battuta starts in the background: always its
 * own `main` (the running code's), whatever checkout is being updated.
 */
export async function defaultCommands(root: string, main: string): Promise<Commands> {
  const npm = (await which('npm')) ?? join(dirname(process.execPath), process.platform === 'win32' ? 'npm.cmd' : 'npm');
  return {
    install: [npm, 'ci', '--no-audit', '--no-fund'],
    build: [process.execPath, join(root, 'scripts', 'build-web.ts')],
    start: [process.execPath, main, 'start', '--background'],
  };
}

/** What the helper needs to finish an update after this process stops (see update-helper.ts). */
export interface HelperPlan {
  checkout: string;
  /** The git to run (system/git-bin.ts); null when there is none. */
  git: string | null;
  home: string;
  from: string;
  to: string;
  /** This process: the helper waits for it to be gone. */
  oldPid: number;
  /** launchd or systemd start Battuta again on a non-zero exit; else the helper starts it. */
  supervised: boolean;
  /** main has commits the origin does not: a rollback parks HEAD even if it did not move. */
  local: boolean;
  /** «Reiniciar Battuta»: only start it again; nothing applied, nothing to roll back. */
  restartOnly?: boolean;
  start: string[];
  /** Run again on a rollback when the dependencies changed. */
  install: string[] | null;
  build: string[] | null;
  /** Where the new process writes: its end explains a failure. Null: nowhere the helper can read. */
  log: string | null;
  /** How long the new version has to answer, and to keep answering. */
  answerMs: number;
  stableMs: number;
  /** Supervised: how long to wait for the supervisor before starting Battuta itself. */
  supervisorMs: number;
  /**
   * Started by hand while its launchd job is installed (launchdTakeover in autostart.ts): the job
   * starts the new process (kickstart), so it runs under launchd again, with what macOS allowed it.
   */
  launchctl?: string | null;
  launchdTarget?: string | null;
}

// Read when this code is loaded: the helper that runs is the one of the version running now, never
// the one the update brings (a broken new version must not be in charge of its own rollback).
const helperSource = readFile(new URL('./update-helper.ts', import.meta.url), 'utf8').catch(() => null);

/**
 * Copies the helper to a temporary folder and starts it on its own (its own process group, so a
 * supervisor stopping Battuta does not stop it too). Its output goes to `update.log` in Battuta's folder.
 */
export async function launchHelper(plan: HelperPlan): Promise<{ ok: true; pid: number } | { ok: false; detail: string }> {
  const source = await helperSource;
  if (!source) return { ok: false, detail: 'helper-missing' };
  try {
    const dir = await mkdtemp(join(tmpdir(), 'battuta-update-'));
    const script = join(dir, 'update-helper.ts');
    await writeFile(script, source, { mode: 0o600 });
    await writeFile(join(dir, 'plan.json'), JSON.stringify(plan), { mode: 0o600 });
    const out = await open(join(plan.home, 'update.log'), 'a', 0o600);
    const child = spawn(process.execPath, [script, join(dir, 'plan.json')], { cwd: dir, detached: true, stdio: ['ignore', out.fd, out.fd], windowsHide: true });
    await out.close();
    if (!child.pid) return { ok: false, detail: 'helper-not-started' };
    child.unref();
    return { ok: true, pid: child.pid };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

const ResultSchema = z.object({
  ok: z.boolean(), from: z.string(), to: z.string(), at: z.number(),
  reason: z.enum(['no-answer', 'pull-failed', 'install-failed', 'build-failed', 'helper-failed', 'rollback-failed']).nullable(),
  detail: z.string(), rolledBack: z.boolean(), restarted: z.boolean().nullable(), seen: z.boolean(), saved: z.array(z.string()).optional(), relaunch: z.boolean().optional(),
});
export const RESULT_FILE = 'update-result.json';
export const readResult = (home: string): Promise<SelfUpdateResult | null> => readJson(join(home, RESULT_FILE), ResultSchema.nullable(), () => null);
export const writeResult = (home: string, r: SelfUpdateResult): Promise<void> => writeJsonAtomic(join(home, RESULT_FILE), r, { mode: 0o600 });
