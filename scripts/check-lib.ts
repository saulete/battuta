import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, readlinkSync, realpathSync, renameSync, statSync, unlinkSync, utimesSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { dropLocalGitEnv } from './git-local-env.ts';

/**
 * The parts of `npm run check` (scripts/check.ts) that decide: the turn (one full run at a time
 * per repository on this computer, every worktree and every clone of it included) and whether the pre-push hook may leave out a run that
 * already passed on exactly this tree. Everything here errs towards running the checks: what it
 * cannot read, it does not trust.
 */

/** Bumped when what goes into the fingerprint changes: an older record then never matches. */
export const FINGERPRINT_VERSION = 1;
/** A green run counts for the pre-push hook this long at most. */
export const PASS_MAX_AGE_MS = 24 * 60 * 60_000;
/** The holder touches the turn this often… */
export const HEARTBEAT_MS = 15_000;
/** …and a turn untouched this long is free (a frozen process, another machine)… */
export const STALE_MS = 2 * 60_000;
/**
 * …or this long when its pid still runs on this machine: a computer that slept stops every beat,
 * and the holder needs a moment to beat again (a pid used again by another program ends here too).
 */
export const STALE_ALIVE_MS = 10 * 60_000;
/** A wait for the turn says where it is in the queue this often, and looks again this often. */
export const SAY_EVERY_MS = 30_000;
export const POLL_MS = 1000;
/**
 * The longest a run may hold the turn (BATTUTA_CHECK_TURN_MAX_MIN): past it, the run stops its own
 * step, fails and gives the turn back. It beats while it holds it, so nobody else frees it.
 */
export const TURN_MAX_DEFAULT_MIN = 60;
/** How often the start time of a pid is read again while waiting (it is not read once per poll). */
const START_EVERY_MS = 10_000;
/** A wait's loop that comes this much later than its poll means the computer slept. */
export const SLEPT_GAP_MS = 30_000;
/**
 * A ticket whose run ended while it waited (cut by a time limit, a stop, even killed) keeps its place
 * this long, passed over by the rest: the next run from the same worktree takes it back.
 */
export const PARK_MS = 5 * 60_000;
/** A wait longer than this is said at its start: run it in the background with a long enough limit. */
export const LONG_WAIT_MS = 60 * 60_000;
/** How many green runs' turns are kept to say how long a wait may be. */
const DURATIONS_KEPT = 10;

/**
 * The environment the checks and every git call of check.ts run in: without git's repository
 * variables (a hook's GIT_DIR would point the tests' throwaway repositories at this one), and
 * without what changes how Node or its test runner behave (NODE_OPTIONS, NODE_TEST_*,
 * BATTUTA_TEST_SHARD), so a run
 * is the whole suite as the package says.
 */
export function checkEnv(env: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const out = { ...env };
  dropLocalGitEnv(out);
  delete out.NODE_OPTIONS;
  // One part of the suite is the CI's (scripts/test.ts): a whole check runs all of it.
  delete out.BATTUTA_TEST_SHARD;
  for (const name of Object.keys(out)) if (name.startsWith('NODE_TEST_')) delete out[name];
  return out;
}

const git = (root: string, args: string[], env: NodeJS.ProcessEnv): Buffer =>
  execFileSync('git', args, { cwd: root, env, maxBuffer: 1 << 30, stdio: ['ignore', 'pipe', 'ignore'] });

export interface RepoDirs {
  /** This worktree's own git folder: where its green result is kept. */
  gitDir: string;
  /** The folder every worktree of this clone shares. */
  commonDir: string;
  /** The folder of this computer's person where every clone's turns are (see turnBase). */
  turnBase: string;
  /** The turn's file: the same for every clone and worktree of one repository (see turnKey). */
  turn: string;
}

/**
 * Where the turns are: BATTUTA_CHECK_TURN_DIR, or one fixed folder per person of this computer,
 * outside any clone, so that two clones of one repository find the same turn. Not os.tmpdir() on
 * macOS and Linux: an assistant's sandbox may give each session a TMPDIR of its own.
 */
export function turnBase(env: NodeJS.ProcessEnv, platform: NodeJS.Platform = process.platform): string {
  const asked = env.BATTUTA_CHECK_TURN_DIR?.trim();
  if (asked) return asked;
  if (platform === 'win32') return join(tmpdir(), 'battuta-check');
  return `/tmp/battuta-check-${process.getuid?.() ?? 'user'}`;
}

/**
 * What says two folders hold the same repository: its first commit (the smallest of them when the
 * history joins several), which every clone and copy shares and another repository does not. A
 * repository with no commit yet has only its own folder.
 */
