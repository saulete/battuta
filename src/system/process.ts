import { execFile } from 'node:child_process';
import { withoutSecrets } from './exec.ts';

/** Parses `ps -o etime=` ([[dd-]hh:]mm:ss) into seconds. */
export function parseEtime(v: string): number | null {
  const m = v.trim().match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return null;
  return Number(m[1] ?? 0) * 86400 + Number(m[2] ?? 0) * 3600 + Number(m[3]) * 60 + Number(m[4]);
}

/** When a process started, in ms since the epoch (from its elapsed time, so no time zones involved). */
export function processStartMs(pid: number): Promise<number | null> {
  if (!Number.isInteger(pid) || pid <= 0) return Promise.resolve(null);
  if (process.platform === 'win32') {
    // Windows reuses pids quickly: ask the process's start time (UTC milliseconds) to PowerShell.
    return new Promise((resolve) => {
      execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', `[DateTimeOffset]::new((Get-Process -Id ${pid}).StartTime).ToUnixTimeMilliseconds()`], { windowsHide: true, env: withoutSecrets() }, (err, out) => {
        const ms = Number(out.toString().trim());
        resolve(err || !Number.isFinite(ms) ? null : ms);
      });
    });
  }
  return new Promise((resolve) => {
    execFile('ps', ['-o', 'etime=', '-p', String(pid)], { env: withoutSecrets() }, (err, out) => {
      const secs = err ? null : parseEtime(out.toString());
      resolve(secs === null ? null : Date.now() - secs * 1000);
    });
  });
}

/** True if a process with that pid exists (signal 0 checks without touching it). */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

/** Ends a process (and its children on Windows). Unix gets SIGTERM; Windows has no signals. */
export async function terminate(pid: number): Promise<void> {
  if (process.platform === 'win32') {
    await new Promise<void>((resolve) => execFile('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, env: withoutSecrets() }, () => resolve()));
    return;
  }
  try {
    process.kill(pid, 'SIGTERM');
  } catch {
    // already gone
  }
}
