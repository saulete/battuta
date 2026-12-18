#!/usr/bin/env node
import { chosenLang } from './system/chosen-lang.ts';
import { createApp, loadSettings, systemLang } from './wiring.ts';
import { resolvePaths } from './system/paths.ts';
import { acquireLock, acquireLockWaiting, readLock, isStarting, waitForStart, WAIT_OTHER_HOST_MS, type LockInfo } from './system/lock.ts';
import { loadOrCreateToken, readToken, rotateToken } from './system/token.ts';
import { openUrl } from './system/open.ts';
import { runChecks } from './system/checks.ts';
import { ensureDir } from './system/store.ts';
import { isOurBattuta, masterGet, masterPost } from './server/client.ts';
import { describeWork, parseDuration, waitFree, HELD_SENTINEL, FREE_SENTINEL } from './system/wait-free.ts';
import type { SelfUpdateWait } from './shared/api.ts';
import { resolveListen } from './server/listen.ts';
import { makeT } from './shared/i18n/t.ts';
import { currentPlan, installAutostart, removeAutostart, autostartInstalled } from './system/autostart.ts';
import { doctorReport, sessionsDamage, unreadableReport } from './system/doctor.ts';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { ownByFolder } from './system/own-file.ts';
import { PASSWORD_FILE, setPassword as writePassword } from './core/password.ts';
import { PASSWORD_MAX, PASSWORD_MIN, passwordProblem } from './system/password.ts';
import { readSecret } from './system/secret-prompt.ts';
import { OPEN_TO } from './shared/open-to.ts';
import { resolveModules, defaultChoice } from './shared/modules.ts';
import { appRun, readPackaged, versionsDirOf } from './system/packaged.ts';
import { settleSwitch, confirmSwitch, markInUse } from './system/release-switch.ts';
import { closeThenRelease } from './system/shutdown.ts';
import { systemLocale } from './system/locale.ts';

/** The folder above src/: where packaged.json is when this is the app. */
const CODE_ROOT = fileURLToPath(new URL('..', import.meta.url));
/** The new version on trial confirms itself after listening this long: the helper waits for it. */
const CONFIRM_AFTER_MS = 30_000;

// Started by launchd (the autostart job, an update's kickstart) or the Finder, Battuta gets no LANG:
// the system's, before anything is read or started, so its sessions and what they run get it too.
systemLocale(process.env);
const env = process.env;
const paths = resolvePaths(env);
const settings = await loadSettings(paths);
const t = makeT(chosenLang(paths.battutaHome) ?? systemLang(env));
// A bad BATTUTA_LISTEN_HOST, BATTUTA_PORT or BATTUTA_PUBLIC_URL: its message, not a stack trace.
const listen = (() => {
  try { return resolveListen(env, settings.port); } catch (e) {
    console.error(`battuta: ${e instanceof Error ? e.message : String(e)}`);
    process.exit(1);
  }
})();

/**
 * The running Battuta, only if it proves it holds our token. With `waitStart` (`open`), one that is
 * starting (it holds the lock and does not answer yet) is waited for, as `start` does: a click on
 * the icon during a slow first start opens it once it answers. `stop`, `wait-free` and
 * `rotate-token` answer at once, as before.
 */
async function running(waitStart = false): Promise<{ port: number; token: string } | null> {
  const [lock, token] = await Promise.all([readLock(paths.battutaHome), readToken(paths.battutaHome)]);
  if (!lock || !token) return null;
  if (await isOurBattuta(lock.port, token)) return { port: lock.port, token };
  if (!waitStart || !isStarting(lock, Date.now())) return null;
  console.log(t('cli.waitingStart'));
  const w = await waitForStart(paths.battutaHome, (held) => isOurBattuta(held.port, token));
  return typeof w === 'object' ? { port: w.port, token } : null;
}

