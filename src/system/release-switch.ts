import { chmod, copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { parseVersion } from './release-manifest.ts';
import { addFailed } from './release-install.ts';
import { pidAlive } from './lock.ts';
import { readJson, writeJsonAtomic } from './store.ts';

/**
 * Switching the app's version, as each version sees it when it starts. The helper
 * (update-helper.ts, `switch`) keeps `versions/pending` («step from to pid») and `pending.beat`, as
 * the app's entry reads them (packaged.ts). This runs in main.ts right after Battuta takes
 * `battuta.lock` and before anything opens the data: if another Battuta answers, that one is opened
 * and nothing here runs.
 *
 * - `switched`, this is `to`, the helper alive: the new version, on trial. It confirms itself after
 *   it has listened for a while (confirmSwitch): `pending` goes, then the backup.
 * - `copying`/`copied` with the helper alive: it waits for the switch (the entry does too).
 * - anything else (`rolling-back`, the helper gone, a step not known): back. The backup of the data
 *   is restored if the new version may have run (`switched`, `rolling-back`) and the backup is whole;
 *   the pointer goes back to `from` (or away, for the app's own copy); `to` is not offered again; the
 *   result is said; `pending` goes, then the backup. Every step can be done again: a restore cut half
 *   way is done whole by the next start.
 *
 * The helper counts as alive with its pid alive (not 0 or 1) and a beat between 2 s ahead and 15 s
 * old, as the entry has it: after a power cut the pid may be another process.
 */

export interface PendingSwitch { step: string; from: string; to: string; pid: number }

export function parsePending(text: string): PendingSwitch | null {
  const f = text.trim().split(/\s+/);
  if (f.length !== 4) return null;
  const [step = '', from = '', to = '', pidText = ''] = f;
  const pid = Number(pidText);
  if (!/^[a-z-]+$/.test(step) || !parseVersion(from) || !parseVersion(to) || !/^\d+$/.test(pidText) || !Number.isSafeInteger(pid)) return null;
  return { step, from, to, pid };
}

/** `pending`, only as a regular file; a damaged one reads as a switch to go back from (step unknown). */
export async function readPending(versionsDir: string): Promise<PendingSwitch | null> {
  const file = join(versionsDir, 'pending');
  const st = await lstat(file).catch(() => null);
  if (!st || !st.isFile()) return null;
  return parsePending(await readFile(file, 'utf8').catch(() => ''));
}

export async function helperAlive(versionsDir: string, pid: number, now: number = Date.now()): Promise<boolean> {
  if (!Number.isInteger(pid) || pid <= 1 || !pidAlive(pid)) return false;
  const st = await lstat(join(versionsDir, 'pending.beat')).catch(() => null);
  if (!st || !st.isFile()) return false;
  const age = now - st.mtimeMs;
  return age >= -2000 && age <= 15_000;
}

export const backupDirOf = (home: string, from: string, to: string): string => join(home, 'update-backup', `${from}-${to}`);

const RESULT = 'release-result.json';
const ResultSchema = z.object({
  ok: z.boolean(), from: z.string(), to: z.string(), at: z.number(), seen: z.boolean(),
  reason: z.enum(['no-answer', 'interrupted', 'helper-failed']).nullable(),
}).strict();
export type ReleaseResult = z.infer<typeof ResultSchema>;
export const readReleaseResult = (home: string): Promise<ReleaseResult | null> => readJson(join(home, RESULT), ResultSchema.nullable(), () => null);
export const writeReleaseResult = (home: string, r: ReleaseResult): Promise<void> => writeJsonAtomic(join(home, RESULT), r, { mode: 0o600 });

/**
 * Each file of a whole backup back over the data (temporary file, then rename), so the data is again
 * as it was before the switch. A top-level store not in the backup (which holds every one there
 * was: the trial version created it, a key or a passkey added on it) is set aside as
 * `<name>.rolled-back-<time>`, never deleted: it no longer counts as a store, and nothing of it is lost.
 */
async function restore(backup: string, home: string): Promise<void> {
  const kept = new Set<string>();
  for (const name of await readdir(backup)) {
    const src = join(backup, name);
    if (!(await lstat(src)).isFile()) continue;
    kept.add(name);
    const tmp = join(home, `.${name}.restore-${randomBytes(4).toString('hex')}`);
    await copyFile(src, tmp);
    await rename(tmp, join(home, name));
  }
  const at = Date.now();
  for (const name of await readdir(home)) {
    if (!name.endsWith('.json') || kept.has(name)) continue;
    const st = await lstat(join(home, name)).catch(() => null);
    if (st?.isFile()) await rename(join(home, name), join(home, `${name}.rolled-back-${at}`));
  }
}

async function writePointer(versionsDir: string, version: string | null): Promise<void> {
  const file = join(versionsDir, 'current');
  if (version === null) { await rm(file, { force: true }); return; }
  const tmp = `${file}.${randomBytes(4).toString('hex')}`;
  await writeFile(tmp, `${version}\n`, { mode: 0o600 });
  await rename(tmp, file);
}

async function removeBackups(home: string): Promise<void> {
  const dir = join(home, 'update-backup');
  for (const name of await readdir(dir).catch(() => [] as string[])) await rm(join(dir, name), { recursive: true, force: true });
}

/** Leftovers of a cut: restore temporaries in the data, helper folders older than a day. */
async function sweepLeftovers(home: string): Promise<void> {
  for (const name of await readdir(home).catch(() => [] as string[])) {
    if (name.startsWith('.') && name.includes('.restore-')) await rm(join(home, name), { force: true }).catch(() => {});
  }
  const helpers = join(home, 'update-helper');
  for (const name of await readdir(helpers).catch(() => [] as string[])) {
    const st = await stat(join(helpers, name)).catch(() => null);
    if (st && Date.now() - st.mtimeMs > 24 * 3600_000) await rm(join(helpers, name), { recursive: true, force: true }).catch(() => {});
  }
}

/** The files that make up a switch under way, besides `current`. */
async function clearSwitch(versionsDir: string): Promise<void> {
  for (const f of ['pending', 'pending.beat', 'pending.home', 'pending.final']) await rm(join(versionsDir, f), { force: true });
}

/**
 * The end of a switch is decided once (`pending.final`, created exclusively): confirmed by the new
 * version or rolling back by the helper, never both. True if `outcome` is the decision.
 */
export async function decideFinal(versionsDir: string, outcome: 'confirmed' | 'rolling-back'): Promise<boolean> {
  const file = join(versionsDir, 'pending.final');
  try { await writeFile(file, `${outcome}\n`, { mode: 0o600, flag: 'wx' }); return true; } catch (e) {
    if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    return (await readFile(file, 'utf8').catch(() => '')).trim() === outcome;
  }
}

/** Whether this switch is this data folder's: the helper names it in `pending.home` (a switch of another person on the same account is left alone). */
async function samePlaceAsync(a: string, b: string): Promise<boolean> {
  const real = async (p: string) => realpath(p).catch(() => p);
  return (await real(a)) === (await real(b));
}

/** A missing `pending.home` counts as this folder's: the helper writes it before `pending`, so only a switch from before it lacks one. */
async function ownSwitch(versionsDir: string, home: string): Promise<boolean> {
  const named = (await readFile(join(versionsDir, 'pending.home'), 'utf8').catch(() => '')).trim();
  if (!named) return true;
  const real = async (p: string) => realpath(p).catch(() => p);
  return (await real(named)) === (await real(home));
}

export type Settle =
  | { kind: 'none' }
  | { kind: 'confirm'; to: string }
  | { kind: 'restored'; from: string; to: string; data: boolean }
  /** This is the trial version, and the switch is going back: it must not run (the entry then picks the previous one). */
  | { kind: 'refuse'; from: string; to: string };

/**
 * Throws if something it had to do failed (a restore, the pointer): the caller must then not open
 * the data. Once the data and the pointer are back, `pending` goes at once; the rest (the failed
 * list, the result for the page) is best effort, so nothing done twice can restore over newer data.
 */
export async function settleSwitch(o: {
  versionsDir: string; home: string; running: string;
  /** The folder of the code that runs (the one above `src/`): only a download of `to` is the trial version. */
  codeRoot?: string;
  waitMs?: number; now?: () => number;
}): Promise<Settle> {
  const now = o.now ?? Date.now;
  const deadline = now() + (o.waitMs ?? 120_000);
  for (;;) {
    const pendingFile = join(o.versionsDir, 'pending');
    const exists = (await lstat(pendingFile).catch(() => null)) !== null;
    if (!exists) {
      // A backup with no switch under way is left from one that finished: it goes.
      await removeBackups(o.home);
      await sweepLeftovers(o.home);
      return { kind: 'none' };
    }
    if (!(await ownSwitch(o.versionsDir, o.home))) return { kind: 'none' };
    const p = await readPending(o.versionsDir);
    const alive = p ? await helperAlive(o.versionsDir, p.pid, now()) : false;
    if (p && alive && p.step === 'switched' && p.to === o.running) return { kind: 'confirm', to: p.to };
    if (p && alive && (p.step === 'copying' || p.step === 'copied') && now() < deadline) {
      await new Promise((r) => setTimeout(r, 200));
      continue;
    }
    // A pending line that makes no sense names nothing to restore: only the line goes.
    if (!p) {
      await clearSwitch(o.versionsDir);
      return { kind: 'none' };
    }
    // The trial version itself, with the switch going back: it touches nothing and does not run.
    // Only the downloaded copy of `to` is: the app's own copy at that version (an installer put in to
    // recover) settles as the previous version would, and runs.
    const trial = p.to === o.running && (!o.codeRoot || await samePlaceAsync(o.codeRoot, join(o.versionsDir, p.to, 'app')));
    if (trial) return { kind: 'refuse', from: p.from, to: p.to };
    const backup = backupDirOf(o.home, p.from, p.to);
    const mayHaveRun = p.step === 'switched' || p.step === 'rolling-back';
    const whole = (await stat(backup).catch(() => null))?.isDirectory() ?? false;
    const data = mayHaveRun && whole;
    if (data) await restore(backup, o.home);
    const fromKept = (await stat(join(o.versionsDir, p.from)).catch(() => null))?.isDirectory() ?? false;
    await writePointer(o.versionsDir, fromKept ? p.from : null);
    await clearSwitch(o.versionsDir);
    // The version that failed is not offered again; never the one that runs now (the app's own copy at `to`).
    if (mayHaveRun && p.to !== o.running) await addFailed(o.versionsDir, p.to).catch(() => {});
    await writeReleaseResult(o.home, { ok: false, from: p.from, to: p.to, at: now(), seen: false, reason: mayHaveRun ? 'no-answer' : 'interrupted' }).catch(() => {});
    await removeBackups(o.home).catch(() => {});
    return { kind: 'restored', from: p.from, to: p.to, data };
  }
}

/**
 * The new version confirms itself: it has listened for a while, `pending` still names this very
 * switch, and the end is not decided as going back. `pending` goes first (the switch is done), then
 * the backup. False if it was not this one, or the helper decided to go back first.
 */
export async function confirmSwitch(o: { versionsDir: string; home: string; to: string; now?: () => number }): Promise<boolean> {
  const p = await readPending(o.versionsDir);
  if (!p || p.step !== 'switched' || p.to !== o.to) return false;
  if (!(await ownSwitch(o.versionsDir, o.home))) return false;
  if (!(await decideFinal(o.versionsDir, 'confirmed'))) return false;
  // pending.final stays (it says «confirmed» to the helper); the helper clears it at the next switch.
  for (const f of ['pending', 'pending.beat', 'pending.home']) await rm(join(o.versionsDir, f), { force: true });
  await removeBackups(o.home).catch(() => {});
  await writeReleaseResult(o.home, { ok: true, from: p.from, to: p.to, at: (o.now ?? Date.now)(), seen: false, reason: null }).catch(() => {});
  return true;
}

/** This Battuta runs `version`: a mark the helper's cleaning of old versions respects. */
export async function markInUse(versionsDir: string, version: string): Promise<() => Promise<void>> {
  const dir = join(versionsDir, '.in-use');
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(dir, String(process.pid));
  await writeFile(file, `${version}\n`, { mode: 0o600 });
  return () => rm(file, { force: true });
}

/** The versions some live Battuta of this account runs. */
export async function versionsInUse(versionsDir: string): Promise<string[]> {
  const dir = join(versionsDir, '.in-use');
  const out = new Set<string>();
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    const pid = Number(name);
    if (!Number.isInteger(pid) || pid <= 1 || !pidAlive(pid)) continue;
    const v = (await readFile(join(dir, name), 'utf8').catch(() => '')).trim();
    if (parseVersion(v)) out.add(v);
  }
  return [...out];
}

