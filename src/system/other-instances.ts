import { execFile } from 'node:child_process';
import { readFile, readlink, stat } from 'node:fs/promises';
import { join, posix, win32 } from 'node:path';
import { powershellPath } from './confirm-dialog.ts';
import { withoutSecrets } from './exec.ts';
import { parseEtime } from './process.ts';

/**
 * Other Battutas running on this computer (cut down: Estado says so; closing them is for later). Found
 * in the list of processes, only when Estado asks: `ps` on macOS and Linux, PowerShell on Windows.
 * A Battuta is node running a `src/main.ts` with `start` (or flags, or nothing: start is the default),
 * as a checkout and the app run it; a shell or npm around it is not one more. This one and its ancestors
 * (the launcher) are left out; one this Battuta started (from a session or its terminal) counts.
 * Another account's is said to be there and since when, never with its folder. The raw list may hold
 * other accounts' command lines with tokens: parsed at once and never kept, logged or sent.
 * Limits, as the system has them: on Linux with `hidepid` and on Windows without admin rights, another
 * account's processes cannot be read, so they are not found.
 */

export type RunFn = (program: string, args: string[], o: { timeoutMs: number; env?: NodeJS.ProcessEnv }) => Promise<{ code: number | null; stdout: string; timedOut: boolean }>;

export interface OtherInstance {
  pid: number;
  /** This account's (else another person's on this computer). */
  mine: boolean;
  /** When it started, ms since the epoch; null when the system does not say. */
  since: number | null;
  /** Its folder (the checkout, or the app's bundle); null when it is another account's or not known. */
  folder: string | null;
  /** A version the app downloaded and runs (`versions/<v>`). */
  version?: string;
}
export type OtherInstances = { state: 'none' } | { state: 'unknown' } | { state: 'found'; items: OtherInstance[] };

export const OTHER_TIMEOUT_MS = { unix: 3000, win32: 8000 } as const;
const MAX_BUFFER = 8 * 1024 * 1024;

const run: RunFn = (program, args, o) => new Promise((done) => {
  execFile(program, args, { timeout: o.timeoutMs, maxBuffer: MAX_BUFFER, windowsHide: true, env: o.env ?? withoutSecrets() }, (err, stdout) => {
    const e = err as (NodeJS.ErrnoException & { killed?: boolean; code?: number | string }) | null;
    done({ code: e ? (typeof e.code === 'number' ? e.code : 1) : 0, stdout: String(stdout), timedOut: !!e?.killed });
  });
});

/**
 * The rule for a Battuta's command line, walked word by word in one pass (a pattern that backtracked
 * stopped the server for minutes on a long line, found in review). The same steps run in PowerShell
 * (`TEST_BATTUTA`); the patterns below are shared with it, so they must be the same in both.
 * - The program is node (`node.exe` in any case). Its path may hold spaces unquoted, but a later word
 *   never starts a new path or an option: `vim /x/node` or `ssh host node …` is not node. So
 *   whatever only passes a node line on (`sh -c`, `cmd /c`, `caffeinate`, `script`, `doas`) is not one
 *   more Battuta; the node it starts is.
 * - node's own options, those that take a value as the next word included (`--env-file .env`); code of
 *   its own (`-e`, `-p`, `--check`, `-`) is not running Battuta.
 * - Then a `src/main.ts`, with no other script before it (`node /x/a.ts /y/src/main.ts` is not one).
 * - Then `start`, an option, or nothing (start is the default); `--version` or `--help` is not.
 * Longer lines than any Battuta's are left out before reading them.
 */
const MAX_LINE = 4096;
const VALUE_OPTS = ['-r', '--require', '--import', '--loader', '--experimental-loader', '--env-file', '--env-file-if-exists', '-C', '--conditions',
  '--input-type', '--title', '--watch-path', '--inspect-port', '--debug-port', '--disable-warning', '--experimental-config-file'];
