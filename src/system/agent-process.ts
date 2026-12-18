import { spawn, execFile } from 'node:child_process';
import { readFile, rename, writeFile, mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import type { Readable, Writable } from 'node:stream';
import { isPidAlive, processStartMs } from './process.ts';
import { redactDetail } from '../shared/startup.ts';
import { withoutSecrets } from './exec.ts';

/**
 * The process of an assistant that is not Claude Code (an ACP agent, spec 5): started without a
 * shell, with only the environment variables it may see, in its own process group so the whole tree
 * ends with it, and written down (pid, start time and the Battuta that started it) so a Battuta that
 * died does not leave it behind. An extension will start it through its launcher, with this same
 * shape and the person it runs as.
 */

/**
 * What an agent may see of Battuta's environment: never a secret, a token or another's keys. A proxy
 * variable may carry its own user and password, as it does for Claude Code: the person's own network.
 */
export const AGENT_ENV_ALLOWED = [
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'LC_ALL', 'LC_CTYPE', 'LC_MESSAGES', 'TERM', 'TZ',
  'TMPDIR', 'TEMP', 'TMP', 'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'APPDATA', 'LOCALAPPDATA',
  'USERPROFILE', 'HOMEDRIVE', 'HOMEPATH', 'PROGRAMDATA', 'PROGRAMFILES', 'PROGRAMFILES(X86)',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS', 'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy',
] as const;
/** Never passed, even when the caller adds them: they change how the program loads, or are Battuta's. */
const NEVER = /^(DYLD_|LD_PRELOAD$|LD_LIBRARY_PATH$|NODE_OPTIONS$|BUN_|BATTUTA_)/i;

/** Battuta's environment cut to the allowed names, plus what the caller adds by name. */
export function agentEnv(base: Record<string, string | undefined>, extra: Record<string, string> = {}): Record<string, string> {
  const allowed = new Set(AGENT_ENV_ALLOWED.map((k) => k.toUpperCase()));
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(base)) if (v !== undefined && allowed.has(k.toUpperCase()) && !NEVER.test(k)) out[k] = v;
  for (const [k, v] of Object.entries(extra)) if (!NEVER.test(k)) out[k] = v;
  return out;
}

export interface AgentSpec {
  command: string;
  args: string[];
  cwd: string;
  /** Cut with agentEnv; what loads code or is Battuta's is taken out again here. */
  env: Record<string, string>;
  /** Where the live agents are written down (in the person's data folder, run/agents.json). */
  registry: string;
  /** For the record: which session it serves. */
  label: string;
}

export interface AgentProcess {
  stdin: Writable;
  stdout: Readable;
  pid: number;
  /** The end of its error output (its last whole lines, the useful ones), with secrets taken out, for «Detalle». */
  stderrTail(): string;
  exited: Promise<{ code: number | null; signal: NodeJS.Signals | null }>;
  /** Ends it and its children: its input closed and SIGTERM, then by force after `graceMs`. Always resolves. */
  kill(graceMs?: number): Promise<void>;
}

const STDERR_KEPT = 64 * 1024;
/** When this Battuta started: with its pid, it tells this process from another that took the pid later. */
const OWN_START = Math.round(Date.now() - process.uptime() * 1000);
/** What «Detalle» shows of it at most. */
const DETAIL_TAIL = 3500;
/** One agent written down: its pid and start time, and the Battuta process that started it. */
interface Entry { pid: number; startMs: number; label: string; owner?: number; ownerStartMs?: number }

async function readEntries(path: string): Promise<Entry[]> {
  try {
    const v = JSON.parse(await readFile(path, 'utf8')) as unknown;
    return Array.isArray(v) ? v.filter((e): e is Entry => !!e && typeof e === 'object' && Number.isInteger((e as Entry).pid) && typeof (e as Entry).startMs === 'number') : [];
  } catch { return []; }
}

