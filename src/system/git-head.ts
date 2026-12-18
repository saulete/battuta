import { execFile, spawn } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { devNull, tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { withoutSecrets } from './exec.ts';
import { gitBinary } from './git-bin.ts';
import { resolvePaths } from './paths.ts';

/**
 * The version of a file as the last commit has it («Cambios» in images), read from the
 * folder's own repository without ever running anything of the repository's:
 *
 * - The blob is found with `ls-tree` and read with plain `cat-file blob`, never with `--filters` or
 *   `--textconv` and never through `HEAD:<path>`, so no filter, textconv or diff driver of a
 *   .gitattributes applies, and no path syntax can name something else.
 * - Paths are literal (`--literal-pathspecs` and GIT_LITERAL_PATHSPECS): `:(glob)…`, `*` or `?` match
 *   only a file of that very name.
 * - Every call goes with its own config on the command line (it wins over the repository's): hooks
 *   point nowhere, no fsmonitor, no attributes or excludes files, no ssh, askpass or credential
 *   helper, no network protocol, no external diff, no pager. The system and global config are not
 *   read (but for one key, below), every GIT_* variable of Battuta's own environment is dropped
 *   (GIT_DIR, GIT_CONFIG_*, GIT_EXTERNAL_DIFF…), replace objects are off and a partial clone never
 *   fetches what it lacks.
 * - The one key read from the person's own config is `safe.directory` (system and global, as
 *   Control de versiones reads them, git-ops.ts): a repository owned by another user that they
 *   trust there is trusted here too, and nothing else of that config applies.
 *
 * The repository is the one git finds from the folder, as for git/status: a `.git` file or an
 * `objects/info/alternates` made by hand can point at another repository of the same machine, which
 * the person could read anyway.
 *
 * The checks on the path (inside the folder, forbidden places, secret names, the closed list of
 * types) are the caller's (Files.viewHead), before any of this runs.
 */

/** What the repository's HEAD holds at one path: a plain file's blob. */
export interface HeadEntry { mode: string; id: string }
export type HeadRefusal = 'not-a-repo' | 'not-in-head' | 'not-a-file';
/** git has the entry but cannot give its bytes (a partial clone without them, a damaged object). */
export const UNAVAILABLE = 'unavailable';
/** Each git call's arguments, for the tests (what ran, and what never did). */
export type GitTrace = (args: string[]) => void;

const gitBin = () => gitBinary();

/**
 * Where git is told to find nothing to read (hooks, XDG config, global config, attributes and
 * excludes). On macOS and Linux that is `os.devNull`, as it always was: nothing of anyone's can be
 * planted in it. Windows cannot read `\\.\nul` as a config file (`fatal: unable to access '\\.\nul'`),
 * so there it is one folder inside Battuta's data folder (only this account can write it, by the
 * ACL of that folder) with one empty file, `empty`. Before every use the folder is checked: it is a
 * folder, not a link, it holds nothing but `empty`, and `empty` is a plain empty file; anything else
 * is removed and made again. That keeps a file planted there from becoming git's configuration or
 * its hooks.
 */
export function gitNowhere(): { dir: string; file: string } {
  if (process.platform !== 'win32') return { dir: devNull, file: devNull };
  const dir = join(resolvePaths().battutaHome, '.git-nowhere');
  const file = join(dir, 'empty');
  const sound = (): boolean => {
    try {
      const st = lstatSync(dir);
      if (!st.isDirectory() || st.isSymbolicLink()) return false;
      const names = readdirSync(dir);
      if (names.length !== 1 || names[0] !== 'empty') return false;
      const f = lstatSync(file);
      return f.isFile() && !f.isSymbolicLink() && f.size === 0;
    } catch { return false; }
  };
  if (!sound()) {
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    writeFileSync(file, '', { mode: 0o600 });
  }
  return { dir, file };
}

const settings = (): [string, string][] => [
  ['core.hooksPath', gitNowhere().dir], ['core.fsmonitor', 'false'], ['core.attributesFile', gitNowhere().file], ['core.excludesFile', gitNowhere().file],
  ['core.sshCommand', 'false'], ['core.askPass', ''], ['credential.helper', ''], ['protocol.allow', 'never'],
  ['protocol.ext.allow', 'never'], ['submodule.recurse', 'false'],
  ['diff.external', ''], ['core.pager', 'cat'], ['core.untrackedCache', 'false'], ['gc.auto', '0'], ['maintenance.auto', 'false'],
  // A read never verifies a signature: a signed commit behind refs/stash or a ref listed by `log`
  // would otherwise run the repository's gpg.program.
  ['log.showSignature', 'false'], ['gpg.program', 'false'],
];

function childEnv(): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(withoutSecrets())) if (!/^GIT_/i.test(k)) out[k] = v;
  return Object.assign(out, {
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: gitNowhere().file, GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', GIT_PROTOCOL_FROM_USER: '0', GIT_LITERAL_PATHSPECS: '1',
    // Where git looks for its config, attributes and ignore files by default: nowhere.
    XDG_CONFIG_HOME: gitNowhere().dir,
  });
}