/** node runs something of its own, or only answers and ends: never Battuta. */
const OWN_CODE = ['-e', '--eval', '-p', '--print', '-c', '--check', '-i', '--interactive', '--test', '-v', '--version', '-h', '--help', '-'];
const OWN_CODE_SET = /^--(?:eval|print)=/;
/** A word that starts a new path or an option: never the rest of a path with spaces. */
const STARTS_ANEW = /^(?:[\\/]|[A-Za-z]:[\\/]|-)/;
/** `src/main.ts` as a whole word, and as the end of a path whose earlier words held spaces. */
const MAIN_WORD = /(?:^|[\\/])src[\\/]main\.ts$/i;
const MAIN_END = /[\\/]src[\\/]main\.ts$/i;
/** Another script, before main.ts: main.ts is then its argument. */
const SCRIPT = /\.[cm]?[jt]s$/i;
/** What follows main.ts that is not starting Battuta: only asking its version or its help. */
const NOT_START = /^(?:--?(?:version|help|v|h))(?:\s|$)/i;
const START = /^start(?:\s|$)/i;
/** The words of a command line: quoted ones whole, without their quotes. Linear. */
const WORDS = /"([^"]*)"|(\S+)/g;

/** The `main.ts` a command line runs Battuta from, when it is one; null for anything else. */
export function battutaMain(line: string): { main: string } | null {
  if (line.length > MAX_LINE || !/main\.ts/i.test(line)) return null;
  const x: string[] = [];
  const q: boolean[] = [];
  for (const m of line.matchAll(WORDS)) { q.push(m[1] !== undefined); x.push(m[1] ?? m[2]!); }
  const n = x.length;
  if (!n) return null;
  let i = 0;
  for (;;) {
    const base = x[i]!.split(/[\\/]/).pop()!.toLowerCase();
    // A later word ends a path with spaces only when it holds a separator: `/usr/bin/sudo node` is not.
    if ((base === 'node' || base === 'node.exe') && (i === 0 || /[\\/]/.test(x[i]!))) break;
    if (q[0] || !/[\\/]/.test(x[0]!)) return null;
    i++;
    if (i >= n || q[i] || STARTS_ANEW.test(x[i]!)) return null;
  }
  let j = i + 1;
  while (j < n && !q[j] && x[j]!.startsWith('-')) {
    const o = x[j]!;
    if (OWN_CODE.includes(o) || OWN_CODE_SET.test(o)) return null;
    j++;
    if (o === '--') break;
    if (VALUE_OPTS.includes(o)) j++;
  }
  if (j >= n) return null;
  let k = j;
  for (;;) {
    if ((k === j ? MAIN_WORD : MAIN_END).test(x[k]!)) break;
    if (q[k] || SCRIPT.test(x[k]!)) return null;
    k++;
    if (k >= n || q[k] || STARTS_ANEW.test(x[k]!)) return null;
  }
  const rest = x.slice(k + 1).join(' ');
  if (rest && ((!START.test(rest) && !rest.startsWith('-')) || NOT_START.test(rest))) return null;
  return { main: x.slice(j, k + 1).join(' ') };
}

/**
 * A Battuta's root, unless it is known to be another program's: its `package.json` gives another
 * name, cannot be parsed, or is missing from a folder that is there. A folder that is gone (moved or
 * deleted while it runs) or cannot be read (a protected folder of macOS) is kept: Estado says it rather
 * than «none».
 */
async function looksLikeBattuta(root: string): Promise<boolean> {
  let text: string;
  try { text = await readFile(join(root, 'package.json'), 'utf8'); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === 'ENOTDIR') return false;
    if (code !== 'ENOENT') return true;
    return !(await stat(root).then((s) => s.isDirectory(), () => false));
  }
  try { return (JSON.parse(text) as { name?: unknown }).name === 'battuta'; } catch { return false; }
}

interface Proc { pid: number; ppid: number; mine: boolean; since: number | null; main: string; cwd?: () => Promise<string | null> }