/** One write at a time per registry, so two agents starting together do not lose each other. */
const queues = new Map<string, Promise<void>>();
function update(path: string, change: (entries: Entry[]) => Entry[]): Promise<void> {
  const next = (queues.get(path) ?? Promise.resolve()).then(async () => {
    const entries = change(await readEntries(path));
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const tmp = `${path}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify(entries), { mode: 0o600 });
    await rename(tmp, path);
  }).catch((e: unknown) => {
    // Not written down: a crash now could leave it behind. Said, never thrown at the caller.
    console.error('agents registry:', e instanceof Error ? e.message : String(e));
  });
  queues.set(path, next);
  return next;
}

/** Ends a process group (Unix) or a process tree (Windows). Also a routine's script (run-script.ts). */
export function endTree(pid: number, force: boolean): Promise<void> {
  if (process.platform === 'win32') {
    // No signal to ask with: a first, gentle stop is left to the caller (closing stdin, its wait),
    // and only a force stop ends the tree, with the system's own taskkill by its full path.
    if (!force) return Promise.resolve();
    // The system's own folder, as Windows states it (always set there); by name only as a last resort.
    const root = process.env.SystemRoot ?? process.env.windir;
    const exe = root ? join(root, 'System32', 'taskkill.exe') : 'taskkill.exe';
    return new Promise((resolve) => execFile(exe, ['/PID', String(pid), '/T', '/F'], { windowsHide: true, env: withoutSecrets() }, () => resolve()));
  }
  try { process.kill(-pid, force ? 'SIGKILL' : 'SIGTERM'); } catch { /* the group is gone */ }
  return Promise.resolve();
}

/** The end of a text, starting at a whole line or word (a secret cut in two would not be recognised). */
function lastLines(text: string, max: number): string {
  if (text.length <= max) return text;
  const tail = text.slice(-max);
  // From the first whole line; one long line keeps its end from its first whole word.
  const nl = tail.indexOf('\n');
  if (nl >= 0 && nl < tail.length - 1) return tail.slice(nl + 1);
  const space = tail.search(/\s/);
  return space >= 0 ? tail.slice(space + 1) : tail;
}

export async function spawnAgent(spec: AgentSpec): Promise<AgentProcess> {
  const env = Object.fromEntries(Object.entries(spec.env).filter(([k]) => !NEVER.test(k)));
  const child = spawn(spec.command, spec.args, {
    cwd: spec.cwd, env, shell: false, windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
    // Its own group on Unix, so the whole tree can be ended at once.
    detached: process.platform !== 'win32',
  });
  await new Promise<void>((resolve, reject) => {
    child.once('spawn', () => resolve());
    child.once('error', reject);
  });
  // Its start time, taken now (the system's own is within its clock's resolution of this), and written
  // down at once: the window in which a crash leaves it unrecorded is as short as it can be.
  const startMs = Date.now();
  const pid = child.pid!;
  const registered = update(spec.registry, (e) => [...e.filter((x) => x.pid !== pid), { pid, startMs, label: spec.label, owner: process.pid, ownerStartMs: OWN_START }]);
  // A write to an agent that died, or a later error of the process, is not an uncaught exception.
  child.stdin!.on('error', () => {});
  child.on('error', () => {});
  let stderr = '';
  child.stderr!.setEncoding('utf8');
  child.stderr!.on('data', (d: string) => { stderr = (stderr + d).slice(-STDERR_KEPT); });
  let gone = false;
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => child.once('exit', (code, signal) => {
    gone = true;
    // Whatever of its tree is still there goes with it, right away (its pid is not reused yet).
    void endTree(pid, true);
    resolve({ code, signal });
  }));
  void exited.then(() => registered).then(() => update(spec.registry, (e) => e.filter((x) => x.pid !== pid)));
  await registered;
  let ending: Promise<void> | null = null;
  return {
    stdin: child.stdin!, stdout: child.stdout!, pid, exited,
    // Redacted on its last whole lines: the redaction keeps the start of what it gets, and «Detalle» wants the end.
    stderrTail: () => redactDetail(lastLines(stderr, DETAIL_TAIL)),
    kill: (graceMs = 3000) => (ending ??= (async () => {
      // Already gone: its exit ended the rest, and its pid may be another process's by now.
      if (gone) return;
      // The polite way first, to the whole tree while its head still lives (on Windows the tree is found
      // through it), then its input closed (what a console program on Windows understands).
      await endTree(pid, false);
      child.stdin!.end();
      const done = await Promise.race([exited.then(() => true), new Promise<boolean>((r) => setTimeout(() => r(false), graceMs))]);
      if (!done && !gone) {
        await endTree(pid, true);
        await Promise.race([exited, new Promise((r) => setTimeout(r, 2000))]);
      }
    })()),
  };
}

/**
 * At start: the agents a Battuta that died left running are ended, each only if the Battuta that
 * started it is gone and the process with that pid is still the one written down (same start time,
 * within the clock's resolution), never another. Only the entries read are taken off: an agent that
 * starts meanwhile keeps its own.
 */
export async function reapAgents(registry: string): Promise<number> {
  let reaped = 0;
  const done: Entry[] = [];
  for (const e of await readEntries(registry)) {
    // Its Battuta still runs (another one on the same data folder): not ours to end. A process that
    // took that pid later, with another start time, is not its Battuta.
    if (e.owner && e.owner !== process.pid && isPidAlive(e.owner)) {
      const ownerStart = e.ownerStartMs === undefined ? null : await processStartMs(e.owner);
      if (ownerStart === null || Math.abs(ownerStart - e.ownerStartMs!) <= 3000) continue;
    }
    done.push(e);
    if (!isPidAlive(e.pid)) continue;
    const start = await processStartMs(e.pid);
    if (start === null || Math.abs(start - e.startMs) > 3000) continue;
    await endTree(e.pid, true);
    reaped++;
  }
  await update(registry, (now) => now.filter((x) => !done.some((d) => d.pid === x.pid && d.startMs === x.startMs)));
  return reaped;
}
