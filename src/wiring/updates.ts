import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import pkg from '../../package.json' with { type: 'json' };
import { createStaticReader } from '../system/static.ts';
import { readJson, writeJsonAtomic } from '../system/store.ts';
import { writeSettings } from '../core/settings-file.ts';
import { isSupervised, launchdTakeover, readLaunchdJob, LABEL as AUTOSTART_LABEL } from '../system/autostart.ts';
import { isTrialSummary } from '../shared/automation-place.ts';
import { SelfUpdate } from '../core/self-update.ts';
import { ReleaseCheck } from '../core/release-check.ts';
import { lookLatest } from '../system/releases.ts';
import { readFailed, readDamaged, addDamaged, clearDamaged, verifyInstalled, samePlace, installVersion, type InstalledCheck } from '../system/release-install.ts';
import { backupDirOf, launchSwitchHelper, readReleaseResult, writeReleaseResult, versionsBusy } from '../system/release-switch.ts';
import { ReleaseUpdate } from '../core/release-update.ts';
import { RELEASE_KEYS } from '../system/release-keys.ts';
import { releaseRoutes } from '../server/routes/release.ts';
import { readBuildStamp } from '../system/build-stamp.ts';
import { gitBinary } from '../system/git-bin.ts';
import { appRun, versionsDirOf } from '../system/packaged.ts';
import { defaultCommands, inspect as inspectCheckout, headOf, switchToMain as switchCheckoutToMain, parkHead, unparkRef, fastForward, resetTo, runCommand, launchHelper, readResult, writeResult, savedBase, type HelperPlan, type StepResult } from '../system/self-update.ts';
import type { SelfUpdateWait, ReleaseView } from '../shared/api.ts';
import type { EventHub } from '../server/events.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Routines } from '../core/routines.ts';
import type { RestartPrep } from '../core/restart-prep.ts';
import type { Settings } from '../core/prefs.ts';
import type { AppOptions } from '../wiring.ts';
import type { Boot } from './boot.ts';
import type { Door } from './door.ts';

export type UpdatesDeps = Pick<Boot, 'env' | 'selfRoot' | 'selfStart' | 'packaged' | 'install' | 'basePaths' | 'extension' | 'paths' | 'serverHome'> & {
  opts: AppOptions;
  /** The folder of the page this server hands out. */
  webRoot: string;
  settings: Settings;
  settingsFile: string;
  hub: EventHub;
  listen: Door['listen'];
  sessions: SessionManager;
  routines: Routines;
  restartPrep: RestartPrep;
  /** A timer of a later phase, cleared with the others. */
  addTimer: (...more: ReturnType<typeof setTimeout>[]) => void;
};

/**
 * Updates (spec 3): the page this server hands out, «Actualizar» on a checkout with git, and the
 * published versions the app and a container look for, with what a restart would cut.
 */