export interface OtherOptions {
  platform?: NodeJS.Platform;
  /** This process and its account (tests). */
  pid?: number;
  uid?: number;
  now?: () => number;
  env?: Record<string, string | undefined>;
  run?: RunFn;
  /** Whether a folder is a Battuta's (tests). */
  isBattuta?: (root: string) => Promise<boolean>;
}

/** The other Battutas running on this computer, as Estado shows them. */
export async function otherInstances(o: OtherOptions = {}): Promise<OtherInstances> {
  const platform = o.platform ?? process.platform;
  const exec = o.run ?? run;
  const now = (o.now ?? Date.now)();
  const self = o.pid ?? process.pid;
  const P = platform === 'win32' ? win32 : posix;
  const procs: Proc[] = [];
  if (platform === 'win32') {
    const listed = await windowsList(exec, o.env ?? process.env);
    if (!listed) return { state: 'unknown' };
    for (const p of listed) {
      // This account's come with their line, matched here too; another's only with PowerShell's word.
      const b = p.mine ? (p.line ? battutaMain(p.line) : null) : p.battuta ? { main: '' } : null;
      if (b) procs.push({ pid: p.pid, ppid: p.ppid, mine: p.mine, since: p.start > 0 ? p.start : null, main: b.main });
    }
  } else {
    const r = await exec('ps', ['-axwwo', 'pid=,ppid=,uid=,etime=,command='], { timeoutMs: OTHER_TIMEOUT_MS.unix });
    if (r.timedOut || r.code !== 0) return { state: 'unknown' };
    const uid = o.uid ?? process.getuid?.();
    let rows = 0;
    for (const line of r.stdout.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!m) continue;
      rows++;
      const [pid, ppid] = [Number(m[1]), Number(m[2])];
      const b = battutaMain(m[5]!);
      if (!b) continue;
      const elapsed = parseEtime(m[4]!);
      let cwd: Promise<string | null> | undefined;
      procs.push({ pid, ppid, mine: Number(m[3]) === uid, since: elapsed === null ? null : now - elapsed * 1000, main: b.main, cwd: () => (cwd ??= cwdOf(platform, pid, exec)) });
    }
    if (!rows) return { state: 'unknown' };
  }
  // Only this one is left out: what started it (a launcher, an update helper) never runs a main.ts
  // start, so a match among its ancestors is another Battuta, as one started from a session of another.
  const isBattuta = o.isBattuta ?? looksLikeBattuta;
  // A node that starts the same main.ts again (`--watch`) is one Battuta, not two: its child is left
  // out, and when this one is that child, its watcher too. The same main: the same absolute path, or
  // the same relative one from the same working folder (Windows has none: two rows there, as for
  // another account's, which come without their main).
  const byPid = new Map(procs.map((p) => [p.pid, p]));
  const me = byPid.get(self);
  const same = async (a: Proc | undefined, b: Proc): Promise<boolean> => {
    if (!a || !b.main || a.main !== b.main) return false;
    if (P.isAbsolute(b.main)) return true;
    const [x, y] = await Promise.all([a.cwd?.().catch(() => null), b.cwd?.().catch(() => null)]);
    return !!x && x === y;
  };
  const restarted = async (p: Proc) => (p.ppid !== self && await same(byPid.get(p.ppid), p)) || (me?.ppid === p.pid && await same(me, p));
  const kept = (await Promise.all(procs.map(async (p) => (p.pid !== self && !(await restarted(p)) ? p : null)))).filter((p): p is Proc => p !== null);
  const looked = await Promise.all(kept.map(async (p): Promise<OtherInstance | null> => {
    const item: OtherInstance = { pid: p.pid, mine: p.mine, since: p.since, folder: null };
    if (!p.mine) return item;
    const where = await folderOf(p, P, isBattuta);
    // Its folder found and not a Battuta's: another program's src/main.ts (a dev server), never counted.
    if (where === 'not-battuta') return null;
    return { ...item, ...where };
  }));
  const items = looked.filter((x): x is OtherInstance => x !== null);
  return items.length ? { state: 'found', items } : { state: 'none' };
}