export function turnKey(root: string, env: NodeJS.ProcessEnv, commonDir: string): string {
  try {
    const roots = git(root, ['rev-list', '--max-parents=0', 'HEAD'], env).toString('utf8').split('\n').filter((l) => /^[0-9a-f]{40,64}$/.test(l)).sort();
    if (roots[0]) return roots[0];
  } catch { /* no commit yet */ }
  return `dir-${createHash('sha256').update(commonDir).digest('hex').slice(0, 40)}`;
}

/**
 * Makes the folder of the turns, or checks the one there: a real folder of this person that nobody
 * else can write (in a /tmp shared with others, a folder someone else made would let them fill the
 * queue or point its files elsewhere). Throws when it is not: the run then goes without the turn.
 */
export function ownTurnBase(base: string, platform: NodeJS.Platform = process.platform): void {
  mkdirSync(base, { recursive: true, mode: 0o700 });
  const st = lstatSync(base);
  if (!st.isDirectory()) throw Object.assign(new Error(`${base} is not a folder`), { code: 'ENOTDIR' });
  if (platform === 'win32') return;
  const uid = process.getuid?.();
  if (uid !== undefined && st.uid !== uid) throw Object.assign(new Error(`${base} belongs to someone else`), { code: 'EPERM' });
  if (st.mode & 0o022) throw Object.assign(new Error(`${base} can be written by others`), { code: 'EPERM' });
}

/**
 * Null when `root` is not the top of a git checkout of its own (a tarball, a container, a copy
 * inside another repository): no turn, no record.
 */