/** Opens the page with a one-time code (60 s): the token never goes into a URL or a command line. */
async function openPage(port: number, token: string): Promise<boolean> {
  const r = await masterPost<{ code: string }>(port, token, '/api/open-code').catch(() => null);
  if (!r?.body?.code) return false;
  const toIdx = process.argv.indexOf('--to');
  const to = toIdx > 0 ? process.argv[toIdx + 1] : undefined;
  const fileIdx = process.argv.indexOf('--file');
  const file = fileIdx > 0 ? process.argv[fileIdx + 1] : undefined;
  // On a server the browser is elsewhere: the link uses the public address and is printed, not opened.
  const base = listen.publicOrigin ?? `http://127.0.0.1:${port}`;
  const url = `${base}/${file ? `?open=${encodeURIComponent(file)}` : ''}#c=${r.body.code}${to && OPEN_TO.test(to) ? `&to=${to}` : ''}`;
  if (process.argv.includes('--print') || listen.publicOrigin) console.log(url);
  else openUrl(url);
  return true;
}

async function start(): Promise<void> {
  await ensureDir(paths.battutaHome);
  const token = await loadOrCreateToken(paths.battutaHome);
  const isHeld = (held: LockInfo) => isOurBattuta(held.port, token);
  // Another machine's live lock: wait for its heartbeat to stop (a replaced container's old lock),
  // saying so. It only probes 127.0.0.1 for the token proof, never the other machine's port.
  let lock = await acquireLockWaiting(paths.battutaHome, listen.port, isHeld, {
    onWait: (other) => console.log(t('cli.lockElsewhereWait', { host: other.host, seconds: Math.round(WAIT_OTHER_HOST_MS / 1000) })),
  });
  // Another Battuta is starting and does not answer yet: wait for it and open that one. If it dies
  // meanwhile, try to take the lock again (a few times at most: each wait has its own limit).
  for (let tries = 0; !lock.ok && lock.starting && tries < 3; tries++) {
    console.log(t('cli.waitingStart'));
    const w = await waitForStart(paths.battutaHome, isHeld);
    if (w === 'timeout') {
      console.error(t('cli.startStuck', { pid: lock.pid }));
      process.exitCode = 1;
      return;
    }
    lock = w === 'gone' ? await acquireLock(paths.battutaHome, listen.port, isHeld) : { ok: false, ...w };
  }
  if (!lock.ok && lock.starting) {
    console.error(t('cli.startStuck', { pid: lock.pid }));
    process.exitCode = 1;
    return;
  }
  if (!lock.ok && lock.elsewhere) {
    console.error(t('cli.lockElsewhere', { host: lock.elsewhere.host }));
    process.exitCode = 1;
    return;
  }
  if (!lock.ok) {
    console.log(t('cli.alreadyRunning', { pid: lock.pid, port: lock.port }));
    if (lock.port && !process.argv.includes('--background')) await openPage(lock.port, token);
    return;
  }
  // A switch of the app's version, settled here: after the lock (another Battuta that answers
  // was opened above, and nothing here runs), before anything opens the data. The new version on
  // trial confirms itself once it has listened a while; any other start goes back and restores.
  const packaged = await readPackaged(CODE_ROOT);
  const versionsDir = packaged?.version ? versionsDirOf(paths.userHome) : null;
  let confirmAs: string | null = null;
  if (versionsDir && packaged?.version) {
    let s: Awaited<ReturnType<typeof settleSwitch>>;
    try {
      s = await settleSwitch({ versionsDir, home: paths.battutaHome, running: packaged.version, codeRoot: CODE_ROOT });
    } catch (e) {
      // A restore that failed half way: the data is not opened on a mix of old and new stores. The
      // next start does it again whole.
      console.error(`battuta: going back from a version switch failed, the data is not opened: ${e instanceof Error ? e.message : String(e)}`);
      await lock.release();
      process.exitCode = 1;
      return;
    }
    if (s.kind === 'refuse') {
      // The trial version, while the switch goes back: it does not run (non-zero: under launchd the
      // job starts again, and the app's entry then picks the previous version).
      console.error(`battuta: version ${s.to} is going back to ${s.from}; it does not start.`);
      await lock.release();
      process.exitCode = 3;
      return;
    }
    if (s.kind === 'confirm') confirmAs = s.to;
    else if (s.kind === 'restored') console.log(`battuta: ${s.to} did not come up; back to ${s.from}${s.data ? ', with the data as it was before' : ''}.`);
  }
  let app: Awaited<ReturnType<typeof createApp>>;
  try {
    // «Reiniciar ahora» (Ajustes › Servidor) exits non-zero so the container's restart policy starts it again.
    // A stale lock of another machine: said loud, here and in Estado; it may still run there.
    const took = lock.tookFrom;
    if (took) console.error(t('cli.lockOtherHost', { host: took.host }));
    app = await createApp({ env, onShutdown: () => void stop(), onRestart: () => void stop(75), ...(took ? { lockTakenFrom: { host: took.host, at: Date.now() } } : {}) });
  } catch (e) {
    await lock.release();
    if ((e as NodeJS.ErrnoException).code === 'EADDRINUSE') {
      console.error(t('cli.portBusy', { port: listen.port, file: join(paths.battutaHome, 'settings.json') }));
      process.exit(1);
    }
    // The extension's and autostart's own refusals: one line, no trace.
    if (e instanceof Error && /^(extension|autostart):|^BATTUTA_OPENCODE_MAX_/.test(e.message)) { console.error(`battuta: ${e.message}`); process.exit(1); }
    throw e;
  }
  const releaseLock = lock.release;
  // The version this Battuta runs: old versions the helper removes are never one in use.
  const unmark = versionsDir && packaged?.version ? await markInUse(versionsDir, packaged.version).catch(() => null) : null;
  const release = async () => { await unmark?.().catch(() => {}); await releaseLock(); };
  if (app.port !== listen.port) await lock.setPort(app.port);
  if (versionsDir && confirmAs) {
    const to = confirmAs;
    // A confirmation that fails is tried again: unconfirmed, the next start would go back over this work.
    const confirm = (tries: number): void => {
      void confirmSwitch({ versionsDir, home: paths.battutaHome, to }).then((ok) => { if (ok) console.log(`battuta: version ${to} confirmed.`); }).catch((e: unknown) => {
        console.error(`battuta: confirming version ${to} failed: ${e instanceof Error ? e.message : String(e)}`);
        if (tries > 0) setTimeout(() => confirm(tries - 1), 5_000).unref();
      });
    };
    const t = setTimeout(() => confirm(3), CONFIRM_AFTER_MS);
    t.unref();
  }
  let stopping = false;
  async function stop(code = 0) {
    if (stopping) return;
    stopping = true;
    console.log(t('cli.stopping'));
    await closeThenRelease(() => app.close(), release);
    process.exit(code);
  }
  // Another process took the lock while this one was running (a pause, a sleeping computer, a network
  // volume): it stops before writing any more data. Not zero: a supervisor starts it again, and it will
  // wait for the lock's owner like any other start. This is not `stop`: no store is flushed.
  void lock.lost.then(async () => {
    stopping = true;
    console.error(t('cli.lockLost'));
    try { await app.closeLost(); } finally { process.exit(75); }
  });
  // SIGTERM (a deploy, the platform stopping the container): with BATTUTA_DRAIN_SECONDS, nothing new
  // starts and what is working gets that long to end before the orderly stop. A second
  // SIGTERM, SIGINT, `battuta stop` and «Reiniciar ya» stop at once, as before.
  let draining = false;
  async function drainThenStop() {
    if (stopping) return;
    const seconds = drainSeconds(env.BATTUTA_DRAIN_SECONDS);
    if (draining || !seconds) return stop();
    draining = true;
    console.log(t('cli.drainWaiting', { seconds }));
    const left = await app.drain(seconds * 1000);
    if (stopping) return;
    console.log(left.length ? t('cli.drainGaveUp') : t('cli.drainDone'));
    await stop();
  }
  process.on('SIGINT', () => void stop());
  process.on('SIGTERM', () => void drainThenStop());
  console.log(t('cli.started', { url: listen.publicOrigin ?? `http://127.0.0.1:${app.port}` }));
  // Opening the address by hand lands on «entra desde la terminal»: start opens it signed in.
  // The app has no terminal to type in: its icon opens it again.
  const isApp = !!(await readPackaged(CODE_ROOT));
  const hint = () => console.log(listen.publicOrigin ? t('cli.openHintServer', { cli: process.argv[1] ?? 'battuta' }) : t(isApp ? 'cli.openHintApp' : 'cli.openHint'));
  if (process.argv.includes('--background')) hint();
  else if (!(await openPage(app.port, token))) hint();
}