/** What the helper gets for a switch (update-helper.ts, `mode: 'switch'`). */
export interface SwitchPlan {
  mode: 'switch';
  checkout: string; git: null; home: string; from: string; to: string; oldPid: number; supervised: boolean; local: false;
  /** The app's stable entry (`Contents/Resources/bin/battuta start --background`), when not supervised. */
  start: string[]; install: null; build: null; log: string | null;
  answerMs: number; stableMs: number; supervisorMs: number;
  versionsDir: string; backup: string; confirmMs: number;
  launchctl: string | null; launchdTarget: string | null;
  stopAt?: 'copying' | 'copied' | 'current' | 'switched' | null;
}

// Read when this code loads: the helper that runs is the one of the version running now, never the
// one the switch brings (a broken new version must not be in charge of its own rollback).
const helperSource = readFile(new URL('./update-helper.ts', import.meta.url), 'utf8').catch(() => null);

/**
 * Starts the helper for a switch, on its own, from a folder of this person's data (0700, never a
 * shared temporary folder: its plan names what gets run), with the Node of the version that runs now.
 */
/**
 * The helper restarts Battuta itself, so it gets this process's whole environment, keys included
 * (BATTUTA_SECRETS_KEY, BATTUTA_SECRET_*): it takes them out of git and npm itself (update-helper.ts).
 */
