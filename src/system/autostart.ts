import { posix, win32, dirname, isAbsolute, delimiter } from 'node:path';
import { mkdir, writeFile, rm, stat, readFile } from 'node:fs/promises';
import { execFile, spawn } from 'node:child_process';
import { userInfo, homedir } from 'node:os';
import { which } from './exec.ts';
import type { AppRun } from './packaged.ts';
import { withoutSecrets } from './exec.ts';

/**
 * Starting Battuta with the session (spec 6: local routines only run while Battuta runs). Prepared,
 * never installed by Battuta itself: `battuta autostart print` shows the file and the commands, and
 * the user runs `install` or `remove`. The file carries no secret: only the program, PATH (so the
 * `claude` command is found) and BATTUTA_HOME when it is not the default.
 */
export interface AutostartPlan {
  platform: 'darwin' | 'linux' | 'win32';
  /** The file written: the launchd job, the systemd unit or the launcher the Windows task runs. */
  file: string | null;
  content: string;
  install: string[][];
  remove: string[][];
  /**
   * launchd: how `install` replaces a job that may be running this very Battuta (and be run from
   * its terminal): unload, wait until launchd lets the job go, load the new file. Run in a process
   * of its own (runApart), so Battuta stopping, and its terminal with it, does not cut it half way.
   */
  replace?: string[];
}

/**
 * Unloads the job ($1), waits until launchd no longer has it (loading it before fails with «Input/
 * output error», and the job stays unloaded) and loads the file ($3) in the domain ($2), with
 * `launchctl` ($4).
 */
const LAUNCHD_REPLACE = [
  't=$1 d=$2 f=$3 l=$4',
  '"$l" bootout "$t" 2>/dev/null',
  'i=0',
  'while "$l" print "$t" >/dev/null 2>&1; do i=$((i+1)); [ "$i" -gt 60 ] && break; sleep 1; done',
  'exec "$l" bootstrap "$d" "$f"',
].join('\n');

export const LABEL = 'dev.battuta';

const xml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
/** systemd: arguments quoted, with \, " and the specifier % escaped. */
const sd = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;
const sdEnv = (k: string, v: string) => `"${k}=${v.replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/%/g, '%%')}"`;

export function autostartPlan(o: { platform: NodeJS.Platform; home: string; /** What runs Battuta: node and main.ts, or the app's entry. */ command?: string[]; node?: string; main?: string; path: string; battutaHome?: string; extension?: string; apps?: string; uid?: number }): AutostartPlan {
  // The paths of the system the plan is for, whatever system prints it.
  const join = o.platform === 'win32' ? win32.join : posix.join;
  const args = [...(o.command ?? [o.node ?? 'node', o.main ?? 'main.ts']), 'start', '--background'];
  const env: [string, string][] = [['PATH', o.path], ...(o.battutaHome ? [['BATTUTA_HOME', o.battutaHome] as [string, string]] : []), ...(o.extension ? [['BATTUTA_EXTENSION', o.extension] as [string, string]] : []), ...(o.apps ? [['BATTUTA_APP_PATHS', o.apps] as [string, string]] : [])];
  if (o.platform === 'darwin') {
    const file = join(o.home, 'Library', 'LaunchAgents', `${LABEL}.plist`);
    const log = join(o.battutaHome ?? join(o.home, '.battuta'), 'autostart.log');
    const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>${LABEL}</string>
  <key>ProgramArguments</key>
  <array>
${args.map((a) => `    <string>${xml(a)}</string>`).join('\n')}
  </array>
  <key>EnvironmentVariables</key>
  <dict>
${env.map(([k, v]) => `    <key>${k}</key><string>${xml(v)}</string>`).join('\n')}
  </dict>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><dict><key>SuccessfulExit</key><false/></dict>
  <key>AbandonProcessGroup</key><true/>
  <key>StandardOutPath</key><string>${xml(log)}</string>
  <key>StandardErrorPath</key><string>${xml(log)}</string>
</dict>
</plist>
`;
    const domain = `gui/${o.uid ?? 501}`;
    const target = `${domain}/${LABEL}`;
    return {
      platform: 'darwin', file, content, install: [['launchctl', 'bootstrap', domain, file]], remove: [['launchctl', 'bootout', target]],
      replace: ['/bin/sh', '-c', LAUNCHD_REPLACE, 'sh', target, domain, file, 'launchctl'],
    };
  }
  if (o.platform === 'win32') {
    // The task runs a small launcher in Battuta's folder, which sets PATH and BATTUTA_HOME like the
    // other systems. `set "K=V"` keeps spaces and symbols literal; % is doubled.
    const home = o.battutaHome ?? join(o.home, '.battuta');
    const file = join(home, 'autostart.cmd');
    const cmdSafe = (v: string) => v.replace(/%/g, '%%').replace(/"/g, '');
    const content = ['@echo off', ...env.map(([k, v]) => `set "${k}=${cmdSafe(v)}"`), args.map((a) => `"${cmdSafe(a)}"`).join(' '), ''].join('\r\n');
    return {
      platform: 'win32', file, content,
      // The task's command line: the launcher in quotes (a space in the path). A Windows path holds no
      // `"`, and this one ends in `autostart.cmd`, never in a backslash that would escape the quote.
      install: [['schtasks', '/Create', '/TN', 'Battuta', '/SC', 'ONLOGON', '/RL', 'LIMITED', '/F', '/TR', `"${file}"`]],
      remove: [['schtasks', '/Delete', '/TN', 'Battuta', '/F']],
    };
  }
  const file = join(o.home, '.config', 'systemd', 'user', 'battuta.service');
  const content = `[Unit]
Description=Battuta

[Service]
ExecStart=${args.map(sd).join(' ')}
${env.map(([k, v]) => `Environment=${sdEnv(k, v)}`).join('\n')}
Restart=on-failure

[Install]
WantedBy=default.target
`;
  return { platform: 'linux', file, content, install: [['systemctl', '--user', 'daemon-reload'], ['systemctl', '--user', 'enable', '--now', 'battuta.service']], remove: [['systemctl', '--user', 'disable', '--now', 'battuta.service']] };
}