async function open(): Promise<void> {
  const r = await running(true);
  if (!r || !(await openPage(r.port, r.token))) {
    console.log(t('cli.notRunning'));
    process.exitCode = 1;
  }
}

async function stopRunning(): Promise<void> {
  const r = await running();
  if (!r) {
    console.log(t('cli.notRunning'));
    return;
  }
  const res = await masterPost(r.port, r.token, '/api/shutdown').catch(() => null);
  if (res?.status === 202) console.log(t('cli.stopping'));
  else {
    console.error(t('cli.stopFailed'));
    process.exitCode = 1;
  }
}

/** A new token, in the running Battuta or on disk; false when the running one would not take it. */
async function rotateSessions(): Promise<boolean> {
  const r = await running();
  if (!r) {
    await rotateToken(paths.battutaHome);
    return true;
  }
  return (await masterPost(r.port, r.token, '/api/rotate-token').catch(() => null))?.status === 204;
}

async function rotate(): Promise<void> {
  await ensureDir(paths.battutaHome);
  if (!(await rotateSessions()) || !(await ownByFolder(join(paths.battutaHome, 'token'), paths.battutaHome))) {
    console.error(t('cli.rotateFailed'));
    process.exitCode = 1;
    return;
  }
  console.log(t('cli.rotated'));
}