export async function createUpdates(d: UpdatesDeps) {
  const { env, selfRoot, selfStart, packaged, install, basePaths, extension, paths, serverHome } = d;
  const { opts, webRoot, settings, settingsFile, hub, listen, sessions, routines, restartPrep, addTimer } = d;
  // The page this server hands out: read at start, and again when «Actualizar» rebuilds it.
  const assets = createStaticReader(webRoot);
  const fingerprint = async () => {
    const [js, css] = await Promise.all([assets('app.js'), assets('app.css')]);
    return js ? createHash('sha256').update(js.body).update(css?.body ?? '').digest('hex').slice(0, 16) : null;
  };
  let pageBuild = await fingerprint();

  // What a restart would cut (also «Reiniciar ahora» on a server): sessions working or
  // waiting for the user, with background or scheduled tasks (they die with the process), and
  // routine runs. A dormant session has no process, so nothing of it is cut.
  const whatWorks = (): SelfUpdateWait[] => {
    const out: SelfUpdateWait[] = [];
    for (const s of sessions.list()) {
      if (isTrialSummary(s)) continue;
      if (s.status !== 'open' || s.state === 'dormant' || s.state === 'closed' || s.state === 'orphan') continue;
      if (s.asks.length || s.state === 'requires_action') out.push({ kind: 'asking', id: s.id, name: s.name, n: Math.max(1, s.asks.length) });
      // A message just written still reads idle until the process says the turn started.
      else if (s.state === 'starting' || s.state === 'running' || sessions.turnPending(s.id)) out.push({ kind: 'working', id: s.id, name: s.name, n: 1 });
      if (s.tasks.length) out.push({ kind: 'tasks', id: s.id, name: s.name, n: s.tasks.length });
      if (s.crons.length) out.push({ kind: 'crons', id: s.id, name: s.name, n: s.crons.length });
    }
    for (const r of routines.view().routines) {
      const n = r.runs.filter((x) => x.status === 'running').length;
      if (n) out.push({ kind: 'routine', id: r.id, name: r.name, n });
    }
    return out;
  };

  // Actualizar Battuta desde Battuta, on `selfRoot` (above).
  const main = fileURLToPath(new URL('../main.ts', import.meta.url));
  const commands = { ...(await defaultCommands(selfRoot, main)), ...opts.selfUpdate?.commands };
  const supervised = await isSupervised(env);
  // Started by hand while its launchd job is installed: the restart goes back to the job (autostart.ts).
  // Read at each restart: the job may have been installed or removed since this one started.
  const backToJob = async () => {
    const job = process.platform === 'darwin' ? await readLaunchdJob(basePaths.userHome) : null;
    const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
    const t = launchdTakeover({ platform: process.platform, supervised, job, main, battutaHome: serverHome, defaultHome: join(basePaths.userHome, '.battuta'), env, uid });
    return t ? { launchctl: t.launchctl, launchdTarget: t.launchdTarget, ...(t.log ? { log: t.log } : {}) } : {};
  };
  /** Starts the helper and stops this process: a supervisor starts it again on a non-zero exit; otherwise the helper does. */
  const handOverTo = async (plan: HelperPlan): Promise<StepResult> => {
    const r = await (opts.selfUpdate?.handOver ?? launchHelper)(plan);
    if (!r.ok) return { ok: false, detail: 'detail' in r ? r.detail : '' };
    setTimeout(() => (supervised ? (opts.onRestart ?? opts.onShutdown) : opts.onShutdown)?.(), 300);
    return { ok: true, detail: '' };
  };
  const selfUpdate = new SelfUpdate({
    // In a container a deploy updates it; the app updates by installing the new version.
    enabled: install === 'source',
    inspect: (fetch) => inspectCheckout(selfRoot, fetch, selfStart ?? undefined),
    fastForward: (sha) => fastForward(selfRoot, sha),
    head: () => headOf(selfRoot),
    switchToMain: (main) => switchCheckoutToMain(selfRoot, main),
    park: (base) => parkHead(selfRoot, base), savedBase: (from, ref) => savedBase(selfRoot, from, ref),
    unpark: (ref, sha) => unparkRef(selfRoot, ref, sha),
    resetTo: (sha) => resetTo(selfRoot, sha),
    install: () => runCommand(selfRoot, commands.install),
    build: () => runCommand(selfRoot, commands.build),
    handOver: async (p) => handOverTo({
      checkout: selfRoot, git: await gitBinary(), home: serverHome, from: p.from, to: p.to, oldPid: process.pid, supervised, local: p.local,
      start: commands.start, install: p.install ? commands.install : null, build: p.build ? commands.build : null,
      // Under launchd the new process writes to the job's log; started by the helper, to its own.
      log: supervised ? (process.platform === 'darwin' ? join(serverHome, 'autostart.log') : null) : join(serverHome, 'update-start.log'),
      answerMs: 60_000, stableMs: 3_000, supervisorMs: 20_000, ...(await backToJob()),
    }),
    // «Reiniciar Battuta»: under launchd or systemd, exit 75 and the supervisor starts it
    // again; otherwise the helper starts it once this process is gone (no rollback: nothing applied).
    relaunch: async () => {
      if (supervised) { setTimeout(() => (opts.onRestart ?? opts.onShutdown)?.(), 300); return { ok: true, detail: '' }; }
      const head = (await headOf(selfRoot)) ?? '';
      return handOverTo({
        checkout: selfRoot, git: await gitBinary(), home: serverHome, from: head, to: head, oldPid: process.pid, supervised, local: false, restartOnly: true,
        start: commands.start, install: null, build: null, log: join(serverHome, 'update-start.log'),
        answerMs: 60_000, stableMs: 3_000, supervisorMs: 20_000, ...(await backToJob()),
      });
    },
    readResult: () => readResult(serverHome),
    writeResult: (r) => writeResult(serverHome, r),
    pageCommit: async () => { const s = await readBuildStamp(join(selfRoot, 'web', 'dist')); return s && !s.dirty ? s.commit : null; },
    pageBuilt: async () => { pageBuild = await fingerprint(); hub.publish('page', { page: pageBuild }); },
    waitingFor: whatWorks,
    logFile: join(serverHome, 'update.log'),
    publish: (v) => {
      hub.publish('self-update', v);
      // A prepared restart ran this update and it went back (it failed, or waits again): not restarting.
      const prep = restartPrep.view();
      if (prep.kind === 'update' && prep.phase === 'restarting' && (v.phase === 'idle' || v.phase === 'waiting')) void restartPrep.failed();
    },
    ...(opts.selfUpdate?.pollMs ? { pollMs: opts.selfUpdate.pollMs } : {}),
  });
  await selfUpdate.refreshLast();
  // Published versions: the app and a container look for a newer one, about once an hour;
  // a checkout with git follows main (above). The address and the keys are the code's own.
  const releaseRunning = packaged?.version ?? pkg.version;
  const releasePlatform = packaged?.platform ?? process.platform;
  const releaseArch = packaged?.arch ?? process.arch;
  // The person's versions folder, for the app: the versions that failed here, and the one that runs.
  const versionsDir = install === 'app' ? versionsDirOf(basePaths.userHome) : null;
  let publishRelease = (): void => {};
  // The version this person hid from Te toca: their data, read once, kept in memory.
  const releaseSeenFile = join(paths.battutaHome, 'release-seen.json');
  let releaseDismissed = (await readJson(releaseSeenFile, z.object({ dismissed: z.string().nullable() }), () => ({ dismissed: null }))).dismissed;
  const releaseView = (): ReleaseView => ({ ...releaseCheck.view(), ...(releaseUpdate.view().enabled ? { update: releaseUpdate.view() } : {}), dismissed: releaseDismissed });
  const releaseCheck = new ReleaseCheck({
    mode: install === 'app' ? 'app' : install === 'container' ? 'container' : null,
    // Without trusted keys (a build before they exist) nothing could verify: it never looks, and
    // Ajustes says how to update instead. A look passed in by the tests counts as signed.
    signed: opts.release?.signed ?? (RELEASE_KEYS.length > 0 || !!opts.release?.look),
    envOff: env.BATTUTA_UPDATE_CHECK === '0',
    settingOn: () => settings.updateCheck !== false,
    // A machine-wide switch: only the app on a computer of one person, never a shared server.
    canSwitch: !listen.publicOrigin && !extension && !opts.tenancy,
    running: releaseRunning,
    platform: releasePlatform,
    arch: releaseArch,
    ...(versionsDir ? { failed: () => readFailed(versionsDir) } : {}),
    look: opts.release?.look ?? ((signal) => lookLatest({ fetch: (u, i) => fetch(u, i), keys: RELEASE_KEYS, running: releaseRunning, signal })),
    publish: () => publishRelease(),
  });
  // «Actualizar» in the app of one person: take the version found, wait until Battuta is free,
  // hand over to the helper, which switches and goes back by itself if the new one does not confirm.
  const releaseUpdate = new ReleaseUpdate({
    enabled: install === 'app' && !!versionsDir && !listen.publicOrigin && !extension && !opts.tenancy,
    running: releaseRunning,
    raw: (v) => releaseCheck.rawFor(v),
    install: opts.release?.install ?? ((bytes, sig) => installVersion({
      versionsDir: versionsDir!, manifestBytes: bytes, sigBytes: sig, keys: RELEASE_KEYS, fetch: (u, i) => fetch(u, i), platform: releasePlatform, arch: releaseArch, runningRoot: selfRoot,
    })),
    waitingFor: whatWorks,
    handOver: opts.release?.handOver ?? (async ({ from, to }) => {
      const app = await appRun(env, selfRoot);
      if (!app?.entry) return { ok: false, detail: 'no-app-entry' };
      if (await versionsBusy(versionsDir!)) return { ok: false, detail: 'busy' };
      const uid = typeof process.getuid === 'function' ? process.getuid() : 0;
      const r = await (opts.release?.launchHelper ?? launchSwitchHelper)({
        mode: 'switch', checkout: versionsDir!, git: null, home: serverHome, from, to, oldPid: process.pid, supervised, local: false,
        start: [app.entry, 'start', '--background'], install: null, build: null,
        // Under launchd the new process writes to the job's log; started by the helper, to its own.
        log: supervised ? (process.platform === 'darwin' ? join(serverHome, 'autostart.log') : null) : join(serverHome, 'update-start.log'),
        answerMs: 60_000, stableMs: 3_000, supervisorMs: 20_000, confirmMs: 45_000,
        versionsDir: versionsDir!, backup: backupDirOf(serverHome, from, to),
        launchctl: supervised && process.platform === 'darwin' ? '/bin/launchctl' : null,
        launchdTarget: supervised && process.platform === 'darwin' ? `gui/${uid}/${AUTOSTART_LABEL}` : null,
      });
      if (!r.ok) return { ok: false, detail: r.detail };
      // Exit 0, never 75: launchd (SuccessfulExit=false) must not start anything while the helper
      // copies the data; the helper starts the new version (kickstart, or the app's entry).
      setTimeout(() => opts.onShutdown?.(), 300);
      return { ok: true, detail: '' };
    }),
    readResult: () => readReleaseResult(serverHome),
    writeResult: (r) => writeReleaseResult(serverHome, r),
    publish: (v) => {
      publishRelease();
      // A prepared restart ran this switch and it did not go (the helper could not start): not restarting.
      const prep = restartPrep.view();
      if (prep.kind === 'update' && prep.phase === 'restarting' && v.enabled && (v.phase === 'idle' || v.phase === 'waiting')) void restartPrep.failed();
    },
  });
  publishRelease = () => hub.publish('release', releaseView());
  releaseCheck.start();
  if (releaseUpdate.view().enabled) {
    // What the helper or the version that went back wrote, for the first two minutes after a start.
    void releaseUpdate.refreshLast();
    const started = Date.now();
    const look = setInterval(() => { if (Date.now() - started > 120_000) clearInterval(look); void releaseUpdate.refreshLast(); }, 3_000);
    addTimer(look);
  }
  // A downloaded version that runs (versions/<x.y.z>/app) is checked again in the background, a while
  // after the start (it reads every file: some seconds), and once more a minute later before anything
  // is said: a disk that could not be read is no answer. Changed since it was taken: Ajustes says so
  // until the next install (kept in versions/damaged); it keeps running, since an older copy could
  // meet data it already wrote. It is run by the code it checks: it finds accidents, not an attacker
  // with this account (spec 3).
  const runsDownloaded = !!versionsDir && samePlace(selfRoot, join(versionsDir, releaseRunning, 'app'));
  if (runsDownloaded) {
    void readDamaged(versionsDir!).then((d) => { if (d.includes(releaseRunning)) releaseCheck.setDamaged(releaseRunning); }).catch(() => {});
  }
  if (runsDownloaded && (opts.release?.verifyRunning || RELEASE_KEYS.length > 0)) {
    const verify = opts.release?.verifyRunning ?? (() => verifyInstalled(versionsDir!, releaseRunning, RELEASE_KEYS, { platform: releasePlatform, arch: releaseArch }));
    const after = opts.release?.verifyAfterMs ?? 3 * 60_000;
    const changed = (r: InstalledCheck) => !r.ok && r.reason !== 'error';
    // Whole again (installed anew by hand, a check that read wrong before): the notice goes.
    const whole = async () => { await clearDamaged(versionsDir!, releaseRunning).catch(() => {}); if (releaseCheck.view().damaged) releaseCheck.setDamaged(null); };
    const later = setTimeout(() => {
      void verify().then(async (r) => {
        if (r.ok) return whole();
        if (!changed(r) || releaseCheck.stopped) return;
        const again = setTimeout(() => {
          void verify().then(async (r2) => {
            if (releaseCheck.stopped) return;
            if (r2.ok) return whole();
            if (!changed(r2)) return;
            await addDamaged(versionsDir!, releaseRunning).catch(() => {});
            releaseCheck.setDamaged(releaseRunning);
          }).catch(() => {});
        }, Math.min(after, 60_000));
        addTimer(again);
      }).catch(() => {});
    }, after);
    addTimer(later);
  }
  if (install === 'source') {
    // A look at the origin a while after starting, then every hour; and, for the first two minutes,
    // what the helper writes once the new version answers.
    const started = Date.now();
    const look = setInterval(() => { if (Date.now() - started > 120_000) clearInterval(look); void selfUpdate.refreshLast(); }, 3_000);
    addTimer(look, setTimeout(() => void selfUpdate.check(true), 120_000), setInterval(() => void selfUpdate.check(true), 60 * 60_000));
  }
  /** Ajustes' published versions: the switch, «Actualizar» and the version hidden from Te toca. */
  const routes = (administers: () => Promise<boolean>) => releaseRoutes(releaseCheck, { administers, setOn: async (on) => { settings.updateCheck = on; await writeSettings(settingsFile, settings); }, update: releaseUpdate, view: releaseView, closing: () => restartPrep.view().kind === 'close',
    dismiss: async (version) => { await writeJsonAtomic(releaseSeenFile, { dismissed: version }); releaseDismissed = version; publishRelease(); } });
  return {
    assets,
    /** The page's build of now: «Actualizar» rebuilds it. */
    pageBuild: () => pageBuild,
    whatWorks,
    selfUpdate,
    releaseCheck,
    releaseUpdate,
    releaseRoutes: routes,
  };
}