/**
 * What Estado types in its terminal for «Instalar»: `battuta autostart install` with this
 * node and this Battuta, so it works without `battuta` on PATH. The user still presses Enter.
 */
export function installCommand(o: { platform: NodeJS.Platform; command?: string[]; node?: string; main?: string }): string {
  const cmd = o.command ?? [o.node ?? 'node', o.main ?? 'main.ts'];
  if (o.platform === 'win32') return `& ${cmd.map(ps).join(' ')} autostart install`;
  return `${cmd.map(sh).join(' ')} autostart install`;
}

/** A POSIX shell word: as it is when it is plain, else in single quotes. */
const sh = (s: string) => (/^[A-Za-z0-9_\/.:@%+=,-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
/** A PowerShell literal: single quotes, where only a quote (also the typographic ones) is doubled; `$` stays as it is. */
const ps = (s: string) => `'${s.replace(/['‘’‚‛]/g, '$&$&')}'`;
/** Line breaks and other control characters: no quoting makes them safe to paste in a terminal. */
const CONTROL = /[\u0000-\u001f\u007f-\u009f\u2028\u2029]/;

/**
 * What the sign-in page shows on this machine: `open --print` with this node and this
 * Battuta by absolute path, so it works from any folder without `npm` or `node` on PATH; with the
 * data folder in front when it is not the default one, or `open` would not find this Battuta.
 * Null when a path has a control character (or, outside Windows, a backslash): it is not escaped,
 * it is not shown.
 */
export function openCommand(o: { platform: NodeJS.Platform; /** node and main.ts, or the app's entry. */ command: string[]; battutaHome?: string }): { text: string; windows: boolean } | null {
  const parts = [...o.command, o.battutaHome ?? ''];
  if (parts.some((s) => CONTROL.test(s))) return null;
  if (o.platform === 'win32') {
    const home = o.battutaHome ? `$env:BATTUTA_HOME=${ps(o.battutaHome)}; ` : '';
    return { text: `${home}& ${o.command.map(ps).join(' ')} open --print`, windows: true };
  }
  // fish reads `\'` and `\\` as escapes even inside single quotes: a backslash, like a control
  // character, is not escaped but left out (not on Windows, where it is the path separator).
  if (parts.some((s) => s.includes('\\'))) return null;
  const home = o.battutaHome ? `BATTUTA_HOME=${sh(o.battutaHome)} ` : '';
  return { text: `${home}${o.command.map(sh).join(' ')} open --print`, windows: false };
}

/**
 * The plan for this computer. A checkout: `node` is the one on PATH (a stable link survives
 * upgrades), else this one. The app: its own stable entry, never the node on PATH nor the
 * code of one version; refused (`autostart: move-app`) while it runs from the disk image or a
 * temporary copy, which would be gone at the next start.
 */
export async function currentPlan(env: Record<string, string | undefined>, main: string, battutaHome?: string, app?: AppRun | null): Promise<AutostartPlan> {
  // Without its scripts there is no stable entry to point at (BATTUTA_APP unset): open it from its icon.
  if (app && (app.place === 'unknown' || !app.entry)) throw new Error('autostart: open-from-icon');
  if (app && app.place !== 'ok') throw new Error('autostart: move-app');
  const sep = process.platform === 'win32' ? ';' : ':';
  const path = [...new Set((env.PATH ?? '').split(sep).filter(Boolean))].join(sep);
  const command = app?.entry ? [app.entry] : [(await which('node', env)) ?? process.execPath, main];
  // An extension must survive the restart: launchd, systemd and the Windows task start the app
  // without a shell, so a relative path would fall back to the
  // single user, the one thing the contract forbids.
  const extension = env.BATTUTA_EXTENSION;
  if (extension && !isAbsolute(extension)) throw new Error(`autostart: BATTUTA_EXTENSION must be an absolute path, not ${extension}`);
  // The apps too: a relative folder would name another one, or none, after the restart.
  const apps = env.BATTUTA_APP_PATHS?.trim();
  const relative = apps?.split(delimiter).map((x) => x.trim()).find((x) => x && !isAbsolute(x));
  if (relative) throw new Error(`autostart: BATTUTA_APP_PATHS must name absolute folders, not ${relative}`);
  return autostartPlan({ platform: process.platform, home: homedir(), command, path, battutaHome, ...(extension ? { extension } : {}), ...(apps ? { apps } : {}), uid: process.platform === 'win32' ? undefined : userInfo().uid });
}

const runCmd = (cmd: string[]) => new Promise<void>((resolve, reject) => {
  execFile(cmd[0]!, cmd.slice(1), { windowsHide: true, timeout: 30_000, env: withoutSecrets() }, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve()));
});

/** Whether the start-with-the-session file is in place (Estado says so). */
export async function autostartInstalled(p: AutostartPlan): Promise<boolean> {
  if (!p.file) return false;
  try { await stat(p.file); return true; } catch { return false; }
}

/**
 * Runs a command in a session of its own and waits for it: if this process is stopped meanwhile
 * (a terminal of the Battuta the command restarts), the command goes on.
 */
export const runApart = (cmd: string[]) => new Promise<void>((resolve, reject) => {
  const child = spawn(cmd[0]!, cmd.slice(1), { detached: true, stdio: ['ignore', 'ignore', 'pipe'], windowsHide: true, env: withoutSecrets() });
  let stderr = '';
  child.stderr!.on('data', (d: Buffer) => { stderr += String(d); });
  child.on('error', reject);
  child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error(stderr.trim() || `${cmd[0]} exited with ${code}`))));
});

