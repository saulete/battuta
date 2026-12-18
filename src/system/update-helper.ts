/**
 * Finishes an update of Battuta after Battuta stops: waits for the old process to go, lets
 * the supervisor (launchd, systemd) start the new version or starts it itself, and checks that it
 * answers. If it does not, it goes back to the previous commit, reinstalls and rebuilds what changed,
 * starts that one again and writes why in `update-result.json` for the page.
 *
 * It runs on its own, copied to a folder of its own before the update is applied, so a broken new
 * version can never stop its own rollback. That is why it imports nothing but Node itself: keep it so.
 *
 * `mode: 'switch'` switches the app between published versions instead (switchMain, below).
 *
 *   node update-helper.ts <plan.json>
 */
import { readFileSync, writeFileSync, renameSync, rmSync, openSync, closeSync, statSync, readSync, realpathSync, linkSync, mkdirSync, readdirSync, lstatSync, utimesSync, fsyncSync } from 'node:fs';
import { spawn, execFileSync } from 'node:child_process';
import { createHmac, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyFile as copyFileAsync, open as openAsync } from 'node:fs/promises';

interface Plan {
  checkout: string; git: string | null; home: string; from: string; to: string; oldPid: number; supervised: boolean; local?: boolean; restartOnly?: boolean;
  start: string[]; install: string[] | null; build: string[] | null; log: string | null;
  answerMs: number; stableMs: number; supervisorMs: number;
  /** A switch of the app's version: the versions folder, the backup of the data, how long the new one has to confirm itself. */
  mode?: 'switch'; versionsDir?: string; backup?: string; confirmMs?: number;
  /** launchd's job (gui/<uid>/dev.battuta) and `launchctl`: the new version is started by the job, also when this one was started by hand. */
  launchctl?: string | null; launchdTarget?: string | null;
  /** Tests only: the helper stops right after this step, as a cut would. */
  stopAt?: 'copying' | 'copied' | 'current' | 'switched' | null;
}
interface Lock { pid: number; port: number; startedAt: number }

/** How a command is started: what `execFileSync` gets. */
export interface Invocation {
  file: string;
  args: string[];
  windowsVerbatimArguments?: boolean;
}

/**
 * A command as it is started. On Windows a `.cmd`/`.bat` is a script cmd.exe reads, and with
 * `shell: true` Node quotes the whole line but not the executable: a path such as
 * `C:\Program Files\nodejs\npm.cmd` is cut at its first space. Run cmd.exe itself,
 * with the executable quoted inside the line `cmd /s /c` takes. The same as `cmdInvocation` in
 * win-cmd.ts, written here because this file imports nothing of Battuta (it is copied alone).
 */