/**
 * `battuta set-password`: one password for this installation, no user name. On a terminal it asks
 * twice without echoing; with `--stdin` it reads the password whole. The hash goes in the server's
 * folder, 0600, and the page sessions open until now are closed: a new key.
 */
async function setPasswordCmd(): Promise<void> {
  await ensureDir(paths.battutaHome);
  const fromStdin = process.argv.includes('--stdin');
  if (!fromStdin && !process.stdin.isTTY) {
    console.error(t('cli.passwordNoTty'));
    process.exitCode = 1;
    return;
  }
  let password: string;
  try {
    if (fromStdin) password = await readSecret('', process.stdin, process.stdout);
    else {
      const first = await readSecret(t('cli.passwordPrompt'));
      const second = await readSecret(t('cli.passwordPromptAgain'));
      if (first !== second) {
        console.error(t('cli.passwordMismatch'));
        process.exitCode = 1;
        return;
      }
      password = first;
    }
  } catch {
    console.error(t('cli.passwordCancelled'));
    process.exitCode = 1;
    return;
  }
  const problem = passwordProblem(password);
  if (problem) {
    console.error(t(problem === 'short' ? 'cli.passwordShort' : 'cli.passwordLong', { min: PASSWORD_MIN, max: PASSWORD_MAX }));
    process.exitCode = 1;
    return;
  }
  await writePassword(paths.battutaHome, password);
  if (!(await ownByFolder(join(paths.battutaHome, PASSWORD_FILE), paths.battutaHome))) {
    console.error(t('cli.passwordOwner'));
    process.exitCode = 1;
    return;
  }
  let rotated = false;
  try { rotated = await rotateSessions(); } catch { /* the password is set; the sessions stay */ }
  if (rotated) await ownByFolder(join(paths.battutaHome, 'token'), paths.battutaHome);
  console.log(t(rotated ? 'cli.passwordSet' : 'cli.passwordSetNoRotate'));
}

