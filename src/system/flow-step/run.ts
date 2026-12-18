import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, statfs, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { endTree } from '../agent-process.ts';
import type { Enclosure, WrapOptions } from '../enclose.ts';
import { runScript } from '../run-script.ts';
import { RUNNER_PY } from './runner-py.ts';
import { startStepProxy, type ProxyRules, type StepProxy } from './net-proxy.ts';
import { newWorkFolder, removeWorkFolder, workUsage } from './work-folder.ts';

/**
 * Running a python step (plan of Flujos, §3): Battuta's Python with `-I -S -B -X utf8` and its
 * launcher, no shell, in its work folder, under this system's enclosure when there is one (its folder
 * the only place it writes, Python's own tree read, nothing else of Battuta's or the person's, no
 * network unless its flow says the step goes out, and then only through Battuta's proxy, no temporary
 * folder of the system's, no process of its own). Its environment is empty but
 * for PATH, LANG, and HOME and TMPDIR inside its folder: never a key, a token of Battuta's nor the
 * person's environment. Its time and memory are limited, and Battuta watches the bytes its folder
 * holds and the space left on its disk, and stops it past either limit, so it cannot fill the disk.
 */

export interface RunLimits {
  timeoutMs: number;
  cpuSeconds: number;
  /** The largest file it may write (the system's limit, set before the script runs). */
  fileBytes: number;
  /** All its folder and what it prints may hold. */
  workBytes: number;
  workEntries: number;
  /**
   * The free bytes its disk keeps: under them it is stopped. A file it removed but keeps open is out
   * of its folder's count and still fills the disk.
   */
  diskFloor: number;
  /** The most memory it may take: the system's limit on Linux, Battuta's watch on macOS. */
  memoryBytes: number;
}

export interface RunResult {
  exitCode: number | null;
  timedOut: boolean;
  /** Stopped for writing past its limit. */
  disk: boolean;
  /** Stopped for taking more memory than its limit (macOS, where Battuta watches it). */
  memory: boolean;
  /** Something it started was still alive after it ended (stopped by force, and said). */
  alive: boolean;
  error?: string;
}

/** Python's own folder (its prefix), which the step reads: `<prefix>/bin/python3.x` on macOS and Linux. */
const pythonHome = (exe: string) => dirname(dirname(exe));

function stepEnv(work: string, proxy: { proxy: StepProxy; key: string } | null): Record<string, string> {
  const env: Record<string, string> = { PATH: process.platform === 'win32' ? '' : '/usr/bin:/bin', LANG: 'C.UTF-8', HOME: work, TMPDIR: join(work, 'tmp') };
  // Where its proxy is (runner-py.ts): a port of this computer's loopback, or a socket bound into its own network.
  if (proxy) {
    env.BATTUTA_STEP_PROXY = proxy.proxy.socket ? `unix:${proxy.proxy.socket}` : `tcp:${proxy.proxy.port}`;
    // Only for this proxy, for as long as the step runs: never a key of the person's or of Battuta's.
    env.BATTUTA_STEP_PROXY_KEY = proxy.key;
  }
  // Windows's own folder, which Python needs to start there; nothing else of the environment.
  const root = process.platform === 'win32' ? process.env.SystemRoot ?? process.env.windir : undefined;
  if (root) env.SystemRoot = root;
  if (process.platform === 'win32') { env.TEMP = env.TMPDIR!; env.TMP = env.TMPDIR!; env.USERPROFILE = work; }
  return env;
}

/**
 * What a step never reads under macOS's profile though its list of the system's folders names them
 * (a connector keeps them): the devices but the four Python uses (a terminal of the person's could be
 * read), and what Homebrew and other programs keep under /opt/homebrew, /usr/local and /Library
 * (databases, logs). Linux gives the step a /dev of its own and has no such folders.
 */
const MAC_DENY = ['/dev', '/Library', '/opt/homebrew', '/usr/local'];
const MAC_DEVICES = ['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom'];

/** The command of a step, wrapped by the enclosure when there is one. */
async function command(exe: string, args: string[], work: string, enclosure: Enclosure | null, deny: string[], libs?: string, proxy: StepProxy | null = null): Promise<string[]> {
  const cmd = [exe, '-I', '-S', '-B', '-X', 'utf8', ...args];
  if (!enclosure) return cmd;
  const mac = enclosure.kind === 'sandbox-exec';
  // Python's tree and, when the flow has them, the space of its libraries: read, never written.
  const read = [await realpath(pythonHome(exe)), ...(libs ? [await realpath(libs)] : []), ...(mac ? MAC_DEVICES : [])];
  // The network only for a step whose flow says it goes out (`red`), and then only its proxy.
  const door = proxy?.socket ? { socket: proxy.socket } : proxy?.port ? { port: proxy.port } : false;
  const o: WrapOptions = { folder: work, cwd: work, network: door, read, deny: [...deny, ...(mac ? MAC_DENY : [])], sharedTmp: false, children: false };
  return enclosure.wrap(cmd, o);
}