export function cmdInvocation(file: string, args: string[], platform: NodeJS.Platform = process.platform, comspec = process.env.ComSpec): Invocation {
  if (platform !== 'win32' || !/\.(cmd|bat)$/i.test(file)) return { file, args };
  const quote = (arg: string) => (/[\s"&|<>^()]/.test(arg) ? `"${arg.replace(/"/g, '""')}"` : arg);
  const rest = args.length ? ` ${args.map(quote).join(' ')}` : '';
  return { file: comspec || 'cmd.exe', args: ['/d', '/s', '/c', `""${file.replace(/"/g, '""')}"${rest}"`], windowsVerbatimArguments: true };
}

/**
 * Whether this file is the script Node was asked to run, not a module a test imported. Both paths
 * are resolved: on macOS a temporary folder may be reached as /var but reported as /private/var.
 */
function sameScript(): boolean {
  if (!process.argv[1]) return false;
  try {
    const self = realpathSync(fileURLToPath(import.meta.url));
    const run = realpathSync(process.argv[1]);
    return process.platform === 'win32' ? self.toLowerCase() === run.toLowerCase() : self === run;
  } catch { return false; }
}

const planFile = process.argv[2] ?? '';
const asScript = planFile !== '' && sameScript();
let plan!: Plan;
if (asScript) plan = JSON.parse(readFileSync(planFile, 'utf8')) as Plan;
const say = (...a: unknown[]) => console.log(new Date().toISOString(), 'update', ...a);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const alive = (pid: number) => { try { process.kill(pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; } };
const logSize = () => { try { return plan.log ? statSync(plan.log).size : 0; } catch { return 0; } };
/** Where the new version's output begins: what the old one said while stopping is not the reason. */
let logStart = asScript ? logSize() : 0;
const children: number[] = [];
const exited = new Set<number>();

function readLock(): Lock | null {
  try {
    const v = JSON.parse(readFileSync(join(plan.home, 'battuta.lock'), 'utf8')) as Partial<Lock>;
    return typeof v.pid === 'number' && typeof v.port === 'number' ? { pid: v.pid, port: v.port, startedAt: Number(v.startedAt) || 0 } : null;
  } catch { return null; }
}

/** The same proof the CLI asks for: the listener holds Battuta's token (it is never sent). */
async function answers(lock: Lock): Promise<boolean> {
  let token: string;
  try { token = readFileSync(join(plan.home, 'token'), 'utf8').trim(); } catch { return false; }
  const nonce = randomBytes(18).toString('base64url');
  try {
    const res = await fetch(`http://127.0.0.1:${lock.port}/api/whoami?nonce=${nonce}`, { signal: AbortSignal.timeout(2000) });
    if (!res.ok) return false;
    const body = (await res.json()) as { proof?: unknown };
    return body.proof === createHmac('sha256', token).update(`whoami:${nonce}`).digest('base64url');
  } catch { return false; }
}

/** The lock holder other than the old Battuta, if it answers right now. */
async function answering(): Promise<number | null> {
  const lock = readLock();
  return lock && lock.pid !== plan.oldPid && alive(lock.pid) && (await answers(lock)) ? lock.pid : null;
}

/**
 * A Battuta other than the old one that answers, and still answers a moment later. It always looks
 * once more after the deadline: a computer that slept past it wakes up with a healthy Battuta.
 */
async function waitHealthy(ms: number): Promise<number | null> {
  // Only time this helper sees passing counts (at most 2 s per turn): a computer asleep while the
  // new version starts does not use its time up.
  let seen = 0;
  let last = Date.now();
  for (;;) {
    const pid = await answering();
    if (pid) {
      await sleep(plan.stableMs);
      if ((await answering()) === pid) return pid;
    }
    const now = Date.now();
    seen += Math.min(Math.max(now - last, 0), 2000);
    last = now;
    if (seen >= ms) return null;
    // Started here and already gone, with nobody else holding the lock: it will not come up.
    const lock = readLock();
    const holder = !!lock && lock.pid !== plan.oldPid && alive(lock.pid);
    if (!plan.supervised && children.length > 0 && children.every((c) => exited.has(c)) && !holder) return null;
    await sleep(400);
  }
}

function git(...args: string[]): { ok: boolean; out: string } {
  // The git Battuta found for it (system/git-bin.ts): never looked up here by its name.
  if (!plan.git) return { ok: false, out: 'git-missing' };
  return run([plan.git, '-c', 'core.fsmonitor=false', '-C', plan.checkout, ...args]);
}

/**
 * Where a saved ref's recipe starts: the newest of where it meets `from` and where it meets the
 * origin. A commit outside main (a rewritten history) would make `from..ref` replay that whole
 * history; what the origin already has must not be copied back either.
 */
function savedBase(from: string, ref: string): string {
  const meet = (a: string): string => { const r = git('merge-base', a, ref); return r.ok ? r.out.trim() : ''; };
  const h = meet(from);
  const u = meet('@{upstream}');
  if (h && u) return git('merge-base', '--is-ancestor', h, u).ok ? u : h;
  return h || u || from;
}

async function waitGone(pid: number, ms: number): Promise<boolean> {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (!alive(pid)) return true; await sleep(200); }
  return !alive(pid);
}

function start(): void {
  const [file, ...args] = plan.start;
  if (!file) return;
  const out = plan.log ? openSync(plan.log, 'a', 0o600) : 'ignore';
  const child = spawn(file, args, { cwd: plan.checkout, detached: true, stdio: ['ignore', out, out], env: { ...process.env, BATTUTA_SUPERVISED: '0' }, windowsHide: true });
  if (typeof out === 'number') closeSync(out);
  const pid = child.pid;
  if (pid) { children.push(pid); child.on('exit', () => exited.add(pid)); }
  child.on('error', () => { if (pid) exited.add(pid); });
  child.unref();
  say('started', child.pid);
}

/**
 * The job named in the plan starts it (kickstart): also a Battuta started by hand while its launchd
 * job is installed goes back under it. Else the supervisor starts it on its own; if nothing shows up
 * in a while, start it here. Not supervised: here.
 */
async function bringUp(rollback = false): Promise<number | null> {
  if (viaLaunchd()) await kickstart(rollback);
  else if (!plan.supervised) start();
  else {
    const end = Date.now() + plan.supervisorMs;
    let seen = false;
    while (Date.now() < end && !seen) { const l = readLock(); seen = !!l && l.pid !== plan.oldPid && alive(l.pid); if (!seen) await sleep(300); }
    if (!seen) { say('no supervisor start seen'); start(); }
  }
  return waitHealthy(plan.answerMs);
}

/**
 * A version that did not answer is stopped hard: a non-zero end keeps the supervisor's restart
 * (launchd with SuccessfulExit=false relaunches it), and it holds no work worth a graceful stop.
 */
async function stopUnanswering(): Promise<void> {
  const lock = readLock();
  const pids = new Set(children.filter(alive));
  if (lock && lock.pid !== plan.oldPid && alive(lock.pid) && !(await answers(lock))) pids.add(lock.pid);
  for (const pid of pids) { try { process.kill(pid, 'SIGKILL'); } catch { /* already gone */ } }
  for (const pid of pids) await waitGone(pid, 5000);
}

/**
 * Git, install and build run without Battuta's keys (spec 2): a git hook or an npm
 * script could read them. Only `start`, Battuta itself, keeps the whole environment. As
 * `withoutSecrets` in exec.ts, written here because this file imports nothing (the same list: a test
 * compares them).
 */
export const HELPER_CREDENTIAL_VARS = [
  'BATTUTA_SECRETS_KEY', 'BATTUTA_SECRETS_KEY_OLD',
  'ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'CLAUDE_CODE_OAUTH_TOKEN',
  'OPENAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY', 'GOOGLE_API_KEY', 'GOOGLE_GENERATIVE_AI_API_KEY',
  'DEEPSEEK_API_KEY', 'MOONSHOT_API_KEY', 'ZAI_API_KEY', 'ZHIPU_API_KEY', 'OLLAMA_API_KEY', 'MISTRAL_API_KEY',
  'GROQ_API_KEY', 'XAI_API_KEY', 'ANTHROPIC_FOUNDRY_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK', 'AZURE_OPENAI_API_KEY',
];
const toolEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => { const n = k.toUpperCase(); return !n.startsWith('BATTUTA_SECRET_') && !HELPER_CREDENTIAL_VARS.includes(n); }));

function run(cmd: string[] | null): { ok: boolean; out: string } {
  if (!cmd?.[0]) return { ok: true, out: '' };
  const inv = cmdInvocation(cmd[0], cmd.slice(1));
  try {
    const out = execFileSync(inv.file, inv.args, { cwd: plan.checkout, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15 * 60_000, ...(inv.windowsVerbatimArguments ? { windowsVerbatimArguments: true } : {}), env: toolEnv });
    return { ok: true, out };
  } catch (e) {
    const x = e as { stdout?: string; stderr?: string; message?: string };
    return { ok: false, out: `${x.stdout ?? ''}\n${x.stderr ?? x.message ?? ''}`.trim().slice(-1500) };
  }
}

/** What the new process wrote since the update began: its end says why it did not come up. */
function logTail(): string {
  if (!plan.log) return '';
  try {
    const size = statSync(plan.log).size;
    const from = Math.max(logStart, size - 1500);
    const buf = Buffer.alloc(size - from);
    const fd = openSync(plan.log, 'r');
    try { readSync(fd, buf, 0, buf.length, from); } finally { closeSync(fd); }
    return buf.toString('utf8').trim();
  } catch { return ''; }
}

function result(r: { ok: boolean; reason: string | null; detail: string; rolledBack: boolean; restarted: boolean | null; saved?: string[]; relaunch?: boolean; detached?: boolean }): void {
  const file = join(plan.home, 'update-result.json');
  const tmp = `${file}.${randomBytes(6).toString('hex')}`;
  writeFileSync(tmp, JSON.stringify({ from: plan.from, to: plan.to, at: Date.now(), seen: false, ...r }, null, 2) + '\n', { mode: 0o600 });
  renameSync(tmp, file);
}

async function main(): Promise<void> {
  say('waiting for', plan.oldPid, 'to stop', plan.from.slice(0, 7), '→', plan.to.slice(0, 7));
  // Battuta gives its sessions 10 s to stop; past a minute it is stuck.
  if (!(await waitGone(plan.oldPid, 60_000))) { try { process.kill(plan.oldPid, 'SIGKILL'); } catch { /* gone */ } await waitGone(plan.oldPid, 5000); }
  logStart = logSize();
  // A plain restart («Reiniciar Battuta»): start it again, nothing to apply or undo.
  if (plan.restartOnly) {
    if (await bringUp()) { say('restarted, it answers'); return; }
    // Nothing to go back to: said for the next start (by hand), with what the process wrote.
    say('restarted, it does not answer');
    await stopUnanswering();
    result({ ok: false, reason: 'no-answer', detail: logTail(), rolledBack: false, restarted: false, relaunch: true });
    return;
  }
  if (await bringUp()) { say('new version answers'); result({ ok: true, reason: null, detail: '', rolledBack: false, restarted: null }); return; }

  const detail = logTail();
  say('new version did not answer: going back to', plan.from.slice(0, 7));
  await stopUnanswering();
  // It came up after all (it answers now): nothing is rolled back under a running Battuta.
  if (await answering()) { say('new version answers after all'); result({ ok: true, reason: null, detail: '', rolledBack: false, restarted: null }); return; }
  // A commit made meanwhile on main (on top of the update) is never thrown away: HEAD is parked on
  // a ref of its own first, named in the detail, and the rollback goes on as usual. The same when
  // main had commits the origin does not: going back to `from` would drop them.
  const saved: string[] = [];
  const head = git('rev-parse', '--verify', '--quiet', 'HEAD').out.trim();
  let note = '';
  if (head !== plan.to || plan.local) {
    const base = plan.local ? savedBase(plan.from, head) : plan.to;
    const why = head !== plan.to ? 'HEAD moved: main had commits on top of the update' : 'main had commits that are not in the origin';
    const ref = `refs/battuta/saved/${new Date().toISOString().replace(/[-:]/g, '').replace(/\..*$/, '')}-${base.slice(0, 7)}`;
    if (git('update-ref', ref, 'HEAD').ok) {
      saved.push(ref);
      note = `${why}; they are saved in ${ref} (git cherry-pick ${base.slice(0, 7)}..${ref}).`;
      say('HEAD saved in', ref);
    } else note = `HEAD (${head || '?'}) could not be saved; nothing was reset.`;
  }
  // Only from the commit it applied, or with HEAD saved: local commits (from..to, nowhere else) are
  // never reset away unsaved. A rewritten history is not moved back: the old version runs detached.
  const ancestor = git('merge-base', '--is-ancestor', plan.from, 'HEAD').ok;
  const back = saved.length || (head === plan.to && !plan.local)
    ? ancestor ? git('reset', '--quiet', '--keep', plan.from) : git('checkout', '--quiet', '--detach', plan.from)
    : { ok: false, out: '' };
  const steps = back.ok ? [run(plan.install), run(plan.build)] : [];
  const bad = steps.find((s) => !s.ok);
  if (!back.ok) say('git reset failed or not done', back.out);
  if (bad) say('rebuilding the previous version failed', bad.out);
  const why = [detail, note, back.ok ? '' : back.out, bad?.out ?? ''].filter(Boolean).join('\n\n');
  const reason = back.ok && !bad ? 'no-answer' : 'rollback-failed';
  // Said before restarting, so the page knows even if the previous version takes a while.
  result({ ok: false, reason, detail: why, rolledBack: back.ok, restarted: null, saved, ...(ancestor ? {} : { detached: true }) });
  // Whatever is on disk is brought up again: Battuta is never left stopped by the helper.
  await stopUnanswering();
  const up = await bringUp(true);
  say(up ? 'previous version answers' : 'previous version did not answer either');
  result({ ok: false, reason, detail: why, rolledBack: back.ok, restarted: !!up, saved, ...(ancestor ? {} : { detached: true }) });
}


// --- Switching the app's version -----------------------------------------------------------
//
// The protocol the app's entry reads (packaged.ts) and every version settles at its start
// (release-switch.ts): `versions/pending` «step from to pid», renamed into place at each step, and
// `pending.beat`, touched every 2 s while this helper lives. The steps:
//
//   0 take versions/.lock (the same lock as an install; kept to the end)
//   1 pending = copying, the beat starts        2 the old Battuta is gone
//   3 the data's JSON stores into <backup>.tmp, renamed to <backup> once whole
//   4 pending = copied                           5 current = to, THEN pending = switched
//   6 the new version is started: by launchd (kickstart) when supervised, else the app's entry
//   7 the new version confirms itself (it removes pending after it has listened a while)
//   8a confirmed: the result, old versions removed (never one in use), the lock given back
//   8b not confirmed in time: pending = rolling-back, the new one stopped, started again (the entry
//      picks `from`, which restores the data under its own battuta.lock), the lock given back
//
// The old Battuta exits with 0 before step 2, so launchd (KeepAlive, SuccessfulExit=false) does
// not start anything while the data is copied.

const SWITCH_LOCK_STALE_MS = 2 * 3600_000;
let beatTimer: ReturnType<typeof setInterval> | null = null;

function writeAtomic(file: string, text: string): void {
  const tmp = `${file}.${randomBytes(4).toString('hex')}`;
  writeFileSync(tmp, text, { mode: 0o600 });
  renameSync(tmp, file);
}

function setStep(step: string): void {
  writeAtomic(join(plan.versionsDir!, 'pending'), `${step} ${plan.from} ${plan.to} ${process.pid}\n`);
  say('switch step', step);
}

function beat(): void {
  const f = join(plan.versionsDir!, 'pending.beat');
  try { const t = new Date(); utimesSync(f, t, t); } catch { try { writeFileSync(f, '', { mode: 0o600 }); } catch { /* next beat */ } }
}

function startBeat(): void { beat(); beatTimer = setInterval(beat, 2000); }
function stopBeat(): void { if (beatTimer) clearInterval(beatTimer); beatTimer = null; }

/** Tests only: stop here, as a power cut would (no cleaning, no lock given back). */
function cutAt(step: NonNullable<Plan['stopAt']>): void {
  if (plan.stopAt === step) { say('stopped at', step, '(test)'); process.exit(0); }
}

/** versions/.lock, as release-install.ts takes it: «pid nonce», linked whole into place; a stale one taken over exclusively (`.lock.take`). */
function takeVersionsLock(): (() => void) | null {
  const dir = plan.versionsDir!;
  const file = join(dir, '.lock');
  const mine = `${process.pid} ${randomBytes(6).toString('hex')}\n`;
  const tmp = join(dir, `.lock.${process.pid}.${randomBytes(6).toString('hex')}`);
  const stale = (text: string, mtime: number, maxAge: number) => {
    const pid = Number(text.split(' ')[0]);
    return !(Number.isInteger(pid) && pid > 1 && alive(pid)) || (mtime > 0 && Date.now() - mtime > maxAge);
  };
  writeFileSync(tmp, mine, { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        linkSync(tmp, file);
        return () => { try { if (readFileSync(file, 'utf8') === mine) rmSync(file, { force: true }); } catch { /* gone */ } };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        let text = '';
        let mtime = 0;
        try { text = readFileSync(file, 'utf8'); mtime = statSync(file).mtimeMs; } catch { continue; }
        if (!stale(text, mtime, SWITCH_LOCK_STALE_MS)) return null;
        const take = join(dir, '.lock.take');
        try { linkSync(tmp, take); } catch (te) {
          if ((te as NodeJS.ErrnoException).code !== 'EEXIST') throw te;
          try { if (stale(readFileSync(take, 'utf8'), statSync(take).mtimeMs, 60_000)) rmSync(take, { force: true }); } catch { /* gone */ }
          continue;
        }
        try { if (readFileSync(file, 'utf8') === text) renameSync(file, join(dir, `.lock.stale.${randomBytes(6).toString('hex')}`)); } catch { /* gone */ } finally {
          try { if (readFileSync(take, 'utf8') === mine) rmSync(take, { force: true }); } catch { /* gone */ }
        }
      }
    }
  } finally { rmSync(tmp, { force: true }); }
  return null;
}

/**
 * The JSON stores at the top of the data folder, copied without blocking: the beat goes on however
 * long it takes. Never the token or the lock (not .json); the encrypted keys (`secrets.enc.json`) and
 * the other credential files (`passkeys.json`, `calendar-token.json`, a hash) do go, so that going
 * back finds them as they were, inside the data folder (0700) and
 * removed once the switch settles. The master key (`secrets.key`) is not .json and never goes.
 */
async function backUpData(): Promise<void> {
  const backup = plan.backup!;
  const tmp = `${backup}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(dirname(backup), { recursive: true, mode: 0o700 });
  mkdirSync(tmp, { mode: 0o700 });
  for (const name of readdirSync(plan.home)) {
    if (!name.endsWith('.json')) continue;
    const src = join(plan.home, name);
    try { if (!lstatSync(src).isFile()) continue; } catch { continue; }
    const dst = join(tmp, name);
    await copyFileAsync(src, dst);
    // On the disk before it counts: a backup renamed into place after a power cut is never a short one.
    const fh = await openAsync(dst, 'r');
    try { await fh.sync(); } finally { await fh.close(); }
  }
  syncDir(tmp);
  rmSync(backup, { recursive: true, force: true });
  renameSync(tmp, backup);
  syncDir(dirname(backup));
}

/** Someone other than the old Battuta holds battuta.lock and is alive (started, answering or not). */
const anotherStarted = (): boolean => { const l = readLock(); return !!l && l.pid !== plan.oldPid && alive(l.pid); };

const viaLaunchd = (): boolean => !!(plan.launchctl && plan.launchdTarget);

/**
 * launchd starts it (kickstart); if launchctl refuses, or nothing shows up within supervisorMs (the
 * job booted out, another domain), the entry is started here, so Battuta is never left stopped.
 * `replace` (a rollback): `-k`, so a version the job still runs is stopped and the one on disk starts.
 */
async function kickstart(replace = false): Promise<void> {
  const r = run([plan.launchctl!, 'kickstart', ...(replace ? ['-k'] : []), plan.launchdTarget!]);
  say('launchctl kickstart', plan.launchdTarget, r.ok ? 'ok' : r.out);
  if (!r.ok) { say('launchctl kickstart failed: starting the entry'); start(); return; }
  const end = Date.now() + plan.supervisorMs;
  while (Date.now() < end && !anotherStarted()) await sleep(300);
  if (!anotherStarted()) { say('launchd started nothing: starting the entry'); start(); }
}

/** The new version, or the previous one after rolling back. Supervised: launchd starts it (kickstart). Else the entry, here. */
async function bringUpSwitch(): Promise<number | null> {
  if (plan.supervised && viaLaunchd()) await kickstart();
  else start();
  return waitHealthy(plan.answerMs);
}

const pendingGone = (): boolean => { try { lstatSync(join(plan.versionsDir!, 'pending')); return false; } catch { return true; } };
/** `pending` is still this helper's own (another Battuta did not settle it meanwhile). */
const pendingMine = (): boolean => { try { return Number(readFileSync(join(plan.versionsDir!, 'pending'), 'utf8').trim().split(/\s+/)[3]) === process.pid; } catch { return false; } };
const current = (): string => { try { return readFileSync(join(plan.versionsDir!, 'current'), 'utf8').trim(); } catch { return ''; } };
const finalSaid = (): string => { try { return readFileSync(join(plan.versionsDir!, 'pending.final'), 'utf8').trim(); } catch { return ''; } };

/** The end of the switch is decided once, here or by the new version (release-switch.ts `decideFinal`). */
function decide(outcome: 'confirmed' | 'rolling-back'): boolean {
  const file = join(plan.versionsDir!, 'pending.final');
  try { writeFileSync(file, `${outcome}\n`, { mode: 0o600, flag: 'wx' }); return true; } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return finalSaid() === outcome;
  }
}

/** Old versions away: never `from`, `to`, the pointer's, one a live Battuta runs, nor anything else. */
function prune(): void {
  const dir = plan.versionsDir!;
  const keep = new Set([plan.from, plan.to, current()]);
  try {
    for (const name of readdirSync(join(dir, '.in-use'))) {
      const pid = Number(name);
      if (Number.isInteger(pid) && pid > 1 && alive(pid)) { try { keep.add(readFileSync(join(dir, '.in-use', name), 'utf8').trim()); } catch { /* gone */ } }
      else rmSync(join(dir, '.in-use', name), { force: true });
    }
  } catch { /* no marks */ }
  for (const name of readdirSync(dir)) {
    if (!/^(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})\.(0|[1-9]\d{0,5})$/.test(name) || keep.has(name)) continue;
    say('removing old version', name);
    rmSync(join(dir, name), { recursive: true, force: true });
  }
}

function switchResult(ok: boolean, reason: string | null): void {
  try {
    const file = join(plan.home, 'release-result.json');
    writeAtomic(file, JSON.stringify({ ok, from: plan.from, to: plan.to, at: Date.now(), seen: false, reason }, null, 2) + '\n');
  } catch (e) { say('writing the result failed', e); }
}

/** A folder's entries on the disk (best effort: not every system lets a folder be synced). */
function syncDir(dir: string): void {
  try { const fd = openSync(dir, 'r'); try { fsyncSync(fd); } finally { closeSync(fd); } } catch { /* best effort */ }
}

async function switchMain(): Promise<void> {
  say('switch', plan.from, '→', plan.to, 'waiting for', plan.oldPid);
  let unlock: (() => void) | null = null;
  let currentWritten = false;
  try {
    unlock = takeVersionsLock();
    if (!unlock) {
      // Another install or switch holds the versions: nothing is touched, the same version comes back.
      say('the versions are busy: not switching');
      if (!(await waitGone(plan.oldPid, 60_000))) { try { process.kill(plan.oldPid, 'SIGKILL'); } catch { /* gone */ } }
      switchResult(false, 'helper-failed');
      await bringUpSwitch();
      return;
    }
    // The data folder this switch belongs to: another person's Battuta on the account leaves it alone.
    writeAtomic(join(plan.versionsDir!, 'pending.home'), `${plan.home}\n`);
    rmSync(join(plan.versionsDir!, 'pending.final'), { force: true });
    setStep('copying');
    startBeat();
    cutAt('copying');
    if (!(await waitGone(plan.oldPid, 60_000))) { try { process.kill(plan.oldPid, 'SIGKILL'); } catch { /* gone */ } await waitGone(plan.oldPid, 5000); }
    await backUpData();
    setStep('copied');
    cutAt('copied');
    writeAtomic(join(plan.versionsDir!, 'current'), `${plan.to}\n`);
    currentWritten = true;
    cutAt('current');
    setStep('switched');
    cutAt('switched');
    logStart = logSize();
    const up = await bringUpSwitch();
    // The new version confirms itself once it has listened a while: pending goes. Measured on a
    // window counted only while this helper runs (a computer asleep meanwhile does not count), with one last look at the end.
    if (up) {
      // Only time this helper saw passing counts (at most 1 s per turn): a computer asleep meanwhile
      // (macOS's clocks count sleep too) does not use the new version's window up.
      const window = (plan.confirmMs ?? 45_000) + 15_000;
      let seen = 0;
      let last = Date.now();
      while (seen < window && !pendingGone() && pendingMine()) {
        await sleep(400);
        const now = Date.now();
        seen += Math.min(Math.max(now - last, 0), 1000);
        last = now;
      }
    }
    if (pendingGone() || !pendingMine()) {
      // Confirmed by the new version, or settled by another start meanwhile: only the pointer says which.
      const confirmed = finalSaid() === 'confirmed' || (pendingGone() && current() === plan.to);
      say(confirmed ? 'the new version confirmed itself' : 'the switch was settled by another start');
      stopBeat();
      if (confirmed) { switchResult(true, null); try { prune(); } catch (e) { say('removing old versions failed', e); } }
      return;
    }
    if (!decide('rolling-back')) {
      // The new version confirmed itself at the very last moment: it stays.
      say('the new version confirmed itself at the deadline');
      stopBeat();
      switchResult(true, null);
      return;
    }
    await rollBack(up ? 'did not confirm itself' : 'did not answer');
  } catch (e) {
    say('the switch failed', e);
    // Never left stopped: before the pointer moved, nothing changed (pending goes, the same version
    // comes back); after it, back as for a version that did not come up.
    try {
      if (!currentWritten) {
        for (const f of ['pending', 'pending.beat', 'pending.home', 'pending.final']) rmSync(join(plan.versionsDir!, f), { force: true });
        switchResult(false, 'interrupted');
        stopBeat();
        // The old Battuta may still be closing (and holding the lock): gone first, then started again.
        if (!(await waitGone(plan.oldPid, 60_000))) { try { process.kill(plan.oldPid, 'SIGKILL'); } catch { /* gone */ } await waitGone(plan.oldPid, 5000); }
        if (!anotherStarted()) await bringUpSwitch();
      } else if (pendingMine()) {
        try { decide('rolling-back'); } catch { /* said below */ }
        await rollBack('the switch failed');
      }
    } catch (e2) { say('recovering from the failed switch failed', e2); }
  } finally {
    stopBeat();
    unlock?.();
  }
}

/** Back: said first (the entry and every version then pick `from`), then the new one stopped and Battuta started again; `from` restores under its own battuta.lock. */
async function rollBack(why: string): Promise<void> {
  say(`the new version ${why}: going back to`, plan.from, logTail());
  setStep('rolling-back');
  stopBeat();
  await stopUnanswering();
  const lock = readLock();
  // Only the trial version is stopped: the lock holder is killed while the switch is still this one's.
  if (lock && lock.pid !== plan.oldPid && alive(lock.pid) && pendingMine()) { try { process.kill(lock.pid, 'SIGKILL'); } catch { /* gone */ } await waitGone(lock.pid, 5000); }
  const up = await bringUpSwitch();
  say(up ? 'the previous version answers' : 'the previous version did not answer either');
}

if (asScript) {
  try { await (plan.mode === 'switch' ? switchMain() : main()); } catch (e) { say('failed', e); } finally { rmSync(dirname(planFile), { recursive: true, force: true }); }
}