/**
 * The values of `safe.directory` in the system and global config, in that order (an empty one
 * resets the list, as in git), read with the environment Control de versiones runs git with and
 * with their includes (off by default once a scope is named). From the temporary folder, so no
 * `includeIf "gitdir:"` can match a repository. The system file is skipped when
 * GIT_CONFIG_NOSYSTEM says so, as git then skips it. Never any other key. Exported for the tests.
 */
export async function readSafeDirectories(env: Record<string, string | undefined> = process.env): Promise<string[]> {
  const g = await gitBin();
  if (!g) return [];
  const e: NodeJS.ProcessEnv = { ...withoutSecrets(env), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete e[k];
  const one = (scope: string) => new Promise<string[]>((done) => {
    execFile(g, ['config', scope, '--includes', '--get-all', '-z', 'safe.directory'], { cwd: tmpdir(), env: e, timeout: 10_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, out) => {
      done(err ? [] : String(out).split('\0').slice(0, -1));
    });
  });
  const noSystem = !!env.GIT_CONFIG_NOSYSTEM && !/^(0|false|no|off)$/i.test(env.GIT_CONFIG_NOSYSTEM.trim());
  return [...(noSystem ? [] : await one('--system')), ...(await one('--global'))];
}
/** The keys of a network call that are the person's own (their config, never the folder's). */
// `git config --get-regexp` prints section and key in lower case (`core.sshcommand`); the subsection
// (`credential.https://host.helper`, `url.<base>.insteadof`) keeps its case and is matched by `.*`.
const NETWORK_KEYS = /^(credential\..*|core\.(sshcommand|askpass)|http\..*|url\..*\.insteadof)$/;

/**
 * What a network call of the person's needs from their own config — credential helpers, the ssh
 * command and askpass, http settings, url.<base>.insteadOf — from the system and global scopes, in
 * that order, with their includes, as `safe.directory` is read. Never the folder's config: a
 * `credential.helper` or `core.sshCommand` written there is a program a folder could name, and a
 * fetch also runs on read-only scopes. Applied after Battuta's own reset
 * (`credential.helper=`, `core.sshCommand=false`, `core.askPass=`), so a user's helper and ssh come
 * back and the folder's stay out.
 */
export async function readNetworkConfig(env: Record<string, string | undefined> = process.env): Promise<[string, string][]> {
  const g = await gitBin();
  if (!g) return [];
  const e: NodeJS.ProcessEnv = { ...withoutSecrets(env), GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0' };
  for (const k of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE', 'GIT_OBJECT_DIRECTORY', 'GIT_ALTERNATE_OBJECT_DIRECTORIES', 'GIT_COMMON_DIR', 'GIT_NAMESPACE', 'GIT_PREFIX']) delete e[k];
  const one = (scope: string) => new Promise<[string, string][]>((done) => {
    execFile(g, ['config', scope, '--includes', '-z', '--get-regexp', NETWORK_KEYS.source], { cwd: tmpdir(), env: e, timeout: 10_000, windowsHide: true, maxBuffer: 1024 * 1024 }, (err, out) => {
      // Exit 1 is «no such key»; anything else is not a helper to guess at.
      if (err && (err as { code?: unknown }).code !== 1) { done([]); return; }
      const entries: [string, string][] = [];
      for (const entry of String(out).split('\0').filter(Boolean)) {
        const nl = entry.indexOf('\n');
        if (nl > 0) entries.push([entry.slice(0, nl), entry.slice(nl + 1)]);
      }
      done(entries);
    });
  });
  const noSystem = !!env.GIT_CONFIG_NOSYSTEM && !/^(0|false|no|off)$/i.test(env.GIT_CONFIG_NOSYSTEM.trim());
  const hasGlobal = !!(env.HOME ?? env.USERPROFILE ?? env.GIT_CONFIG_GLOBAL);
  return [...(noSystem ? [] : await one('--system')), ...(hasGlobal ? await one('--global') : [])];
}

let safe: Promise<string[]> | null = null;
/** Read once, and again when git refuses a folder (headEntry): one added since Battuta started counts. */
export const safeDirectories = () => (safe ??= readSafeDirectories());
async function rereadSafeDirectories(): Promise<{ before: string[]; now: string[] }> {
  const before = await safeDirectories();
  safe = readSafeDirectories();
  return { before, now: await safe };
}

/**
 * After git refused a folder: reads `safe.directory` again and says whether it changed (one trusted
 * since Battuta read it), so the caller asks git once more, as headEntry does.
 */
export async function safeDirectoriesChanged(): Promise<boolean> {
  const { before, now } = await rereadSafeDirectories();
  return before.join('\0') !== now.join('\0');
}

/**
 * A list of settings as git's own environment (GIT_CONFIG_COUNT, GIT_CONFIG_KEY_n,
 * GIT_CONFIG_VALUE_n): as if passed with `-c`, but with the key whole. `-c` splits at the first
 * «=», so a filter named «a=b» (git's own subsection syntax) would neutralise another key.
 * And the values stay out of the process list.
 */
export function configEnv(entries: [string, string][]): Record<string, string> {
  const out: Record<string, string> = {};
  if (!entries.length) return out;
  out.GIT_CONFIG_COUNT = String(entries.length);
  entries.forEach(([k, v], i) => { out[`GIT_CONFIG_KEY_${i}`] = k; out[`GIT_CONFIG_VALUE_${i}`] = v; });
  return out;
}

/** The entries of an environment built with `configEnv` (an empty list when it has none or is broken). */
export function entriesOf(env: Record<string, string | undefined>): [string, string][] {
  const n = Number(env.GIT_CONFIG_COUNT);
  if (!Number.isInteger(n) || n < 0) return [];
  return Array.from({ length: n }, (_, i) => [env[`GIT_CONFIG_KEY_${i}`] ?? '', env[`GIT_CONFIG_VALUE_${i}`] ?? '']);
}

/**
 * Every call's arguments: literal paths, the folder and what the caller asked. Battuta's config and
 * the trusted `safe.directory` values travel in the environment (configEnv), not here.
 */
export const argsFor = (cwd: string, args: string[], literal = true) => [
  '--no-replace-objects', ...(literal ? ['--literal-pathspecs'] : []), '-C', cwd, ...args,
];

/** A short call whose whole output is small (ls-tree of one path, a size): at most `max` bytes. */
function small(cwd: string, args: string[], trace: GitTrace | undefined, max = 64 * 1024): Promise<{ code: number | null; out: Buffer; err: string }> {
  return capped(cwd, args, { trace, max, timeoutMs: 20_000 });
}

/**
 * A read-only call of another part of Battuta with this file's hardening (the files «Buscar en el
 * proyecto» looks in): Battuta's config on the command line, no system or global config
 * (but `safe.directory`), no GIT_* of Battuta's environment, literal paths, no hooks, no fsmonitor,
 * no attributes file, no network. `config`: settings that win over Battuta's, only for a file git
 * reads as text (the person's global excludes file). Its whole output, up to `max` bytes; past it,
 * or past `timeoutMs`, git is stopped and `code` is null.
 */
export function hardenedGit(cwd: string, args: string[], o: { max: number; timeoutMs: number; config?: [string, string][]; trace?: GitTrace; literal?: boolean; /** What git reads on its standard input (`patch-id`). */ input?: Buffer; /** A network call of the person's: file, ssh, http(s) and git:// allowed; ext stays off; their own transports and helpers apply. */ network?: boolean; /** Several people: their own config entries; the global credentials and ssh are not read. */ personConfig?: [string, string][]; /** Several people: their gh config, for a credential helper that calls it. */ personGhDir?: string }): Promise<{ code: number | null; out: Buffer; err: string }> {
  return capped(cwd, args, o);
}

async function capped(cwd: string, args: string[], o: { max: number; timeoutMs: number; config?: [string, string][]; trace?: GitTrace | undefined; input?: Buffer; literal?: boolean; network?: boolean; personConfig?: [string, string][]; personGhDir?: string }): Promise<{ code: number | null; out: Buffer; err: string }> {
  const { max, trace } = o;
  const g = await gitBin();
  if (!g) return { code: null, out: Buffer.alloc(0), err: '' };
  trace?.(args);
  const trusted = await safeDirectories();
  const literal = o.literal ?? true;
  const network = !!o.network;
  // Several people: their own config, never the process's global credentials or ssh.
  const own = network && !o.personConfig ? await readNetworkConfig() : [];
  const env = { ...childEnv(), ...configEnv([...settings(), ...(o.config ?? []), ...trusted.map((v): [string, string] => ['safe.directory', v]), ...own, ...(o.personConfig ?? [])]) };
  if (o.personConfig) for (const k of ['SSH_AUTH_SOCK', 'SSH_ASKPASS', 'GIT_ASKPASS', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) delete env[k];
  if (o.personGhDir) env.GH_CONFIG_DIR = o.personGhDir;
  if (!literal) delete env.GIT_LITERAL_PATHSPECS;
  // A read reaches no network at all; a fetch, pull or push of the person's reaches their remote,
  // with their own transports: the ssh command and askpass of their environment, and a
  // non-interactive ssh when they name none.
  if (network) {
    env.GIT_ALLOW_PROTOCOL = 'file:ssh:http:https:git';
    // git's words in English, whatever the person's language: the usual reasons a fetch, pull or push
    // fails are told apart from them (git-errors.ts) and said in the page's own words.
    env.LC_ALL = 'C';
    delete env.LANGUAGE;
    // A git:// remote through a core.gitProxy the folder names would run its program: set (even
    // empty), this variable wins over every core.gitProxy, and empty means no proxy.
    env.GIT_PROXY_COMMAND = '';
    if (o.personConfig) {
      // The person's config carries their credential helper and core.sshCommand; no GIT_SSH_COMMAND
      // or GIT_ASKPASS of the administrator's, and no agent.
    } else {
      if (process.env.GIT_ASKPASS) env.GIT_ASKPASS = process.env.GIT_ASKPASS;
      // The ssh the person names, in this order: GIT_SSH_COMMAND, their global core.sshCommand, GIT_SSH
      // (a program, quoted as a command); none of them, a non-interactive ssh. Always as
      // GIT_SSH_COMMAND: it is the one thing that wins over every core.sshCommand — the folder's, and
      // Battuta's own `false` that shuts the folder's out (GIT_SSH alone loses to both).
      const ownSsh = own.find(([k]) => k.toLowerCase() === 'core.sshcommand')?.[1];
      const quoted = (p: string) => `'${p.replace(/'/g, "'\\''")}'`;
      if (process.env.GIT_SSH_COMMAND) env.GIT_SSH_COMMAND = process.env.GIT_SSH_COMMAND;
      else if (ownSsh) env.GIT_SSH_COMMAND = ownSsh;
      else if (process.env.GIT_SSH) env.GIT_SSH_COMMAND = quoted(process.env.GIT_SSH);
      else env.GIT_SSH_COMMAND = 'ssh -o BatchMode=yes';
    }
  }
  return new Promise((done) => {
    const child = spawn(g, argsFor(cwd, args, literal), { env, stdio: [o.input ? 'pipe' : 'ignore', 'pipe', 'pipe'], windowsHide: true, timeout: o.timeoutMs, killSignal: 'SIGKILL' });
    if (o.input) { child.stdin!.on('error', () => {}); child.stdin!.end(o.input); }
    const parts: Buffer[] = [];
    const errParts: Buffer[] = [];
    let n = 0;
    let errN = 0;
    child.stdout!.on('data', (c: Buffer) => {
      n += c.length;
      if (n > max) { child.kill('SIGKILL'); return; }
      parts.push(c);
    });
    // git's own words for whoever shows them (the panel's toast), bounded.
    child.stderr!.on('data', (c: Buffer) => {
      errN += c.length;
      if (errN <= 8192) errParts.push(c);
    });
    child.once('error', () => done({ code: null, out: Buffer.alloc(0), err: '' }));
    child.once('close', (code, signal) => done({ code: n > max || signal ? null : code, out: Buffer.concat(parts), err: Buffer.concat(errParts).toString('utf8') }));
  });
}

/**
 * Which of `names` (entries of the folder `dir`) git ignores, for the Files tree to paint them grey:
 * one `check-ignore` for the whole folder,
 * with this file's hardening, from `dir` in its own repository. So a tracked file is never
 * «ignored» (as for `ls-files --exclude-standard` in «Buscar en el proyecto»), and what is inside an
 * ignored folder is ignored too. `excludesFile`: the person's global excludes file, read as text
 * (git's default place is off with the global config). Null when git cannot tell (not installed,
 * not a repository, one it does not trust, past `timeoutMs`): the tree then marks nothing.
 * `check-ignore` refuses literal paths, so its paths are read as patterns: a name with glob
 * characters (`[ab].log`) that matches a tracked file is taken as tracked and not painted, the
 * safe side. Each folder follows the rules of the nearest repository, as
 * `git status` from that folder does: a nested or vendored repository has its own.
 */
export async function ignoredNames(dir: string, names: string[], o: { timeoutMs: number; excludesFile?: string | null; trace?: GitTrace }): Promise<Set<string> | null> {
  if (!names.length) return new Set();
  // «./» first: a name starting with «:» is never pathspec magic (git echoes the path as asked).
  const input = Buffer.from(names.map((n) => `./${n}\0`).join(''));
  const r = await capped(dir, ['check-ignore', '-z', '--stdin'], {
    max: input.length + 1024, timeoutMs: o.timeoutMs, input, literal: false, trace: o.trace,
    ...(o.excludesFile ? { config: [['core.excludesFile', o.excludesFile]] as [string, string][] } : {}),
  });
  // 1: none of them is ignored.
  if (r.code === 1) return new Set();
  if (r.code !== 0) return null;
  // Each answer is one of the names asked, also when a Mac's git gives it composed (`año`) and the
  // disk has it decomposed.
  const asked = new Map(names.map((n) => [n.normalize('NFC'), n]));
  const out = new Set<string>();
  for (const x of r.out.toString('utf8').split('\0')) {
    const name = x.startsWith('./') ? asked.get(x.slice(2).normalize('NFC')) : undefined;
    if (name !== undefined) out.add(name);
  }
  return out;
}

const OID = /^([0-9a-f]{40}|[0-9a-f]{64})$/;

/**
 * The entry of `rel` (relative to `cwd`, as Files has it) in HEAD's tree. Exactly one entry, with
 * exactly that path, and only a plain file (100644 or 100755): a link (120000), a submodule
 * (160000) or a folder is refused.
 */
export async function headEntry(cwd: string, rel: string, trace?: GitTrace): Promise<HeadEntry | HeadRefusal> {
  const list = () => small(cwd, ['ls-tree', '-z', 'HEAD', '--', rel], trace);
  let r = await list();
  if (r.code !== 0) {
    // A repository of another user trusted (safe.directory) since Battuta read the values: read them
    // again, and ask once more if they changed.
    const { before, now } = await rereadSafeDirectories();
    if (before.join('\0') !== now.join('\0')) r = await list();
  }
  if (r.code !== 0) {
    // Not a repository at all, or one without a first commit (an unborn HEAD).
    const inRepo = await small(cwd, ['rev-parse', '--is-inside-work-tree'], trace);
    return inRepo.code === 0 && inRepo.out.toString().trim() === 'true' ? 'not-in-head' : 'not-a-repo';
  }
  const lines = r.out.toString('latin1').split('\0').filter(Boolean);
  if (lines.length !== 1) return 'not-in-head';
  const line = Buffer.from(lines[0]!, 'latin1');
  const tab = line.indexOf(0x09);
  if (tab < 0) return 'not-in-head';
  const path = line.subarray(tab + 1);
  // Both composed (NFC): a Mac's git gives names composed (core.precomposeUnicode), a request may not be.
  if (path.toString('utf8').normalize('NFC') !== rel.normalize('NFC')) return 'not-in-head';
  const [mode = '', type = '', id = ''] = line.subarray(0, tab).toString('latin1').split(' ');
  if (type !== 'blob' || (mode !== '100644' && mode !== '100755') || !OID.test(id)) return 'not-a-file';
  return { mode, id };
}

/** The size of a blob as git stores it, before reading any of it; null when git cannot say. */
export async function blobSize(cwd: string, id: string, trace?: GitTrace): Promise<number | null> {
  if (!OID.test(id)) return null;
  const r = await small(cwd, ['cat-file', '-s', id], trace);
  const s = r.out.toString().trim();
  return r.code === 0 && /^\d{1,15}$/.test(s) ? Number(s) : null;
}

/** A blob that gave other bytes than its size said: never taken for a whole one. */
export class BlobError extends Error {}

/**
 * The bytes of a blob, `size` of them exactly: its first `headBytes` read before returning (the ones
 * its type is judged by), then the rest as they come. More bytes than `size` stop git at once; fewer
 * end the stream with an error. Whoever receives the stream reads it to the end or destroys it;
 * either way git is gone. And if nobody pulls for `idleMs` (a client that keeps the connection open
 * and stops reading: git would wait on its write forever), the stream is destroyed, which stops git.
 */
export async function openBlob(cwd: string, id: string, size: number, headBytes: number, trace?: GitTrace, o: { idleMs?: number } = {}): Promise<{ head: Buffer; stream: Readable } | null> {
  const g = await gitBin();
  if (!g || !OID.test(id)) return null;
  const args = ['cat-file', 'blob', id];
  trace?.(args);
  // A minute for its first bytes; then only the inactivity limit below.
  const child = spawn(g, argsFor(cwd, args), { env: { ...childEnv(), ...configEnv([...settings(), ...(await safeDirectories()).map((v): [string, string] => ['safe.directory', v])]) }, stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true });
  const slow = setTimeout(() => child.kill('SIGKILL'), 60_000);
  let got = 0;
  let idle: NodeJS.Timeout | undefined;
  const idleMs = o.idleMs ?? 90_000;
  let exit: number | null | undefined;
  const ended = new Promise<void>((done) => child.once('close', (code) => { exit = code; done(); }));
  const counted = new Transform({
    transform(chunk: Buffer, _enc, done) {
      // Each chunk taken re-arms the clock; a consumer that stops pulling stops the chunks.
      clearTimeout(idle);
      idle = setTimeout(() => counted.destroy(new BlobError('idle')), idleMs);
      got += chunk.length;
      if (got > size) { child.kill('SIGKILL'); done(new BlobError('changed')); return; }
      done(null, chunk);
    },
    flush(done) {
      // git's own exit decides too: a blob cut short by an error is never a whole one.
      void ended.then(() => done(got === size && exit === 0 ? null : new BlobError('changed')));
    },
  });
  child.once('error', (e) => counted.destroy(e));
  child.stdout.once('error', (e) => counted.destroy(e));
  child.stdout.pipe(counted);
  counted.once('close', () => { clearTimeout(idle); if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL'); });
  const it = counted[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
  const first: Buffer[] = [];
  let n = 0;
  let finished = false;
  try {
    while (n < headBytes) {
      const r = await it.next();
      if (r.done) { finished = true; break; }
      first.push(r.value);
      n += r.value.length;
    }
  } catch (e) {
    await it.return?.();
    throw e;
  } finally { clearTimeout(slow); }
  const whole = Buffer.concat(first);
  async function* bytes(): AsyncGenerator<Buffer> {
    try {
      if (whole.length) yield whole;
      if (finished) return;
      for (;;) {
        const r = await it.next();
        if (r.done) return;
        yield r.value;
      }
    } finally { await it.return?.(); }
  }
  const out = Readable.from(bytes(), { objectMode: false });
  // Destroyed before its first read (refused by its type, a HEAD request), the generator never runs
  // its `finally`: git is stopped here as well.
  out.once('close', () => { if (!counted.destroyed) counted.destroy(); });
  // Stopped for being idle while the generator waits at a `yield` (nobody pulls): the error reaches
  // the stream sent, which then cuts the connection, instead of waiting at that `yield` forever.
  counted.once('error', (e) => out.destroy(e));
  return { head: whole.subarray(0, headBytes), stream: out };
}