/**
 * Its folder, for this account's: the checkout, the app's bundle, or a version it downloaded; null
 * when it cannot be told; 'not-battuta' when it was found and is another program's.
 */
async function folderOf(p: Proc, P: typeof posix, isBattuta: (root: string) => Promise<boolean>): Promise<{ folder: string | null; version?: string } | 'not-battuta'> {
  let main = p.main;
  if (!main) return { folder: null };
  if (!P.isAbsolute(main)) {
    const cwd = await p.cwd?.().catch(() => null);
    if (!cwd) return { folder: null };
    main = P.join(cwd, main);
  }
  const root = P.dirname(P.dirname(main));
  if (!(await isBattuta(root))) return 'not-battuta';
  const app = /^(.*\.app)[\\/]Contents[\\/]Resources[\\/]app$/.exec(root);
  if (app) return { folder: app[1]! };
  const version = /[\\/]versions[\\/]([^\\/]+)[\\/]app$/.exec(root);
  return version ? { folder: root, version: version[1]! } : { folder: root };
}

/** A process's working folder, only for this account's: Linux's /proc, macOS's lsof; null elsewhere. */
async function cwdOf(platform: NodeJS.Platform, pid: number, exec: RunFn): Promise<string | null> {
  if (platform === 'linux') return readlink(`/proc/${pid}/cwd`).catch(() => null);
  if (platform !== 'darwin') return null;
  const r = await exec('lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'], { timeoutMs: OTHER_TIMEOUT_MS.unix });
  const line = r.code === 0 ? r.stdout.split('\n').find((l) => l.startsWith('n')) : undefined;
  return line ? line.slice(1) : null;
}

/**
 * Windows: the processes. A command line is matched against Battuta's rule inside PowerShell, and only
 * this account's leaves it: the owner compared with the identity this process runs as, never with
 * variables that may be missing or changed. Another account's comes as «a Battuta» or nothing. The
 * start in Unix ms (`DateTimeOffset`, never off by the time zone); the output in UTF-8, so an accented
 * user name in a path stays whole.
 */
