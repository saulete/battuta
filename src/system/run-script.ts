import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { endTree } from './agent-process.ts';

/**
 * A program's environment with Python's compiled cache kept in Battuta's data (`dataDir/cache/python`),
 * outside the project: Python then never loads a `__pycache__` someone left in the project's folders,
 * whose code no approval saw (system/code-around.ts), nor writes one there.
 */
export const withPythonCache = (env: Record<string, string | undefined>, dataDir: string): Record<string, string | undefined> =>
  ({ ...env, PYTHONPYCACHEPREFIX: join(dataDir, 'cache', 'python') });

/** How long a script stopped by its limit, or by Battuta closing, has before it is stopped by force. */
const FORCE_AFTER_MS = 10_000;

/** The scripts running now: their process group (tree on Windows), and when each one has exited. */
const running = new Map<number, Promise<void>>();

/**
 * Battuta is closing (spec 5): every script still running is stopped with all it started, as its
 * limit would, by force if it has not exited within `graceMs`. Its run then ends as stopped, never
 * left running loose while the next start says it was interrupted.
 */
export async function stopRunningScripts(graceMs = FORCE_AFTER_MS): Promise<void> {
  const now = [...running];
  if (!now.length) return;
  for (const [pid] of now) await endTree(pid, false);
  let timer: NodeJS.Timeout | undefined;
  await Promise.race([Promise.all(now.map(([, exited]) => exited)), new Promise<void>((r) => { timer = setTimeout(r, graceMs); })]);
  clearTimeout(timer);
  // By force now, also the groups whose script exited: a child that ignored the first signal goes too.
  for (const [pid] of now) await endTree(pid, true);
}

/**
 * Runs a routine's script (spec 6): no shell, its arguments as a list, in the project folder,
 * stdout and stderr to a log file, one hour at most. It ends when the program exits, even if a
 * child it left behind keeps the pipes open (a server it starts on purpose stays). Past the limit
 * it is stopped with everything it started: it runs in its own process group (a tree on Windows),
 * and the whole group is stopped, by force if needed.
 * Never rejects: a failure to start is an exit code of null with the reason in the log.
 * `signal`: a cancel (a trial's «Cancelar») stops it as its limit would, with everything it started;
 * `timedOut` says whether the limit is what stopped it. `onSpawn`: its process number once started,
 * for a caller that watches it while it runs.
 */
export async function runScript(command: string[], cwd: string, logPath: string, env: Record<string, string | undefined>, timeoutMs = 60 * 60_000, o: { signal?: AbortSignal; onSpawn?: (pid: number) => void } = {}): Promise<{ exitCode: number | null; durationMs: number; error?: string; timedOut?: boolean; pid?: number }> {
  const t0 = Date.now();
  try {
    await mkdir(dirname(logPath), { recursive: true });
  } catch (e) {
    return { exitCode: null, durationMs: 0, error: (e as Error).message };
  }
  const log = createWriteStream(logPath, { flags: 'a' });
  let logError: string | undefined;
  log.on('error', (e) => { logError = e.message; });
  const [file, ...args] = command;
  if (!file) { log.end('[battuta] empty command\n'); return { exitCode: null, durationMs: 0, error: 'empty command' }; }
  return new Promise((resolve) => {
    let finished = false;
    let timedOut = false;
    // Stopped by its limit or a cancel: the group is stopped by force a little later in any case.
    let forceLater = false;
    let killer: NodeJS.Timeout | undefined;
    let exited: () => void = () => {};
    const done = (code: number | null, error?: string) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      // Past its limit the group is stopped by force a little later anyway, even once the script has
      // exited: a child that ignored the first signal must not stay behind.
      if (!forceLater) clearTimeout(killer);
      child.stdout?.unpipe(log);
      child.stderr?.unpipe(log);
      // Resolved once the log file is closed (Windows cannot delete an open file).
      o.signal?.removeEventListener('abort', onAbort);
      log.end(() => resolve({ exitCode: code, durationMs: Date.now() - t0, ...(error ?? logError ? { error: error ?? logError } : {}), ...(timedOut ? { timedOut: true } : {}), ...(child.pid ? { pid: child.pid } : {}) }));
    };
    // Stops the whole group (Windows: the tree), by force a little later if anything is left.
    const stopGroup = (pid: number | undefined) => {
      if (!pid) { child.kill(); return; }
      // Windows has no signal to ask with: the limit or the cancel ends the tree, by force.
      if (process.platform === 'win32') { void endTree(pid, true); return; }
      void endTree(pid, false);
      killer = setTimeout(() => void endTree(pid, true), FORCE_AFTER_MS);
      killer.unref?.();
    };
    const onAbort = () => {
      if (finished) return;
      // Like the limit: the force stop comes even after the script itself has exited.
      forceLater = true;
      if (!log.writableEnded) log.write('\n[battuta] stopped: cancelled\n');
      stopGroup(child.pid);
    };
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, args, {
        cwd, env: env as NodeJS.ProcessEnv, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'],
        // Its own group on Unix, so what it starts is stopped with it (Windows stops the tree by pid).
        detached: process.platform !== 'win32',
      });
    } catch (e) {
      log.end(`[battuta] ${(e as Error).message}\n`);
      resolve({ exitCode: null, durationMs: 0, error: (e as Error).message });
      return;
    }
    const pid = child.pid;
    if (pid) running.set(pid, new Promise<void>((r) => { exited = r; }));
    if (pid) o.onSpawn?.(pid);
    const gone = () => { if (pid) running.delete(pid); exited(); };
    child.stdout?.pipe(log, { end: false });
    child.stderr?.pipe(log, { end: false });
    const timer = setTimeout(() => {
      timedOut = true;
      forceLater = true;
      if (!log.writableEnded) log.write('\n[battuta] stopped after the time limit\n');
      stopGroup(pid);
    }, timeoutMs);
    if (o.signal?.aborted) onAbort();
    else o.signal?.addEventListener('abort', onAbort);
    child.on('error', (e) => { gone(); if (!log.writableEnded) log.write(`[battuta] ${e.message}\n`); done(null, e.message); });
    // 'exit', not 'close': a daemon left behind with our pipes must not keep the run open.
    child.on('exit', (code) => { gone(); setTimeout(() => done(code), 200); });
  });
}