export async function launchSwitchHelper(plan: SwitchPlan, o: { /** Tests: the helper's environment (default: this process's). */ env?: Record<string, string> } = {}): Promise<{ ok: true; pid: number } | { ok: false; detail: string }> {
  const source = await helperSource;
  if (!source) return { ok: false, detail: 'helper-missing' };
  try {
    const parent = join(plan.home, 'update-helper');
    await mkdir(parent, { recursive: true, mode: 0o700 });
    await chmod(parent, 0o700);
    const dir = await mkdtemp(join(parent, 'run-'));
    const script = join(dir, 'update-helper.ts');
    await writeFile(script, source, { mode: 0o600 });
    await writeFile(join(dir, 'plan.json'), JSON.stringify(plan), { mode: 0o600 });
    const out = await open(join(plan.home, 'update.log'), 'a', 0o600);
    const child = spawn(process.execPath, [script, join(dir, 'plan.json')], { cwd: dir, detached: true, stdio: ['ignore', out.fd, out.fd], windowsHide: true, ...(o.env ? { env: o.env } : {}) });
    await out.close();
    if (!child.pid) return { ok: false, detail: 'helper-not-started' };
    child.unref();
    return { ok: true, pid: child.pid };
  } catch (e) {
    return { ok: false, detail: e instanceof Error ? e.message : String(e) };
  }
}

/**
 * The versions are busy: a switch under way (`pending`) or an install or switch holding the lock (a
 * live pid). Asked before Battuta stops for a switch, so it never stops for nothing.
 */
export async function versionsBusy(versionsDir: string): Promise<boolean> {
  if ((await lstat(join(versionsDir, 'pending')).catch(() => null)) !== null) return true;
  const text = await readFile(join(versionsDir, '.lock'), 'utf8').catch(() => '');
  const pid = Number(text.split(' ')[0]);
  return Number.isInteger(pid) && pid > 1 && pidAlive(pid);
}