/** Only when the user runs `battuta autostart install`. */
export async function installAutostart(p: AutostartPlan, o: { run?: (cmd: string[]) => Promise<void>; apart?: (cmd: string[]) => Promise<void> } = {}): Promise<void> {
  const run = o.run ?? runCmd;
  if (p.file) {
    await mkdir(dirname(p.file), { recursive: true });
    await writeFile(p.file, p.content, { mode: 0o644 });
  }
  if (p.replace) return (o.apart ?? runApart)(p.replace);
  // Installing twice replaces it.
  for (const c of p.remove) await run(c).catch(() => {});
  for (const c of p.install) await run(c);
}

export async function removeAutostart(p: AutostartPlan): Promise<void> {
  for (const c of p.remove) await runCmd(c).catch(() => {});
  if (p.file) await rm(p.file, { force: true });
}

/**
 * Whether the job above runs this Battuta, so a non-zero exit starts it again: launchd
 * gives its jobs their label in XPC_SERVICE_NAME and is their parent; a systemd user unit's parent
 * is `systemd`. Anything else (a terminal, `npm start`, Windows' task) is not restarted by anyone.
 */
export async function isSupervised(env: Record<string, string | undefined>, o: { platform?: NodeJS.Platform; ppid?: number; readComm?: (pid: number) => Promise<string> } = {}): Promise<boolean> {
  // Started by the update helper itself: its parent is gone, but nobody restarts it.
  if (env.BATTUTA_SUPERVISED === '0') return false;
  const platform = o.platform ?? process.platform;
  const ppid = o.ppid ?? process.ppid;
  if (platform === 'darwin') return env.XPC_SERVICE_NAME === LABEL && ppid === 1;
  if (platform === 'linux') {
    const comm = await (o.readComm ?? ((pid) => readFile(`/proc/${pid}/comm`, 'utf8')))(ppid).catch(() => '');
    return comm.trim() === 'systemd';
  }
  return false;
}

