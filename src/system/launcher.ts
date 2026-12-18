/**
 * The icon of the packaged app: `Contents/MacOS/Battuta` runs src/launcher.ts with the app's
 * own Node (packaged.ts, iconScript), which runs this. In order:
 *
 * 1. Off its place (opened from the disk image, or from the temporary copy macOS makes of a freshly
 *    downloaded app), a system dialog asks to move it to Applications, and nothing starts.
 * 2. Battuta already running for this data folder, or starting: `battuta open` opens its page,
 *    signed in (it waits for one that is starting, without taking its lock).
 * 3. Otherwise it starts Battuta in its own session (it outlives this process and opens the page
 *    itself once it listens) and stays until it answers, so the icon shows something meanwhile. A
 *    failure, or a start that takes too long, is shown in a dialog with where the details are.
 *
 * The dialogs are the system's (osascript), so they work with the keyboard and a screen reader.
 */
import { spawn, spawnSync } from 'node:child_process';
import { mkdirSync, openSync, closeSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { chosenLang } from './chosen-lang.ts';
// Finder gives an app no LANG, often: the system's language, for Battuta and for the dialogs.
import { systemLocale } from './locale.ts';
import { makeT, pickLang, type Lang, type T } from '../shared/i18n/t.ts';
import { appPlace, type AppPlace } from './packaged.ts';
import { resolvePaths } from './paths.ts';
import { readLock } from './lock.ts';
import { readToken } from './token.ts';
import { withoutSecrets } from './exec.ts';

export interface LauncherDeps {
  t: T;
  place: () => Promise<AppPlace>;
  /** `battuta open`: true when a Battuta (running, or starting and then answering) opened its page. */
  openRunning: () => Promise<boolean>;
  /** Starts Battuta on its own; `exited` is its exit code once it ended, else null. */
  start: () => { pid: number; exited: () => number | null };
  /** Whether the lock holder is that process and answers as this Battuta. */
  holderAnswers: (pid: number) => Promise<boolean>;
  dialog: (title: string, body: string) => Promise<void>;
  logFile: string;
  logTail: () => Promise<string>;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
}

/** How long a start may take before the icon says so: a first start after installing takes 6–8 s. */
const START_LIMIT_MS = 90_000;

export async function launch(d: LauncherDeps): Promise<'move' | 'opened' | 'started' | 'failed'> {
  const place = await d.place();
  if (place === 'read-only' || place === 'translocated') {
    // A downloaded app opened in place runs from a temporary copy: there is no disk to eject.
    await d.dialog(d.t('cli.appMoveTitle'), d.t(place === 'translocated' ? 'cli.appMoveBodyCopy' : 'cli.appMoveBody'));
    return 'move';
  }
  if (await d.openRunning()) return 'opened';
  const child = d.start();
  const fail = async (key: 'cli.appFailed' | 'cli.appSlow') => {
    const tail = (await d.logTail()).trim();
    await d.dialog('Battuta', [d.t(key), tail, d.t('cli.appDetails', { file: d.logFile })].filter(Boolean).join('\n\n'));
    return 'failed' as const;
  };
  const end = d.now() + START_LIMIT_MS;
  while (d.now() < end) {
    await d.sleep(500);
    const code = child.exited();
    // Exit 0: another start took the lock first, and this one opened that Battuta.
    if (code === 0) return 'opened';
    if (code !== null) return fail('cli.appFailed');
    if (await d.holderAnswers(child.pid)) return 'started';
  }
  return fail('cli.appSlow');
}

const MARK = '__BATTUTA_PATH__';

/**
 * Finder gives an app PATH=/usr/bin:/bin:/usr/sbin:/sbin. The login shell's PATH (Homebrew,
 * ~/.local/bin, version managers) is read between markers, past whatever the shell prints first;
 * if the shell fails, the usual folders are added to what there is.
 */
export function loginPath(shellOut: string, current: string, home: string): string {
  const found = new RegExp(`${MARK}(.*)${MARK}`).exec(shellOut)?.[1];
  if (found) return found;
  return [...new Set([...current.split(':'), '/opt/homebrew/bin', '/usr/local/bin', join(home, '.local', 'bin')])].filter(Boolean).join(':');
}



/** The real thing: `main` is src/main.ts; `answers` checks the listener proves our token (server/client.ts). */
export function realDeps(o: { main: string; answers: (port: number, token: string) => Promise<boolean> }): LauncherDeps {
  const env = { ...process.env };
  systemLocale(env);
  const shell = env.SHELL || '/bin/zsh';
  const probe = spawnSync(shell, ['-ilc', `printf "\\n${MARK}%s${MARK}" "$PATH"`], { encoding: 'utf8', timeout: 4000, killSignal: 'SIGKILL', stdio: ['ignore', 'pipe', 'ignore'], env: withoutSecrets() });
  env.PATH = loginPath(probe.stdout || '', env.PATH || '', homedir());
  const main = o.main;
  const home = resolvePaths(env).battutaHome;
  // The language chosen in Ajustes, as Battuta speaks; else the system's.
  const t = makeT(chosenLang(home) ?? pickLang([env.LC_ALL, env.LC_MESSAGES, env.LANG].filter((x): x is string => !!x)));
  const logFile = join(home, 'app.log');
  return {
    t,
    place: () => appPlace(env.BATTUTA_APP),
    openRunning: () => new Promise((resolve) => {
      const c = spawn(process.execPath, [main, 'open'], { env, stdio: 'ignore' });
      c.on('exit', (code) => resolve(code === 0));
      c.on('error', () => resolve(false));
    }),
    start: () => {
      mkdirSync(home, { recursive: true, mode: 0o700 });
      const log = openSync(logFile, 'a', 0o600);
      const child = spawn(process.execPath, [main, 'start'], { env, detached: true, stdio: ['ignore', log, log] });
      closeSync(log);
      let code: number | null = null;
      child.on('exit', (c) => { code = c ?? 1; });
      child.on('error', () => { code = 1; });
      child.unref();
      return { pid: child.pid ?? 0, exited: () => code };
    },
    holderAnswers: async (pid) => {
      const [lock, token] = await Promise.all([readLock(home), readToken(home)]);
      return !!lock && !!token && lock.pid === pid && (await o.answers(lock.port, token));
    },
    dialog: async (title, body) => {
      spawnSync('/usr/bin/osascript', [
        '-e', 'on run argv',
        '-e', 'display dialog (item 1 of argv) with title (item 2 of argv) buttons {(item 3 of argv)} default button 1 with icon caution',
        '-e', 'end run', body, title, t('cli.appOk'),
      ], { timeout: 600_000, env: withoutSecrets() });
    },
    logFile,
    logTail: async () => { try { return readFileSync(logFile, 'utf8').trim().split('\n').slice(-3).join('\n'); } catch { return ''; } },
    sleep: (ms) => new Promise((r) => setTimeout(r, ms)),
    now: () => performance.now(),
  };
}