const ps = (s: string) => `'${s.replace(/'/g, "''")}'`;
const psList = (l: string[]) => `@(${l.map(ps).join(', ')})`;
/** `battutaMain`, step by step as in JS, with the same patterns and lists. */
const TEST_BATTUTA = String.raw`function Test-Battuta($l) {
  if (-not $l -or $l.Length -gt $maxLine -or $l -notmatch 'main\.ts') { return $false }
  $x = New-Object System.Collections.Generic.List[string]; $q = New-Object System.Collections.Generic.List[bool]
  foreach ($w in [regex]::Matches($l, $words)) { $g = $w.Groups[1].Success; $q.Add($g); $x.Add($(if ($g) { $w.Groups[1].Value } else { $w.Groups[2].Value })) }
  $n = $x.Count; if ($n -eq 0) { return $false }
  $i = 0
  while ($true) {
    $base = ($x[$i] -split '[\\/]')[-1].ToLower()
    if (($base -eq 'node' -or $base -eq 'node.exe') -and ($i -eq 0 -or $x[$i] -match '[\\/]')) { break }
    if ($q[0] -or $x[0] -notmatch '[\\/]') { return $false }
    $i++
    if ($i -ge $n -or $q[$i] -or $x[$i] -match $startsAnew) { return $false }
  }
  $j = $i + 1
  while ($j -lt $n -and -not $q[$j] -and $x[$j].StartsWith('-')) {
    $o = $x[$j]
    if ($ownCode -ccontains $o -or $o -cmatch $ownCodeSet) { return $false }
    $j++
    if ($o -eq '--') { break }
    if ($valueOpts -ccontains $o) { $j++ }
  }
  if ($j -ge $n) { return $false }
  $k = $j
  while ($true) {
    $end = if ($k -eq $j) { $mainWord } else { $mainEnd }
    if ($x[$k] -match $end) { break }
    if ($q[$k] -or $x[$k] -match $otherScript) { return $false }
    $k++
    if ($k -ge $n -or $q[$k] -or $x[$k] -match $startsAnew) { return $false }
  }
  $rest = if ($k + 1 -lt $n) { $x.GetRange($k + 1, $n - $k - 1) -join ' ' } else { '' }
  if (-not $rest) { return $true }
  if ($rest -match $notStart) { return $false }
  return ($rest -match $start) -or $rest.StartsWith('-')
}`;
/** The rule alone, with what it reads (tests run it in PowerShell against `battutaMain`). */
export const WINDOWS_RULE = [
  `$maxLine = ${MAX_LINE}`,
  `$words = ${ps(WORDS.source)}; $startsAnew = ${ps(STARTS_ANEW.source)}; $mainWord = ${ps(MAIN_WORD.source)}; $mainEnd = ${ps(MAIN_END.source)}`,
  `$otherScript = ${ps(SCRIPT.source)}; $notStart = ${ps(NOT_START.source)}; $start = ${ps(START.source)}`,
  `$valueOpts = ${psList(VALUE_OPTS)}; $ownCode = ${psList(OWN_CODE)}; $ownCodeSet = ${ps(OWN_CODE_SET.source)}`,
  TEST_BATTUTA,
].join('\n');
export const WINDOWS_SCRIPT = [
  '[Console]::OutputEncoding = [Text.Encoding]::UTF8',
  '$id = [Security.Principal.WindowsIdentity]::GetCurrent().Name',
  WINDOWS_RULE,
  '$out = Get-CimInstance Win32_Process | ForEach-Object {',
  '  $l = $_.CommandLine; $hit = Test-Battuta $l; $m = $false',
  '  if ($hit) { $o = Invoke-CimMethod -InputObject $_ -MethodName GetOwner -ErrorAction SilentlyContinue; $m = ($o.User -and "$($o.Domain)\\$($o.User)" -eq $id) }',
  '  $s = 0; if ($_.CreationDate) { $s = ([DateTimeOffset]$_.CreationDate).ToUnixTimeMilliseconds() }',
  '  [pscustomobject]@{ pid = $_.ProcessId; ppid = $_.ParentProcessId; start = $s; line = $(if ($hit -and $m) { $l } else { $null }); mine = $m; battuta = $hit }',
  '}',
  '$out | ConvertTo-Json -Compress',
].join('\n');

async function windowsList(exec: RunFn, env: Record<string, string | undefined>): Promise<{ pid: number; ppid: number; start: number; line: string | null; mine: boolean; battuta: boolean }[] | null> {
  const ps = powershellPath(env);
  if (!ps) return null;
  const r = await exec(ps, ['-NoProfile', '-NonInteractive', '-Command', WINDOWS_SCRIPT], { timeoutMs: OTHER_TIMEOUT_MS.win32, env: withoutSecrets(env) });
  if (r.timedOut || r.code !== 0) return null;
  try {
    // A byte-order mark before the list (UTF-8 out) is never «could not be checked».
    const v = JSON.parse(r.stdout.replace(/^\uFEFF/, '')) as unknown;
    const list = Array.isArray(v) ? v : [v];
    return list.flatMap((x) => {
      const p = x as { pid?: unknown; ppid?: unknown; start?: unknown; line?: unknown; mine?: unknown; battuta?: unknown };
      return typeof p.pid === 'number' && typeof p.ppid === 'number'
        ? [{ pid: p.pid, ppid: p.ppid, start: typeof p.start === 'number' ? p.start : 0, line: typeof p.line === 'string' ? p.line : null, mine: p.mine === true, battuta: p.battuta === true }]
        : [];
    });
  } catch { return null; }
}