/** What a program left on its standard output, or why it left nothing usable. */
export type OutputRun =
  | { ok: true; text: string }
  | { ok: false; error: 'no-program' | 'failed' | 'timeout' | 'too-big' | 'cancelled'; detail?: string };

/**
 * Runs a program for what it prints (a panel's script source, spec 6): no shell, its arguments as a
 * list, in `cwd`, in its own process group (a tree on Windows) stopped whole past `timeoutMs`, on a
 * cancel or past `maxBytes` of output, by force a little later if anything is left. Its standard
 * output is the answer; the end of its errors says why it failed. Battuta closing stops it too.
 */
export function runForOutput(command: string[], cwd: string, env: Record<string, string | undefined>, o: { timeoutMs: number; maxBytes: number; signal?: AbortSignal }): Promise<OutputRun> {
  const [file, ...args] = command;
  if (!file) return Promise.resolve({ ok: false, error: 'no-program', detail: '' });
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    let size = 0;
    let err = '';
    let stopped: 'timeout' | 'too-big' | 'cancelled' | null = null;
    let finished = false;
    let child: ReturnType<typeof spawn>;
    try {
      child = spawn(file, args, { cwd, env: env as NodeJS.ProcessEnv, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], detached: process.platform !== 'win32' });
    } catch (e) {
      resolve({ ok: false, error: 'failed', detail: (e as Error).message });
      return;
    }
    const pid = child.pid;
    let exited: () => void = () => {};
    if (pid) running.set(pid, new Promise<void>((r) => { exited = r; }));
    const stop = (why: 'timeout' | 'too-big' | 'cancelled') => {
      if (stopped || finished) return;
      stopped = why;
      if (!pid) { child.kill(); return; }
      void endTree(pid, process.platform === 'win32');
      setTimeout(() => void endTree(pid, true), FORCE_AFTER_MS).unref?.();
    };
    const timer = setTimeout(() => stop('timeout'), o.timeoutMs);
    const onAbort = () => stop('cancelled');
    if (o.signal?.aborted) onAbort(); else o.signal?.addEventListener('abort', onAbort);
    const done = (r: OutputRun) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      o.signal?.removeEventListener('abort', onAbort);
      if (pid) running.delete(pid);
      exited();
      resolve(r);
    };
    child.stdout?.on('data', (c: Buffer) => {
      size += c.byteLength;
      if (size > o.maxBytes) { stop('too-big'); return; }
      out.push(c);
    });
    child.stderr?.on('data', (c: Buffer) => { err = (err + c.toString('utf8')).slice(-2000); });
    child.on('error', (e: NodeJS.ErrnoException) => done({ ok: false, error: e.code === 'ENOENT' ? 'no-program' : 'failed', detail: e.code === 'ENOENT' ? file : e.message }));
    // 'close' once its output is read; a child it left behind with the pipes open does not hold it past a moment.
    let closeLater: NodeJS.Timeout | undefined;
    const end = (code: number | null) => {
      clearTimeout(closeLater);
      if (stopped) return done({ ok: false, error: stopped });
      if (code !== 0) return done({ ok: false, error: 'failed', detail: `${code ?? 'signal'}: ${err.trim()}` });
      done({ ok: true, text: Buffer.concat(out).toString('utf8') });
    };
    child.on('exit', (code) => { closeLater = setTimeout(() => end(code), 500); });
    child.on('close', (code) => end(code));
  });
}