async function doctor(): Promise<void> {
  // In a container the platform starts Battuta: starting with the session does not apply there.
  const autostart = env.BATTUTA_CONTAINER === '1' ? null
    : await currentPlan(env, fileURLToPath(new URL('./main.ts', import.meta.url)), env.BATTUTA_HOME ? paths.battutaHome : undefined, await appRun(env, CODE_ROOT))
      // Estado's line, not a refusal: the app off its place is simply not starting with the session.
      .then(autostartInstalled, (e: unknown) => { if (e instanceof Error && /^autostart: (move-app|open-from-icon)$/.test(e.message)) return false; throw e; });
  const vcsOn = resolveModules(settings.modules ?? defaultChoice()).has('vcs');
  const { lines, ok } = doctorReport(await runChecks(env), autostart, t, await sessionsDamage(paths.battutaHome), await unreadableReport(paths.battutaHome), undefined, { vcsOn });
  for (const l of lines) console.log(l);
  console.log(ok ? t('cli.doctorOk') : t('cli.doctorProblems'));
  if (!ok) process.exitCode = 1;
}

/** `battuta autostart print | install | remove` (spec 6): prepared by Battuta, run by the user. */
async function autostart(): Promise<void> {
  // Asked for help: the usage, and a clean exit (before anything is worked out).
  if (HELP.has(process.argv[3] ?? '')) { console.log(t('cli.usage')); return; }
  const plan = await currentPlan(env, fileURLToPath(new URL('./main.ts', import.meta.url)), env.BATTUTA_HOME ? paths.battutaHome : undefined, await appRun(env, CODE_ROOT));
  const what = process.argv[3] ?? 'print';
  const line = (c: string[]) => c.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)).join(' ');
  if (what === 'print') {
    console.log(plan.file ? t('cli.autostartFile', { file: plan.file }) : t('cli.autostartWindows'));
    console.log(`\n${plan.content}`);
    console.log(t('cli.autostartInstall'));
    for (const c of plan.install) console.log(`  ${line(c)}`);
    console.log(t('cli.autostartRemove'));
    return;
  }
  if (what === 'install') { await installAutostart(plan); console.log(t('cli.autostartInstalled')); return; }
  if (what === 'remove') { await removeAutostart(plan); console.log(t('cli.autostartRemoved')); return; }
  console.log(t('cli.usage'));
  process.exitCode = 2;
}

/** What asks for the usage: printed with exit 0, never taken for an unknown command. */
const HELP = new Set(['--help', '-h', 'help']);

/** BATTUTA_DRAIN_SECONDS: whole seconds, at most a day; 0 (the default) stops at once as before. */
function drainSeconds(v: string | undefined): number {
  const n = Number(v ?? 0);
  return Number.isInteger(n) && n > 0 ? Math.min(n, 24 * 3600) : 0;
}

const flag = (name: string): string | undefined => {
  const i = process.argv.indexOf(name);
  return i > 0 ? process.argv[i + 1] : undefined;
};

/**
 * `battuta wait-free [--timeout 2h] [--quiet-for 30s] [--hold 20m]`: waits until the
 * running Battuta is free (the rule of «Reiniciar ahora»), saying what it waits for. With --hold,
 * nothing new starts there for that long once free, so a deploy right after cuts nothing. Exit 0
 * when free; 124 when the time runs out; 1 if Battuta is not running or stops answering.
 * `battuta wait-free --release` ends a hold (a deploy that failed).
 */
