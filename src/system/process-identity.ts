import { execFile } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { isPidAlive } from './process.ts';
import { withoutSecrets } from './exec.ts';

/**
 * Who a process is, beyond its pid: the time it started as the system keeps it, and the
 * boot of the machine. Pids are reused (quickly on Windows), and they mean nothing across a restart of
 * the machine: a process is the same only with the same pid, start and boot.
 *
 * - Linux: `/proc/<pid>/stat` (its start in clock ticks since boot) and `boot_id`: no program run, no
 *   clock involved.
 * - macOS: `ps -o lstart=` (its start, to the second) in UTC and the C locale, so every Battuta reads
 *   it the same whatever its own; `sysctl kern.boottime`.
 * - Windows: PowerShell (its StartTime and the last boot), kept 30 s per pid: never once a second.
 *
 * Three answers, never mixed up: a start (a string, only compared), `null` (no such process), or
 * `undefined` (it could not be told: a program that failed, a read refused). Only a sure answer is
 * kept; «could not tell» never frees anything. This process's own start is read once.
 */
export type StartAnswer = string | null | undefined;

export interface ProcessIdentityDeps {
  platform?: NodeJS.Platform;
  readFile?: (path: string) => Promise<string>;
  /** Runs a program, its output, or null when it fails. */
  run?: (file: string, args: string[], env?: Record<string, string>) => Promise<string | null>;
  alive?: (pid: number) => boolean;
  now?: () => number;
  /** How long another process's start is kept (default 30 s; Linux reads are not kept). */
  cacheMs?: number;
}

const runFile = (file: string, args: string[], env?: Record<string, string>): Promise<string | null> => new Promise((resolve) => {
  execFile(file, args, { windowsHide: true, timeout: 10_000, env: { ...withoutSecrets(), ...(env ?? {}) } }, (err, out) => resolve(err ? null : out.toString()));
});

const powershell = (command: string): [string, string[]] => ['powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', command]];
/** `ps` the same for every Battuta: its dates in UTC, in English. */
const PS_ENV = { LC_ALL: 'C', LANG: 'C', TZ: 'UTC' };

export class ProcessIdentity {
  private readonly platform: NodeJS.Platform;
  private readonly read: (path: string) => Promise<string>;
  private readonly run: (file: string, args: string[], env?: Record<string, string>) => Promise<string | null>;
  private readonly alive: (pid: number) => boolean;
  private readonly now: () => number;
  private readonly cacheMs: number;
  private readonly cache = new Map<number, { at: number; start: string | null }>();
  private boot: string | null = null;
  private own: string | null = null;

  constructor(d: ProcessIdentityDeps = {}) {
    this.platform = d.platform ?? process.platform;
    this.read = d.readFile ?? ((p) => readFile(p, 'utf8'));
    this.run = d.run ?? runFile;
    this.alive = d.alive ?? isPidAlive;
    this.now = d.now ?? Date.now;
    this.cacheMs = d.cacheMs ?? 30_000;
  }

  /** The machine's boot, the same for every process until it restarts; undefined when it cannot be read (asked again next time). */
  async bootId(): Promise<string | undefined> {
    if (this.boot) return this.boot;
    const b = await this.readBoot().catch(() => null);
    if (b) this.boot = b;
    return b ?? undefined;
  }

  private async readBoot(): Promise<string | null> {
    if (this.platform === 'linux') return (await this.read('/proc/sys/kernel/random/boot_id'))?.trim() || null;
    if (this.platform === 'win32') {
      const [f, a] = powershell('[DateTimeOffset]::new((Get-CimInstance Win32_OperatingSystem).LastBootUpTime).ToUnixTimeMilliseconds()');
      return (await this.run(f, a))?.trim() || null;
    }
    const out = await this.run('sysctl', ['-n', 'kern.boottime']);
    return /sec = (\d+)/.exec(out ?? '')?.[1] ?? null;
  }

  /** When that process started, as the system says: a start, null (no such process), or undefined (cannot tell now). */
  async startOf(pid: number): Promise<StartAnswer> {
    if (!Number.isInteger(pid) || pid <= 0) return null;
    if (pid === process.pid) {
      if (!this.own) this.own = (await this.readStart(pid)) ?? null;
      return this.own ?? undefined;
    }
    if (this.platform === 'linux') return this.readStart(pid);
    if (!this.alive(pid)) { this.cache.delete(pid); return null; }
    const hit = this.cache.get(pid);
    if (hit && this.now() - hit.at < this.cacheMs) return hit.start;
    const start = await this.readStart(pid);
    // Only a sure answer is kept: a failed read is asked again next time.
    if (start !== undefined) this.cache.set(pid, { at: this.now(), start });
    return start;
  }

  private async readStart(pid: number): Promise<StartAnswer> {
    if (this.platform === 'linux') {
      let stat: string;
      try { stat = await this.read(`/proc/${pid}/stat`); } catch (e) {
        return (e as NodeJS.ErrnoException).code === 'ENOENT' || (e as NodeJS.ErrnoException).code === 'ESRCH' ? null : undefined;
      }
      // The command's name may hold spaces and parentheses: the fields start after the last «)».
      const ticks = stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19];
      return ticks && /^\d+$/.test(ticks) ? `linux:${ticks}` : undefined;
    }
    if (this.platform === 'win32') {
      const [f, a] = powershell(`[DateTimeOffset]::new((Get-Process -Id ${pid}).StartTime).ToUnixTimeMilliseconds()`);
      const ms = (await this.run(f, a))?.trim();
      if (ms && /^\d+$/.test(ms)) return `win32:${ms}`;
      return this.alive(pid) ? undefined : null;
    }
    const out = (await this.run('ps', ['-o', 'lstart=', '-p', String(pid)], PS_ENV))?.trim();
    if (out) return `ps:${out}`;
    return this.alive(pid) ? undefined : null;
  }
}