/** The launchd job's file as installed in this home folder, or null when there is none. */
export const readLaunchdJob = (home: string): Promise<string | null> => readFile(posix.join(home, 'Library', 'LaunchAgents', `${LABEL}.plist`), 'utf8').catch(() => null);

const unxml = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
const strings = (s: string | undefined) => [...(s ?? '').matchAll(/<string>([^<]*)<\/string>/g)].map((m) => unxml(m[1]!));

/** Not part of how Battuta was started: the helper's own mark on a process it starts. */
const NOT_STARTUP = new Set(['BATTUTA_SUPERVISED']);
const battutaVars = (env: Record<string, string | undefined>) =>
  new Map(Object.entries(env).filter((e): e is [string, string] => e[0].startsWith('BATTUTA_') && !NOT_STARTUP.has(e[0]) && !!e[1]));

/**
 * A restart Battuta makes (an update, «Reiniciar Battuta») when it runs outside its launchd job but
 * the job is installed: started by hand once, every restart after would start it outside again, and
 * nothing would restart it, nor would macOS give it the folders it allowed the job (a flow reading
 * Descargas fails with EPERM). The helper hands the start back to the job instead (kickstart), only
 * when the job runs this same Battuta: this main.ts, this data folder and the same BATTUTA_*
 * variables as this process (`env`): one started with another port, address, public URL or secrets
 * key keeps the way it was started, as before. The job's file as installed (`job`), null when there
 * is none.
 */
export function launchdTakeover(o: { platform: NodeJS.Platform; supervised: boolean; job: string | null; main: string; battutaHome: string; defaultHome: string; env: Record<string, string | undefined>; uid: number }): { launchctl: string; launchdTarget: string; log: string | null } | null {
  if (o.platform !== 'darwin' || o.supervised || !o.job) return null;
  const args = strings(/<key>ProgramArguments<\/key>\s*<array>([\s\S]*?)<\/array>/.exec(o.job)?.[1]);
  const envBlock = /<key>EnvironmentVariables<\/key>\s*<dict>([\s\S]*?)<\/dict>/.exec(o.job)?.[1] ?? '';
  const jobEnv = Object.fromEntries([...envBlock.matchAll(/<key>([^<]*)<\/key>\s*<string>([^<]*)<\/string>/g)].map((m) => [unxml(m[1]!), unxml(m[2]!)]));
  if (!args.includes(o.main)) return null;
  // The data folder by where it is (unset in the job is the default), then every other BATTUTA_*.
  if ((jobEnv.BATTUTA_HOME ?? o.defaultHome) !== o.battutaHome) return null;
  const mine = battutaVars(o.env);
  const theirs = battutaVars(jobEnv);
  mine.delete('BATTUTA_HOME');
  theirs.delete('BATTUTA_HOME');
  if (mine.size !== theirs.size || [...mine].some(([k, v]) => theirs.get(k) !== v)) return null;
  const log = strings(/<key>StandardOutPath<\/key>\s*(<string>[^<]*<\/string>)/.exec(o.job)?.[1])[0] ?? null;
  return { launchctl: '/bin/launchctl', launchdTarget: `gui/${o.uid}/${LABEL}`, log };
}