export function repoDirs(root: string, env: NodeJS.ProcessEnv): RepoDirs | null {
  try {
    // Git for Windows writes CRLF to a pipe: a path with a stray CR is not the folder's.
    const [gitDir, commonDir, top] = git(root, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir', '--show-toplevel'], env).toString('utf8').split(/\r?\n/);
    if (!gitDir || !commonDir || !top || !sameFolder(top, root)) return null;
    const base = turnBase(env);
    return { gitDir, commonDir, turnBase: base, turn: join(base, turnKey(root, env, commonDir), 'check.lock') };
  } catch {
    return null;
  }
}

/**
 * Whether two paths are the same folder: their file identity first (Windows may spell one with a
 * short name, `RUNNER~1`, and the other in full), then their real paths.
 */
function sameFolder(a: string, b: string): boolean {
  try {
    const [x, y] = [statSync(a), statSync(b)];
    if (x.ino !== 0 && y.ino !== 0) return x.dev === y.dev && x.ino === y.ino;
  } catch { /* look at their real paths */ }
  try { return realpathSync(a) === realpathSync(b); } catch { return false; }
}

/** What git leaves in a worktree's folder while an operation is half done: its name, how to finish it, how to stop it. */
const HALF_DONE: [mark: string, what: string, finish: string, stop: string][] = [
  ['rebase-merge', 'a rebase', 'git rebase --continue', 'git rebase --abort'],
  ['rebase-apply', 'a rebase', 'git rebase --continue', 'git rebase --abort'],
  ['MERGE_HEAD', 'a merge', 'git commit', 'git merge --abort'],
  ['CHERRY_PICK_HEAD', 'a cherry-pick', 'git cherry-pick --continue', 'git cherry-pick --abort'],
  ['REVERT_HEAD', 'a revert', 'git revert --continue', 'git revert --abort'],
];

/**
 * Why the checks must not run on this worktree now, in one line, or null: a rebase, merge,
 * cherry-pick or revert half done (what git leaves in the worktree's own git folder), files still
 * unmerged, or conflict markers left in what changed since HEAD. A run over a half-merged file would
 * only fail, and take its turn in the queue from everyone.
 */
export function unfinishedWork(root: string, env: NodeJS.ProcessEnv, dirs: RepoDirs): string | null {
  const after = '; the checks did not run, and no place was taken in the queue.';
  for (const [mark, what, finish, stop] of HALF_DONE) {
    if (!existsSync(join(dirs.gitDir, mark))) continue;
    // `git am` leaves rebase-apply too, with an «applying» mark in it.
    if (mark === 'rebase-apply' && existsSync(join(dirs.gitDir, mark, 'applying'))) return `a git am is half done in this worktree (rebase-apply): finish it (git am --continue) or stop it (git am --abort)${after}`;
    return `${what} is half done in this worktree (${mark}): finish it (${finish}) or stop it (${stop})${after}`;
  }
  // Never the index lock (another git of a session in this worktree may hold it), nor rename detection.
  const git = (...args: string[]) => spawnSync('git', ['--no-optional-locks', ...args], { cwd: root, env, encoding: 'utf8', maxBuffer: 1 << 26 });
  const unmerged = [...new Set((git('ls-files', '-u', '-z').stdout ?? '').split('\0').filter(Boolean).map((l) => l.split('\t')[1]!).filter(Boolean))];
  if (unmerged.length) return `unresolved conflicts in ${unmerged.slice(0, 5).join(', ')}${unmerged.length > 5 ? ` and ${unmerged.length - 5} more` : ''}: resolve them first${after}`;
  // Only what changed since HEAD (staged or not): text committed on purpose is never flagged. A file
  // counts only with both a «<<<<<<<» and a «>>>>>>>» among its flagged lines: a Markdown title
  // underlined with seven «=» is not a conflict.
  const flagged = new Map<string, number[]>();
  for (const l of (git('diff', 'HEAD', '--no-renames', '--check').stdout ?? '').split('\n')) {
    const m = /^(.*):(\d+): leftover conflict marker/.exec(l);
    if (m) flagged.set(m[1]!, [...(flagged.get(m[1]!) ?? []), Number(m[2])]);
  }
  const marked = [...flagged].filter(([file, at]) => {
    let lines: string[];
    try { lines = readFileSync(join(root, file), 'utf8').split('\n'); } catch { return true; }
    const kinds = new Set(at.map((n) => (lines[n - 1] ?? '').slice(0, 7)));
    return kinds.has('<<<<<<<') && kinds.has('>>>>>>>');
  }).map(([file]) => file);
  if (marked.length) return `conflict markers left in ${marked.slice(0, 5).join(', ')}${marked.length > 5 ? ` and ${marked.length - 5} more` : ''}: resolve them first${after}`;
  return null;
}

/** Nothing to commit and nothing new: `git status` without taking the index lock or refreshing it. */
export function cleanTree(root: string, env: NodeJS.ProcessEnv): boolean {
  try {
    return git(root, ['--no-optional-locks', 'status', '--porcelain', '--untracked-files=normal'], env).length === 0;
  } catch {
    return false;
  }
}

/** The branch checked out, for the message of whoever waits. */
export function branchOf(root: string, env: NodeJS.ProcessEnv): string {
  try { return git(root, ['rev-parse', '--abbrev-ref', 'HEAD'], env).toString('utf8').trim() || '?'; } catch { return '?'; }
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

/**
 * The npm install the code really runs with: npm's record of the first installed tree Node finds
 * walking up (a node_modules without one, a cache folder, is passed by as Node passes it by).
 */
function installed(root: string): string {
  for (let dir = root; ; dir = dirname(dir)) {
    const file = join(dir, 'node_modules', '.package-lock.json');
    if (existsSync(file)) return `${file}\0${sha256(readFileSync(file))}`;
    if (dirname(dir) === dir) return 'none';
  }
}

export interface Runtime { node: string; platform: string; arch: string }
export const thisRuntime = (): Runtime => ({ node: process.version, platform: process.platform, arch: process.arch });

/**
 * What the checks ran on, read with Node from the working tree as it is: every file git tracks
 * plus every one it does not ignore (committed or not, new or deleted), by path, kind, executable
 * bit and bytes — no git filter ever touches the content —, the npm install, the Node version and
 * the system. Git only lists the paths. Null when anything cannot be read: then nothing is trusted.
 */
export function fingerprint(root: string, env: NodeJS.ProcessEnv, rt: Runtime = thisRuntime()): string | null {
  let listed: Buffer;
  try {
    listed = git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--deduplicate'], env);
  } catch {
    return null;
  }
  const paths = [...new Set(listed.toString('utf8').split('\0').filter(Boolean))].sort();
  // A name that is not UTF-8 cannot be opened by the name read here: not trusted.
  if (paths.some((p) => p.includes('\uFFFD'))) return null;
  const h = createHash('sha256');
  h.update(`battuta-check ${FINGERPRINT_VERSION}\0node ${rt.node}\0${rt.platform} ${rt.arch}\0`);
  try {
    for (const p of paths) {
      const abs = join(root, p);
      let st;
      try { st = lstatSync(abs); } catch (e) {
        if ((e as NodeJS.ErrnoException).code === 'ENOENT') { h.update(`${p}\0missing\0`); continue; }
        throw e;
      }
      if (st.isSymbolicLink()) h.update(`${p}\0link\0${readlinkSync(abs)}\0`);
      else if (st.isFile()) h.update(`${p}\0file ${rt.platform !== 'win32' && st.mode & 0o111 ? 'x' : '-'}\0${sha256(readFileSync(abs))}\0`);
      // A submodule or anything else whose content this does not read: not trusted.
      else return null;
    }
    h.update(`installed\0${installed(root)}\0`);
  } catch {
    return null;
  }
  return h.digest('hex');
}

export interface Counts { tests: number; pass: number; fail: number; cancelled: number; skipped: number; todo: number }

/** The totals the test runner prints at the end (spec or TAP reporter); null if they are not there. */
export function testCounts(output: string): Counts | null {
  // eslint-disable-next-line no-control-regex
  const plain = output.replace(/\x1b\[[0-9;]*m/g, '');
  const last = (name: string): number | null => {
    const all = [...plain.matchAll(new RegExp(`^(?:ℹ|#) ${name} (\\d+)\\s*$`, 'gm'))];
    const m = all[all.length - 1];
    return m ? Number(m[1]) : null;
  };
  const tests = last('tests');
  const pass = last('pass');
  const fail = last('fail');
  if (tests === null || pass === null || fail === null) return null;
  return { tests, pass, fail, cancelled: last('cancelled') ?? 0, skipped: last('skipped') ?? 0, todo: last('todo') ?? 0 };
}

export interface PassRecord {
  version: number;
  fingerprint: string;
  finishedAt: number;
  node: string;
  tests: number;
  pass: number;
  skipped: number;
  todo: number;
}

/** Where a worktree keeps its last green run: in its git folder, outside the tree it describes. */
export const passPath = (dirs: RepoDirs) => join(dirs.gitDir, 'battuta', 'check-pass.json');
/** The turn: shared by every worktree and every clone of the repository on this computer. */
export const turnPath = (dirs: RepoDirs) => dirs.turn;

export function readPass(path: string): PassRecord | null {
  try {
    const v = JSON.parse(readFileSync(path, 'utf8')) as Partial<PassRecord>;
    const n = (x: unknown) => typeof x === 'number' && Number.isInteger(x) && x >= 0;
    if (v.version !== FINGERPRINT_VERSION || typeof v.fingerprint !== 'string' || typeof v.node !== 'string') return null;
    if (!n(v.finishedAt) || !n(v.tests) || !n(v.pass) || !n(v.skipped) || !n(v.todo)) return null;
    return v as PassRecord;
  } catch {
    return null;
  }
}

/** Written whole or not at all: a half-written record never reads as one. */
export function writePass(path: string, rec: PassRecord): void {
  mkdirSync(dirname(path), { recursive: true });
  const tmp = `${path}.${process.pid}.tmp`;
  const fd = openSync(tmp, 'w');
  try { writeSync(fd, JSON.stringify(rec) + '\n'); } finally { closeSync(fd); }
  renameSync(tmp, path);
}

export function clearPass(path: string): void {
  try { unlinkSync(path); } catch { /* none */ }
}

export type SkipDecision = { skip: true; record: PassRecord } | { skip: false; why: string };

/** Whether the pre-push hook may leave the run out. Any doubt runs it. */
export function decideSkip(o: { force: boolean; clean: boolean; fingerprint: string | null; record: PassRecord | null; now: number }): SkipDecision {
  if (o.force) return { skip: false, why: 'BATTUTA_CHECK_FORCE=1' };
  if (!o.clean) return { skip: false, why: 'there are uncommitted changes' };
  if (!o.fingerprint) return { skip: false, why: 'the tree could not be read whole' };
  const r = o.record;
  if (!r) return { skip: false, why: 'no green run recorded for this worktree' };
  if (r.fingerprint !== o.fingerprint) return { skip: false, why: 'the last green run was on another tree' };
  const age = o.now - r.finishedAt;
  if (age < 0 || age >= PASS_MAX_AGE_MS) return { skip: false, why: 'the last green run is older than 24 h' };
  if (r.tests <= 0 || r.pass <= 0) return { skip: false, why: 'the last green run counted no tests' };
  return { skip: true, record: r };
}

/** Who holds the turn, or waits for it: what a run that waits says, and `npm run check:queue` shows. */
export interface Holder {
  token: string; pid: number; host: string; worktree: string; branch: string; startedAt: number;
  /** When its process started, as this system says it (`startOf`): a pid used again by another program does not match. */
  procStart?: string | null;
}

export interface TurnDeps {
  now(): number;
  /** Awake time (ms, never going back): a computer that slept does not count as silence. */
  awake(): number;
  sleep(ms: number): Promise<void>;
  say(line: string): void;
  host: string;
  /** Whether a process of this machine is alive (`kill(pid, 0)`; EPERM is alive). */
  alive(pid: number): boolean;
  /** When a process of this machine started (`processStart`); null when it cannot be told. */
  startOf?(pid: number): string | null;
  newToken?: () => string;
}

export function processAlive(pid: number): boolean {
  try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/**
 * When a process started, as an opaque text that only has to match itself: on Linux the start
 * field of /proc (no locale, no time zone), on macOS `ps` in a fixed language and zone. Null where
 * it cannot be told (Windows, a minimal container without `ps`): the pid alone decides then.
 */
export function processStart(pid: number, platform: NodeJS.Platform = process.platform): string | null {
  try {
    if (platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      // After the command's name (which may hold spaces), field 3 on: the start time is field 22.
      const start = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      return start ? `linux:${start}` : null;
    }
    if (platform === 'darwin') {
      const out = execFileSync('ps', ['-o', 'lstart=', '-p', String(pid)], { env: { ...process.env, LC_ALL: 'C', TZ: 'UTC' }, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
      return out ? `ps:${out}` : null;
    }
  } catch { /* not there, or not readable: unknown */ }
  return null;
}

const minutes = (ms: number) => {
  const m = Math.floor(ms / 60_000);
  return m < 1 ? 'less than a minute' : m === 1 ? '1 min' : `${m} min`;
};

/** The turn held: touched now and then so it is not taken for abandoned, and given back once. */
export interface Turn { beat(): void; release(): void; token: string }

function ownTurn(path: string, token: string, now: () => number): Turn {
  const ours = () => { try { return (JSON.parse(readFileSync(path, 'utf8')) as Holder).token === token; } catch { return false; } };
  return {
    token,
    beat: () => { if (ours()) { const t = new Date(now()); try { utimesSync(path, t, t); } catch { /* gone */ } } },
    // Only its own: a turn taken by another run after this one was thought abandoned is left alone.
    release: () => { if (ours()) { try { unlinkSync(path); } catch { /* gone */ } } },
  };
}

type Seen = { raw: string; holder: Holder | null; touchedAt: number } | null;

function look(path: string): Seen {
  try {
    const raw = readFileSync(path, 'utf8');
    const touchedAt = statSync(path).mtimeMs;
    let holder: Holder | null = null;
    try {
      const v = JSON.parse(raw) as Partial<Holder>;
      if (typeof v.token === 'string' && typeof v.pid === 'number' && typeof v.host === 'string') holder = v as Holder;
    } catch { /* half-written or broken */ }
    return { raw, holder, touchedAt };
  } catch {
    return null;
  }
}

/** The queue's folder, next to the turn: one ticket per run waiting, numbered by arrival. */
export const queueDir = (lockPath: string) => join(dirname(lockPath), 'check-queue');
const TICKET = /^(\d{10})\.json$/;

/** The tickets there now, in order of arrival. */
function tickets(dir: string): { name: string; seq: number; path: string }[] {
  let names: string[];
  try { names = readdirSync(dir); } catch { return []; }
  return names.flatMap((name) => { const m = TICKET.exec(name); return m ? [{ name, seq: Number(m[1]), path: join(dir, name) }] : []; }).sort((a, b) => a.seq - b.seq);
}

/** Takes the next number in the queue (the highest there plus one; two at once never get the same). */
function takeTicket(dir: string, rec: Holder): string {
  mkdirSync(dir, { recursive: true });
  for (;;) {
    const next = (tickets(dir).at(-1)?.seq ?? 0) + 1;
    const path = join(dir, `${String(next).padStart(10, '0')}.json`);
    try {
      const fd = openSync(path, 'wx');
      try { writeSync(fd, JSON.stringify(rec) + '\n'); } finally { closeSync(fd); }
      return path;
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
  }
}

/**
 * Frees a turn judged abandoned, only if it is still the one judged: moved aside under a name of its
 * own (one rename wins), then compared; one taken meanwhile goes back where it was (a link, which
 * never covers a newer turn). 'freed' when it went, 'gone' when it was not there, 'kept' when it was put back.
 */
export function freeIfSame(path: string, raw: string, token: string): 'freed' | 'gone' | 'kept' {
  const aside = `${path}.free-${token}`;
  try { renameSync(path, aside); } catch (e) {
    if ((e as NodeJS.ErrnoException).code === 'ENOENT') return 'gone';
    throw e;
  }
  let same = false;
  try { same = readFileSync(aside, 'utf8') === raw; } catch { /* gone: nothing to put back */ }
  if (!same) { try { linkSync(aside, path); } catch { /* a newer turn is there */ } }
  try { unlinkSync(aside); } catch { /* gone */ }
  return same ? 'freed' : 'kept';
}

/** Judges a holder or a ticket of the queue: gone (its process ended here) or silent (no sign of it for a while). */
class Judge {
  private readonly seen = new Map<string, { mtime: number; since: number }>();
  /** Every silence counts again from now: after a gap that was the computer asleep. */
  forget(): void { this.seen.clear(); }
  private readonly starts = new Map<number, { value: string | null; at: number }>();
  private readonly deps: TurnDeps;
  constructor(deps: TurnDeps) { this.deps = deps; }

  /** Its process ended on this machine, or its pid now belongs to another program. */
  gone(h: Holder | null): boolean {
    if (!h || h.host !== this.deps.host) return false;
    if (!this.deps.alive(h.pid)) return true;
    if (!h.procStart || !this.deps.startOf) return false;
    const now = this.deps.awake();
    let s = this.starts.get(h.pid);
    if (!s || now - s.at >= START_EVERY_MS) { s = { value: this.deps.startOf(h.pid), at: now }; this.starts.set(h.pid, s); }
    // Only a start time read and different frees it: one that cannot be read decides nothing.
    return s.value !== null && s.value !== h.procStart;
  }

  /**
   * How long (awake time) this file has gone untouched since it was first seen so: the wall clock
   * would take every run for dead after the computer slept.
   */
  silentFor(key: string, mtime: number): number {
    const now = this.deps.awake();
    const was = this.seen.get(key);
    if (!was || was.mtime !== mtime) { this.seen.set(key, { mtime, since: now }); return 0; }
    return now - was.since;
  }

  /** Silent long enough: STALE_MS, STALE_ALIVE_MS when its pid still runs here, 10 s for a half-written file. */
  silent(key: string, mtime: number, h: Holder | null): boolean {
    const quiet = this.silentFor(key, mtime);
    const aliveHere = !!h && h.host === this.deps.host && this.deps.alive(h.pid);
    return quiet > (!h ? 10_000 : aliveHere ? STALE_ALIVE_MS : STALE_MS);
  }
}

/** The tickets of the waits under way in this process: given back if the run ends while it waits (an error). */
const waitingTickets = new Set<string>();
/** Gives back the places in the queue of the waits under way (the run ends while it waits, by an error). */
export function abandonWait(): void {
  for (const t of waitingTickets) { try { unlinkSync(t); } catch { /* gone */ } }
  waitingTickets.clear();
}
/**
 * The run is stopped while it waits (a time limit, Ctrl+C): its tickets stay, so that the next run
 * from the same worktree takes its place back within PARK_MS.
 */
export function parkWait(): void { waitingTickets.clear(); }

/** Where the last green runs' time holding the turn is kept, next to the turn. */
export const durationsPath = (lockPath: string) => join(dirname(lockPath), 'check-durations.json');

/** The last green runs' time holding the turn (ms), oldest first; none when there is no readable record. */
export function readDurations(lockPath: string): number[] {
  try {
    const v = JSON.parse(readFileSync(durationsPath(lockPath), 'utf8')) as { ms?: unknown };
    return Array.isArray(v.ms) ? v.ms.filter((x): x is number => typeof x === 'number' && Number.isFinite(x) && x > 0) : [];
  } catch { return []; }
}

/** One more green run's time holding the turn, the last DURATIONS_KEPT kept; nothing breaks if it cannot be written. */
export function recordDuration(lockPath: string, ms: number): void {
  try {
    const list = [...readDurations(lockPath), Math.round(ms)].slice(-DURATIONS_KEPT);
    const tmp = `${durationsPath(lockPath)}.${process.pid}.tmp`;
    const fd = openSync(tmp, 'w');
    try { writeSync(fd, JSON.stringify({ version: 1, ms: list }) + '\n'); } finally { closeSync(fd); }
    renameSync(tmp, durationsPath(lockPath));
  } catch { /* only an estimate is lost */ }
}

/** What a run usually takes: the middle of the last ones, or null with none. */
export function typicalMs(list: readonly number[]): number | null {
  if (!list.length) return null;
  const sorted = [...list].sort((a, b) => a - b);
  return sorted[Math.floor(sorted.length / 2)]!;
}

/** About how long until this run's turn: what the one running has left, plus a usual run for each one ahead. */
export function estimateWaitMs(o: { ahead: number; holderStartedAt: number | null; now: number; typical: number }): number {
  const left = o.holderStartedAt === null ? 0 : Math.max(0, o.typical - (o.now - o.holderStartedAt));
  return left + o.ahead * o.typical;
}

/**
 * The place a run from this worktree left in the queue when it was cut while it waited (its process
 * ended within PARK_MS): taken back, with this run's record. Null when there is none.
 */
function reclaimTicket(dir: string, rec: Holder, judge: Judge, now: number): string | null {
  for (const t of tickets(dir)) {
    const seen = look(t.path);
    const h = seen?.holder;
    if (!seen || !h || h.host !== rec.host || h.worktree !== rec.worktree || now - seen.touchedAt >= PARK_MS || !judge.gone(h)) continue;
    // Claimed by one run only (one rename wins), and only if it is still the one judged; put back
    // with a link, which never covers a ticket taken under that number meanwhile.
    const claim = `${t.path}.claim-${rec.token}`;
    try { renameSync(t.path, claim); } catch { continue; }
    let same = false;
    try { same = readFileSync(claim, 'utf8') === seen.raw; } catch { /* gone */ }
    try {
      if (same) writeFileSync(claim, JSON.stringify(rec) + '\n');
      linkSync(claim, t.path);
      unlinkSync(claim);
      if (same) return t.path;
    } catch { try { unlinkSync(claim); } catch { /* gone */ } }
  }
  return null;
}

const whoText = (h: Holder, host: string, now: number) => `in ${h.worktree} (branch ${h.branch}, pid ${h.pid}${h.host === host ? '' : ` on ${h.host}`}, started ${minutes(now - h.startedAt)} ago)`;

/**
 * Waits for the turn and takes it, in order of arrival: every run takes a ticket in the
 * queue, even with nobody there, and only the first ticket alive tries the turn. Never two at once
 * while the run that holds it is alive and beating: the turn is freed only when its process ended
 * here (or its pid now belongs to another program), or when it gave no sign for STALE_MS
 * (STALE_ALIVE_MS if its pid still runs here), of awake time; and it is said. A ticket whose
 * process ended, or silent that long, is removed and passed: its run, if alive, takes a new place. Null when the turn cannot
 * be taken at all (a folder it cannot write): the caller then runs without it.
 */
export async function takeTurn(path: string, me: Omit<Holder, 'token' | 'startedAt' | 'procStart'>, deps: TurnDeps, platform: NodeJS.Platform = process.platform): Promise<Turn | null> {
  // Windows refuses a file that another process is deleting or holds open: that passes; anywhere
  // else, a turn that cannot be written or freed will not be.
  const passing = (e: unknown) => platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes((e as NodeJS.ErrnoException).code ?? '');
  let mine: string | null = null;
  const drop = () => { if (mine) { try { unlinkSync(mine); } catch { /* gone */ } waitingTickets.delete(mine); mine = null; } };
  const giveUp = (e: unknown) => { drop(); deps.say(`check: cannot take the turn (${(e as NodeJS.ErrnoException).code ?? String(e)}); running without it.`); return null; };
  const judge = new Judge(deps);
  const token = (deps.newToken ?? randomUUID)();
  const rec: Holder = { ...me, token, startedAt: deps.now(), procStart: deps.startOf?.(me.pid) ?? null };
  const dir = queueDir(path);
  try {
    mkdirSync(dirname(path), { recursive: true });
    const back = (() => { try { return reclaimTicket(dir, rec, judge, deps.now()); } catch { return null; } })();
    if (back) deps.say('check: this run takes back the place in the queue that a run from this worktree left when it was cut while it waited.');
    mine = back ?? takeTicket(dir, rec);
    waitingTickets.add(mine);
  } catch (e) { return giveUp(e); }
  const start = deps.now();
  let saidAt = Number.NEGATIVE_INFINITY;
  let warned = false;
  const typical = typicalMs(readDurations(path));
  let lastLoop = deps.awake();
  for (;;) {
    if (!mine) return null;
    // A loop that came much later than its poll: the computer slept (on macOS and Windows the awake
    // clock counts sleep too). Nobody is judged silent for it: every silence counts again from now.
    const loopAt = deps.awake();
    if (loopAt - lastLoop > SLEPT_GAP_MS) judge.forget();
    lastLoop = loopAt;
    // Touched before anything is judged: this wait is alive for every other.
    try { const t = new Date(deps.now()); utimesSync(mine, t, t); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code !== 'ENOENT' && !passing(e)) return giveUp(e);
      // Removed by another run that took this one for dead: a new place, at the end, said.
      if (code === 'ENOENT') {
        waitingTickets.delete(mine);
        try { mine = takeTicket(dir, rec); waitingTickets.add(mine); } catch (err) { mine = null; return giveUp(err); }
        deps.say('check: this run\'s place in the queue was lost; it waits again at the end.');
        continue;
      }
    }
    // The queue as it is: whose process ended goes; who went silent is passed over.
    const ahead: Holder[] = [];
    let headIsMe = false;
    for (const t of tickets(dir)) {
      if (t.path === mine) { headIsMe = ahead.length === 0; break; }
      const seen = look(t.path);
      if (!seen) continue;
      if (judge.gone(seen.holder)) {
        // Cut while it waited, a moment ago: its place is kept for its worktree's next run, passed over meanwhile.
        if (deps.now() - seen.touchedAt < PARK_MS) continue;
        try { if (readFileSync(t.path, 'utf8') === seen.raw) unlinkSync(t.path); } catch { /* gone */ }
        continue;
      }
      // Silent: removed (if still the one judged) and passed. Its run, if alive, takes a new place.
      if (judge.silent(t.path, seen.touchedAt, seen.holder)) { try { if (readFileSync(t.path, 'utf8') === seen.raw) unlinkSync(t.path); } catch { /* gone */ } continue; }
      // A ticket being written (not readable yet) still holds its place.
      ahead.push(seen.holder ?? { token: '', pid: 0, host: '', worktree: '?', branch: '?', startedAt: deps.now() });
    }
    const seen = look(path);
    const h = seen?.holder ?? null;
    if (headIsMe) {
      if (seen) {
        const gone = judge.gone(h);
        if (gone || judge.silent(path, seen.touchedAt, h)) {
          const quiet = judge.silentFor(path, seen.touchedAt);
          try {
            if (freeIfSame(path, seen.raw, token) === 'freed') {
              const who = h ? whoText(h, deps.host, deps.now()) : '(a turn left half-written)';
              deps.say(`check: the turn of the run ${who} is freed: ${gone ? 'its process no longer runs' : `it gave no sign for ${minutes(quiet)}`}.`);
            }
            continue;
          } catch (e) { if (!passing(e)) return giveUp(e); }
        }
      } else {
        try {
          const fd = openSync(path, 'wx');
          try { writeSync(fd, JSON.stringify({ ...rec, startedAt: deps.now() } satisfies Holder) + '\n'); } finally { closeSync(fd); }
          drop();
          return ownTurn(path, token, deps.now);
        } catch (e) {
          const code = (e as NodeJS.ErrnoException).code;
          if (code === 'EEXIST') continue;
          if (!passing(e)) return giveUp(e);
        }
      }
    }
    const now = deps.now();
    if (now - saidAt >= SAY_EVERY_MS) {
      const running = h ? `running now: ${whoText(h, deps.host, now)}` : seen ? 'running now: a run whose turn is being written' : 'the turn is being handed on';
      const place = ahead.length === 0 ? 'next in the queue' : `${ahead.length} ahead in the queue`;
      const left = typical === null ? null : estimateWaitMs({ ahead: ahead.length, holderStartedAt: h?.startedAt ?? (seen ? now : null), now, typical });
      // Nothing said when the run going already took longer than usual and nobody else is ahead.
      const about = left === null || left < 60_000 ? '' : `, about ${minutes(left)} until this run's turn`;
      deps.say(`check: waiting for the turn (${place}, ${minutes(now - start)} so far${about}); ${running}. One at a time on this repository; \`npm run check:queue\` shows the queue.`);
      if (!warned && left !== null && left > LONG_WAIT_MS) {
        warned = true;
        deps.say('check: the wait may go past an hour: run this in the background with a time limit of 2 hours or more. A run cut while it waits keeps its place for 5 min: run it again from this worktree to take it back.');
      }
      saidAt = now;
    }
    await deps.sleep(POLL_MS);
  }
}

/** One line of `npm run check:queue`: who holds the turn or waits, and whether its process still runs here. */
export interface QueueEntry { holder: Holder | null; state: 'alive' | 'gone' | 'parked' | 'elsewhere' | 'unreadable'; touchedAt: number }
export interface QueueView { running: QueueEntry | null; waiting: QueueEntry[] }

/** The queue as it is now, for `npm run check:queue`: nothing changed by looking. */
export function queueView(path: string, deps: Pick<TurnDeps, 'host' | 'alive' | 'startOf'>): QueueView {
  const judge = new Judge({ ...deps, now: Date.now, awake: () => 0, sleep: async () => {}, say: () => {} });
  // A place is kept only for a run waiting: the one that held the turn is freed by the next one.
  const entry = (seen: NonNullable<Seen>, waiting: boolean): QueueEntry => ({
    holder: seen.holder, touchedAt: seen.touchedAt,
    state: !seen.holder ? 'unreadable' : seen.holder.host !== deps.host ? 'elsewhere' : !judge.gone(seen.holder) ? 'alive' : waiting && Date.now() - seen.touchedAt < PARK_MS ? 'parked' : 'gone',
  });
  const run = look(path);
  return {
    running: run ? entry(run, false) : null,
    waiting: tickets(queueDir(path)).flatMap((t) => { const s = look(t.path); return s ? [entry(s, true)] : []; }),
  };
}

/** `npm run check:queue`, as text. */
export function queueText(v: QueueView, host: string, now: number): string {
  const line = (e: QueueEntry) => {
    if (!e.holder) return 'a turn being written, or that cannot be read';
    const mark = e.state === 'gone' ? ' (its process no longer runs)' : e.state === 'parked' ? ` (cut while it waited; its place is kept for its worktree until ${minutes(Math.max(0, e.touchedAt + PARK_MS - now))} from now)` : '';
    return `${whoText(e.holder, host, now)}, last sign ${minutes(now - e.touchedAt)} ago${mark}`;
  };
  const out = [v.running ? `Running: ${line(v.running)}` : 'Running: none'];
  if (!v.waiting.length) out.push('Waiting: none');
  else out.push('Waiting, in order:', ...v.waiting.map((e, i) => `  ${i + 1}. ${line(e)}`));
  return out.join('\n');
}