async function waitFreeCmd(): Promise<void> {
  const r = await running();
  if (!r) { console.log(t('cli.notRunning')); process.exitCode = 1; return; }
  if (process.argv.includes('--release')) {
    const res = await masterPost(r.port, r.token, '/api/server/hold', { seconds: 0 }).catch(() => null);
    if (res?.status === 200) console.log(t('cli.waitFreeReleased'));
    else { console.error(t('cli.waitFreeGone')); process.exitCode = 1; }
    return;
  }
  const timeoutMs = parseDuration(flag('--timeout') ?? '2h');
  const quietMs = parseDuration(flag('--quiet-for') ?? '30s');
  const holdMs = parseDuration(flag('--hold') ?? '0');
  if (timeoutMs === null || quietMs === null || holdMs === null || holdMs > 24 * 3_600_000) {
    console.log(t('cli.waitFreeUsage'));
    process.exitCode = 2;
    return;
  }
  let heldUntil: number | null = null;
  const result = await waitFree({
    look: async () => {
      const res = await masterGet<{ waitingFor: SelfUpdateWait[] }>(r.port, r.token, '/api/server/work').catch(() => null);
      return res?.status === 200 && res.body ? res.body.waitingFor : null;
    },
    hold: async (ms) => {
      const res = await masterPost<{ waitingFor?: SelfUpdateWait[]; heldUntil?: number | null }>(r.port, r.token, '/api/server/hold', { seconds: Math.ceil(ms / 1000) }).catch(() => null);
      if (!res || (res.status !== 200 && res.status !== 409)) return null;
      if (res.status === 200) heldUntil = res.body?.heldUntil ?? null;
      return { ok: res.status === 200 && heldUntil !== null, waitingFor: res.body?.waitingFor ?? [] };
    },
    say: (list) => {
      if (!list.length) return;
      console.log(t('cli.waitFreeWaiting'));
      for (const line of describeWork(t, list)) console.log(`  ${line}`);
    },
    now: Date.now,
    sleep: (ms) => new Promise((res) => setTimeout(res, ms)),
  }, { timeoutMs, quietMs, holdMs, pollMs: 2000 });
  const minutes = (ms: number) => Math.round((ms / 60_000) * 10) / 10;
  if (result === 'free') {
    console.log(holdMs ? t('cli.waitFreeHeld', { minutes: minutes(holdMs) }) : t('cli.waitFreeFree'));
    // For scripts, which may not get the exit code back (a remote shell): one fixed line, last.
    console.log(holdMs && heldUntil !== null ? `${HELD_SENTINEL} ${new Date(heldUntil).toISOString()}` : FREE_SENTINEL);
  }
  else if (result === 'timeout') { console.error(t('cli.waitFreeTimeout', { minutes: minutes(timeoutMs) })); process.exitCode = 124; }
  else { console.error(t('cli.waitFreeGone')); process.exitCode = 1; }
}

/**
 * `battuta page-refresh <panel>`: a page of this person's, by its title, file or id, brought up to
 * date by the running Battuta, every source asked now. Exit 0 when it read everything; 1 when it
 * could not (a source failed, no page or several pages by that name, Battuta not running); 2 without
 * a name. A routine runs the same command inside Battuta, with no terminal.
 */
async function pageRefreshCmd(): Promise<void> {
  const q = process.argv.slice(3).join(' ').trim();
  if (!q) { console.log(t('cli.pageRefresh.usage')); process.exitCode = 2; return; }
  const r = await running();
  if (!r) { console.log(t('cli.notRunning')); process.exitCode = 1; return; }
  const res = await masterPost<{ ok: boolean; text: string }>(r.port, r.token, '/api/pages/refresh-named', { q }).catch(() => null);
  if (res?.status !== 200 || !res.body) { console.error(t('cli.waitFreeGone')); process.exitCode = 1; return; }
  (res.body.ok ? console.log : console.error)(res.body.text);
  if (!res.body.ok) process.exitCode = 1;
}

const commands: Record<string, () => Promise<void>> = { start, open, stop: stopRunning, 'wait-free': waitFreeCmd, 'page-refresh': pageRefreshCmd, doctor, 'rotate-token': rotate, 'set-password': setPasswordCmd, autostart };
const cmd = commands[process.argv[2] ?? 'start'];
if (HELP.has(process.argv[2] ?? '')) {
  // Help asked for is no mistake: the usage, and exit 0. A command that does not exist stays 2.
  console.log(t('cli.usage'));
} else if (!cmd) {
  console.log(t('cli.usage'));
  process.exitCode = 2;
} else {
  try {
    await cmd();
  } catch (e) {
    const m = e instanceof Error ? e.message : String(e);
    // The app run from the disk image or a temporary copy: what to do, in the person's language.
    if (m === 'autostart: move-app') { console.error(t('cli.autostartMoveApp')); process.exit(1); }
    if (m === 'autostart: open-from-icon') { console.error(t('cli.autostartOpenFromIcon')); process.exit(1); }
    if (/^(extension|autostart):/.test(m)) { console.error(`battuta: ${m}`); process.exit(1); }
    throw e;
  }
}