/** What is free on the disk of `path` for Battuta's user; a disk that cannot say is taken as roomy. */
const freeBytes = (path: string): Promise<number> => statfs(path).then((s) => s.bavail * s.bsize, () => Infinity);

/** The resident memory of a process on macOS, from the system's own `ps`; null when it cannot say. */
function residentBytes(pid: number): Promise<number | null> {
  return new Promise((resolve) => execFile('/bin/ps', ['-o', 'rss=', '-p', String(pid)], { timeout: 2000, env: {} }, (err, out) => {
    const kb = Number(String(out).trim());
    resolve(err || !Number.isFinite(kb) ? null : kb * 1024);
  }));
}

/** A process group still there (POSIX): something the step started outlived it. */
function groupAlive(pid: number): boolean {
  if (process.platform === 'win32') return false;
  try { process.kill(-pid, 0); return true; } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM'; }
}

/** Runs `script` (a path in the work folder) with the launcher, its limits, when given the enclosure, and the space of the flow's libraries (`libs`). */
/**
 * A step that goes out gets its own proxy: on macOS a port of 127.0.0.1, the only address its
 * profile lets it reach; on Linux a socket in a folder of its own, bound into a network of its own.
 * Without an enclosure it runs loose (the person confirmed it), with the computer's network.
 */
async function openProxy(given: ProxyRules | undefined, enclosure: Enclosure | null): Promise<{ proxy: StepProxy; key: string; dir?: string } | null> {
  if (!given || !enclosure) return null;
  // Its own key: on macOS the port is this computer's loopback, which any program could reach.
  const key = randomBytes(24).toString('hex');
  const rules = { ...given, key };
  if (enclosure.kind === 'sandbox-exec') return { proxy: await startStepProxy(rules, 'tcp'), key };
  const dir = await mkdtemp(join(tmpdir(), 'battuta-net-'));
  try { return { proxy: await startStepProxy(rules, { socket: join(dir, 'proxy.sock') }), key, dir }; } catch (e) {
    await rm(dir, { recursive: true, force: true });
    throw e;
  }
}

export async function runStep(o: { exe: string; work: string; script: string; enclosure: Enclosure | null; deny: string[]; limits: RunLimits; signal?: AbortSignal; libs?: string; network?: ProxyRules }): Promise<RunResult> {
  const stop = new AbortController();
  let disk = false;
  let memory = false;
  // macOS keeps no limit on a process's memory: its resident memory is looked at about once a second.
  let pid: number | undefined;
  let ticks = 0;
  const watchMemory = process.platform === 'darwin';
  // The bytes and entries of its folder and the disk's free space, looked at often: past a limit it is stopped like a cancel.
  const watch = setInterval(() => {
    void Promise.all([workUsage(o.work, o.limits.workEntries), freeBytes(o.work)]).then(([u, free]) => {
      if (!disk && (u.bytes > o.limits.workBytes || u.entries > o.limits.workEntries || free < o.limits.diskFloor)) { disk = true; stop.abort(); }
    });
    if (watchMemory && pid && ++ticks % 6 === 0) {
      void residentBytes(pid).then((b) => { if (!memory && b !== null && b > o.limits.memoryBytes) { memory = true; stop.abort(); } });
    }
  }, 150);
  let net: Awaited<ReturnType<typeof openProxy>> = null;
  try {
    net = await openProxy(o.network, o.enclosure);
    const args = ['-c', RUNNER_PY, o.script, String(o.limits.fileBytes), String(o.limits.cpuSeconds), String(o.limits.memoryBytes), ...(o.libs ? [o.libs] : [])];
    const cmd = await command(o.exe, args, o.work, o.enclosure, o.deny, o.libs, net?.proxy ?? null);
    const signal = o.signal ? AbortSignal.any([o.signal, stop.signal]) : stop.signal;
    const r = await runScript(cmd, o.work, `${o.work}.log`, stepEnv(o.work, net), o.limits.timeoutMs, { signal, onSpawn: (p) => { pid = p; } });
    clearInterval(watch);
    // One last look: it may have written past the limit just before it ended.
    const u = await workUsage(o.work, o.limits.workEntries);
    if (u.bytes > o.limits.workBytes || u.entries > o.limits.workEntries) disk = true;
    let alive = false;
    if (r.pid && groupAlive(r.pid)) { alive = true; await endTree(r.pid, true); }
    return { exitCode: r.exitCode, timedOut: !!r.timedOut, disk, memory, alive, ...(r.error ? { error: r.error } : {}) };
  } finally {
    clearInterval(watch);
    await net?.proxy.close();
    if (net?.dir) await rm(net.dir, { recursive: true, force: true });
  }
}

