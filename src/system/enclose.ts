import { execFile } from 'node:child_process';
import { access } from 'node:fs/promises';
import { existsSync, realpathSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { dirname, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';

/**
 * «Encerrada», per connector: the process is limited to one folder and, all or nothing, to the
 * network. The core asks the system for it when it starts a local connector itself (macOS
 * `sandbox-exec`, Linux `bwrap`), or asks the launcher for it (contract 6) when there is one. It is
 * not enough that the binary exists: at start a small real run under the same wrapper proves that
 * this system covers it here (a nested `sandbox-exec` that fails, a container without user
 * namespaces, a kernel without the feature). The screen says what each system covers; a system with
 * no cover leaves the setting off and says why.
 */
export type EnclosureKind = 'sandbox-exec' | 'bwrap' | 'launcher';

export interface Enclosure {
  available: boolean;
  kind: EnclosureKind | null;
  /** What it covers here: both restrict reads, writes and network. */
  coverage?: { reads: boolean; writes: boolean; network: boolean };
  /** The temporary folder the child and the profile share (the real path). */
  tmpDir?: string;
  /** Why it is not available here, or what it covers; never a path of the person's. */
  reason?: 'not-covered' | 'nested-sandbox' | 'no-user-namespaces' | 'unsupported-system' | 'failed' | 'extension-old';
  /**
   * The command under the wrapper. `folder` is the only place it may write; `network` is all or
   * nothing, or only one door out: Battuta's proxy for a flow's step, a port on this computer's
   * loopback (macOS) or a socket bound into a network of its own (Linux). `cwd` is where it starts. A test can pass its own wrapper.
   */
  wrap(command: string[], o: WrapOptions): string[];
}

export interface WrapOptions {
  folder?: string;
  network: boolean | { port: number } | { socket: string };
  cwd?: string;
  /** Read after `deny`: what of a denied folder it still needs (its package, Battuta's Python). */
  read?: string[];
  deny?: string[];
  /**
   * `false`: not even the system's common temporary folder is written (a routine's step of code,
   * whose folder is all it has). Connectors keep it.
   */
  sharedTmp?: boolean;
  /**
   * `false`: it starts no process at all (macOS), or none outlives it (Linux, its own process space),
   * so a child that changes its session cannot escape the stop.
   */
  children?: boolean;
}

const BWRAP = existsSync('/usr/bin/bwrap') ? '/usr/bin/bwrap' : 'bwrap';

/** The real folder, for a bind or a profile; a folder that does not exist is left out. */
export async function realFolder(path: string): Promise<string | undefined> {
  return realpath(path).catch(() => null).then((p) => p ?? undefined);
}

const run = promisify(execFile);

/** The system directories a program needs to read to start at all. */
const SYSTEM_READ = ['/System', '/usr', '/bin', '/sbin', '/lib', '/lib64', '/etc', '/Library', '/private/etc', '/private/var/db/dyld', '/dev', '/opt/homebrew', '/usr/local'];

const escapeSandbox = (p: string): string => p.replace(/\\/g, '\\\\').replace(/"/g, '\\"');

function sandboxProfile(o: WrapOptions, exec?: string): string {
  // A real allow list, not `/`: the system's own files, the connector's folder and cwd, and then —
  // after the data folder and anything else denied — its package and its Node. Metadata is allowed
  // so a program can see that a path exists; its contents are not.
  const before = [...new Set([...(o.folder ? [o.folder] : []), ...(o.cwd ? [o.cwd] : []), ...SYSTEM_READ])];
  const after = [...new Set(o.read ?? [])];
  const write = [...(o.folder ? [o.folder] : []), ...(o.sharedTmp === false ? [] : [realpathSync(tmpdir())])];
  return [
    '(version 1)',
    '(deny default)',
    // Without children it may only become the program it was started as: no fork, no other program.
    o.children === false && exec ? `(allow process-exec (literal "${escapeSandbox(exec)}"))` : '(allow process*)',
    '(allow sysctl-read)',
    '(allow file-read-metadata)',
    '(allow file-read* (literal "/"))',
    '(allow file-read* ' + before.map((p) => `(subpath "${escapeSandbox(p)}")`).join(' ') + ')',
    ...(o.deny ?? []).map((p) => `(deny file-read* (subpath "${escapeSandbox(p)}"))`),
    ...(after.length ? ['(allow file-read* ' + after.map((p) => `(subpath "${escapeSandbox(p)}")`).join(' ') + ')'] : []),
    '(allow file-write* ' + write.map((p) => `(subpath "${escapeSandbox(p)}")`).join(' ') + ')',
    ...(o.deny ?? []).map((p) => `(deny file-write* (subpath "${escapeSandbox(p)}"))`),
    ...(o.network === true ? ['(allow network*)'] : []),
    ...(typeof o.network === 'object' && 'port' in o.network ? [`(allow network-outbound (remote ip "localhost:${o.network.port}"))`] : []),
    ...(typeof o.network === 'object' && 'socket' in o.network ? [`(allow network-outbound (literal "${escapeSandbox(o.network.socket)}"))`] : []),
  ].join('\n');
}

const available = async (file: string): Promise<boolean> => access(file).then(() => true, () => false);

/** A small real run under the wrapper, with the same command shape as a connector, not a version look. */
async function probeMac(): Promise<{ ok: true } | { ok: false; reason: Enclosure['reason'] }> {
  if (!(await available('/usr/bin/sandbox-exec'))) return { ok: false, reason: 'not-covered' };
  try {
    const node = process.execPath;
    await run('/usr/bin/sandbox-exec', ['-p', sandboxProfile({ network: false, read: [dirname(node)] }), node, '-e', 'process.exit(0)'], { timeout: 5000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C', TMPDIR: realpathSync(tmpdir()) } });
    return { ok: true };
  } catch (e) {
    const code = (e as { code?: number | string }).code;
    // `sandbox-exec` inside a sandbox usually answers with a permission error before the program.
    const stderr = (e as { stderr?: string }).stderr ?? '';
    return { ok: false, reason: code === 65 || code === 71 || /sandbox_apply/.test(stderr) ? 'nested-sandbox' : 'failed' };
  }
}

async function probeLinux(): Promise<{ ok: true } | { ok: false; reason: Enclosure['reason'] }> {
  let bin = 'bwrap';
  try { await run(bin, ['--version'], { timeout: 3000 }); } catch {
    if (!(await available('/usr/bin/bwrap'))) return { ok: false, reason: 'not-covered' };
    bin = '/usr/bin/bwrap';
  }
  try {
    const probe = bwrapWrap(['/bin/true'], { network: false });
    await run(probe[0]!, probe.slice(1), { timeout: 5000, env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } });
    return { ok: true };
  } catch (e) {
    const text = `${(e as Error).message} ${(e as { stderr?: string }).stderr ?? ''}`;
    return { ok: false, reason: /namespace|user namespaces|Operation not permitted/i.test(text) ? 'no-user-namespaces' : 'failed' };
  }
}

/** What this computer covers today, checked with a real run. */
export async function detectEnclosure(platform: NodeJS.Platform = process.platform): Promise<Enclosure> {
  if (platform === 'darwin') {
    const p = await probeMac();
    if (p.ok) return { available: true, kind: 'sandbox-exec', coverage: { reads: true, writes: true, network: true }, tmpDir: realpathSync(tmpdir()), wrap: sandboxWrap };
    return { available: false, kind: 'sandbox-exec', reason: p.reason, wrap: () => [] };
  }
  if (platform === 'linux') {
    const p = await probeLinux();
    if (p.ok) return { available: true, kind: 'bwrap', coverage: { reads: true, writes: true, network: true }, tmpDir: realpathSync(tmpdir()), wrap: bwrapWrap };
    return { available: false, kind: 'bwrap', reason: p.reason, wrap: () => [] };
  }
  return { available: false, kind: null, reason: 'unsupported-system', wrap: () => [] };
}

function sandboxWrap(command: string[], o: WrapOptions): string[] {
  // The rule names the program by its real path, which is what the system checks.
  const exec = command[0] ? (() => { try { return realpathSync(command[0]!); } catch { return command[0]!; } })() : undefined;
  return ['/usr/bin/sandbox-exec', '-p', sandboxProfile(o, exec), ...command];
}

function bwrapWrap(command: string[], o: WrapOptions): string[] {
  // Its own process space always: when the program ends, whatever it started ends with it.
  const args = ['--unshare-all', ...(o.network === true ? ['--share-net'] : []), '--die-with-parent', '--new-session', '--proc', '/proc', '--dev', '/dev', ...(o.sharedTmp === false ? [] : ['--tmpfs', '/tmp'])];
  // The system's own directories, read only; a user-installed Node and the connector's package too.
  const read = [...SYSTEM_READ, ...(o.read ?? []), ...(o.cwd ? [o.cwd] : [])];
  for (const p of [...new Set(read)]) if (p !== '/dev' && p !== '/proc' && p !== '/tmp' && existsSync(p)) args.push('--ro-bind', p, p);
  if (o.folder) args.push('--bind', o.folder, o.folder);
  // Its one door out, in a network of its own: the proxy's socket (connecting to it is not writing a file).
  if (typeof o.network === 'object' && 'socket' in o.network) args.push('--ro-bind', o.network.socket, o.network.socket);
  // A denied path inside the bound folder (the data folder) is hidden, not just unreadable.
  for (const p of o.deny ?? []) if (o.folder && (p === o.folder || p.startsWith(`${o.folder}${sep}`)) && existsSync(p)) args.push('--tmpfs', p);
  if (o.cwd) args.push('--chdir', o.cwd);
  // No temporary folder of its own either: the rest of its root is read-only, only its folder is written;
  // also /dev, whose shm/ would take files in memory out of its folder's count (its devices still work).
  if (o.sharedTmp === false) args.push('--remount-ro', '/dev', '--remount-ro', '/');
  return [BWRAP, ...args, '--', ...command];
}

/** For a `Connectors` built without a detection (tests): no enclosure, and it says why. */
export const NO_ENCLOSURE: Enclosure = { available: false, kind: null, reason: 'not-covered', coverage: { reads: false, writes: false, network: false }, tmpDir: undefined, wrap: () => [] };