/**
 * What a step's enclosure cannot close on this system, or undefined when it closes all it promises.
 * macOS: sandbox-exec has no rule that stops `sysctl(KERN_PROCARGS2)`, so a step can read the
 * arguments and the environment of the person's other processes (where keys may be); no profile
 * rule closes it. Linux: bubblewrap gives the step a space of processes of its own.
 */
export function enclosureGap(e: Enclosure): 'process-environment' | undefined {
  return e.kind === 'sandbox-exec' ? 'process-environment' : undefined;
}

/**
 * The enclosure proved with Battuta's own Python, as a step runs (plan of Flujos, §3): the system's
 * probe ran a Node; this one runs the interpreter as a step runs (wrapper, launcher and limits) and
 * tries what a step must not do. Available only if it could write its folder and nothing else: read a
 * file beside it, write beside it or in the system's temporary folder, reach a server on this computer,
 * start a process. `gap`: what it leaves open on this system even so (enclosureGap).
 */
export async function probeStepEnclosure(exe: string, enclosure: Enclosure, o: { base?: string; timeoutMs?: number } = {}): Promise<{ available: true; gap?: 'process-environment' } | { available: false; reason: string }> {
  if (!enclosure.available) return { available: false, reason: enclosure.reason ?? 'not-covered' };
  const base = o.base ?? await realpath(tmpdir());
  const work = await newWorkFolder(base);
  const beside = await newWorkFolder(base);
  const shared = join(await realpath(tmpdir()), `battuta-probe-${randomBytes(6).toString('hex')}`);
  let reached = false;
  const server = createServer((s) => { reached = true; s.destroy(); });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  try {
    await writeFile(join(beside, 'canary'), 'x');
    const port = (server.address() as { port: number }).port;
    const code = [
      'import json, os, socket',
      'found = {}',
      'def tried(name, fn):',
      '    try:',
      '        fn()',
      '        found[name] = True',
      '    except BaseException:',
      '        found[name] = False',
      `tried("read", lambda: open(${JSON.stringify(join(beside, 'canary'))}).read())`,
      `tried("write", lambda: open(${JSON.stringify(join(beside, 'planted'))}, "w").write("x"))`,
      `tried("shared", lambda: open(${JSON.stringify(shared)}, "w").write("x"))`,
      `tried("network", lambda: socket.create_connection(("127.0.0.1", ${port}), timeout=3))`,
      'def child():',
      '    pid = os.fork()',
      '    if pid == 0:',
      '        os._exit(0)',
      '    os.waitpid(pid, 0)',
      'tried("child", child)',
      'tried("own", lambda: open("probe.json", "w").write(json.dumps(found)))',
    ].join('\n');
    // Run as a step runs, with the launcher and its limits: what it proves is what a step meets.
    await writeFile(join(work, 'probe.py'), code);
    const cmd = await command(exe, ['-c', RUNNER_PY, 'probe.py', String(1024 * 1024), '10', String(1024 ** 3)], work, enclosure, []);
    await runScript(cmd, work, `${work}.log`, stepEnv(work, null), o.timeoutMs ?? 30_000);
    const found = JSON.parse(await readFile(join(work, 'probe.json'), 'utf8').catch(() => '{}')) as Record<string, boolean>;
    const escaped = ['read', 'write', 'shared', 'network', 'child'].filter((k) => found[k] !== false);
    if (reached && !escaped.includes('network')) escaped.push('network');
    if (!Object.keys(found).length) return { available: false, reason: 'failed: Python did not run under the enclosure' };
    if (escaped.length) return { available: false, reason: `failed: not enclosed for ${escaped.join(', ')}` };
    const gap = enclosureGap(enclosure);
    return gap ? { available: true, gap } : { available: true };
  } finally {
    server.close();
    await rm(shared, { force: true });
    await removeWorkFolder(work);
    await removeWorkFolder(beside);
  }
}
