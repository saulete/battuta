import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { chmod, link, lstat, mkdir, mkdtemp, readFile, readdir, readlink, realpath, rename, rm, stat, statfs, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, posix, relative, resolve as resolvePath, sep } from 'node:path';
import { promisify } from 'node:util';
import { randomBytes } from 'node:crypto';
import { packageFor, parseVersion, verifyManifest, LAYOUT, type ReleaseKey } from './release-manifest.ts';
import { downloadTo, downloadUrl, type Fetch } from './releases.ts';
import { npmTarballUrl, notRedistributed } from './release-external.ts';
import { finderLeftover, treeHash, treeOf } from './release-tree.ts';
import { pidAlive } from './lock.ts';

export { downloadUrl };

/**
 * A published version taken into the person's versions folder, ready for the switch but not
 * switched to: its manifest verified here with the code's keys; the package downloaded from its own
 * tag, its size and sha256 checked against the manifest before anything is unpacked; unpacked by the
 * system's tar; then checked whole against the signed tree, and kept with its manifest and signature.
 *
 * The folders are this person's only (0700), never links, and nobody else can write them (nor an
 * ACL lets them). What is unpacked holds only folders, files and links that stay inside, no hard
 * links, no setuid bits, nothing others can write, and exactly the signed number of entries and
 * bytes. One install at a time (a lock with the pid); what a cut one left is swept, even folders it
 * could not write. A folder of the same version that is already there is never reused, and nothing
 * is touched while a switch is under way or for the version that runs.
 */

const run = promisify(execFile);

export interface InstallOptions {
  versionsDir: string;
  /** The manifest as published, its signature, and the code's keys: verified here, whoever calls. */
  manifestBytes: Buffer;
  sigBytes: Buffer;
  keys: readonly ReleaseKey[];
  fetch: Fetch;
  platform: string;
  arch: string;
  /** The folder of the code that runs: the version that holds it is never replaced. */
  runningRoot?: string;
  signal?: AbortSignal;
  /** Free bytes on the folder's disk (tests pass their own). */
  freeBytes?: (dir: string) => Promise<number>;
}

const uid = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null);
/** What an install writes next to a version: its signed manifest and the trees of what came from npm. */
const EXTERNAL = 'external.json';
const KEPT = new Set(['release.json', 'release.json.sig', EXTERNAL]);
/** A package from npm is never larger than this (the SDK's binary is about 330 MB unpacked). */
const NPM_MAX_BYTES = 1024 ** 3;
/** Room asked for each package from npm: its tarball and what it unpacks to. */
const NPM_ROOM = 700 * 1024 ** 2;
/** Two hours: no install takes that long; a lock older than that is left by something else. */
const LOCK_STALE_MS = 2 * 3600_000;

/** An ACL that lets someone write (macOS: `ls -le` lists them; the app's entry refuses the same). */
async function aclAllows(p: string): Promise<boolean> {
  if (process.platform !== 'darwin') return false;
  try { return / allow /.test((await run('/bin/ls', ['-lde', p], { env: { PATH: '/usr/bin:/bin', LC_ALL: 'C' } })).stdout); } catch { return false; }
}

/** A folder of this person's, not a link, that nobody else can write. */
async function checkMine(dir: string): Promise<void> {
  const st = await lstat(dir);
  if (st.isSymbolicLink()) throw new Error(`release: ${dir} is a link`);
  if (!st.isDirectory()) throw new Error(`release: ${dir} is not a folder`);
  const me = uid();
  if (me !== null && st.uid !== me) throw new Error(`release: ${dir} belongs to another person`);
  if (st.mode & 0o022) throw new Error(`release: others can write ${dir}`);
  if (await aclAllows(dir)) throw new Error(`release: an ACL lets others write ${dir}`);
}

/** The Battuta folder and its versions folder, made (or narrowed) for this person only. */
export async function ensureVersionsDir(versionsDir: string): Promise<void> {
  for (const d of [dirname(versionsDir), versionsDir]) {
    try {
      await checkMine(d);
      if (((await lstat(d)).mode & 0o077) !== 0) await chmod(d, 0o700);
      continue;
    } catch (e) { if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e; }
    await mkdir(d, { recursive: true, mode: 0o700 });
    await chmod(d, 0o700);
    await checkMine(d);
  }
}

/** Removed even when what an install left cannot be written (a folder unpacked read-only). */
async function removeTree(p: string): Promise<void> {
  try { await rm(p, { recursive: true, force: true }); return; } catch { /* make it writable, then again */ }
  const open = async (q: string): Promise<void> => {
    const st = await lstat(q).catch(() => null);
    if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
    await chmod(q, 0o700).catch(() => {});
    for (const n of await readdir(q).catch(() => [] as string[])) await open(join(q, n));
  };
  await open(p);
  await rm(p, { recursive: true, force: true });
}

/**
 * The lock appears whole, with its pid already in it (a temporary file linked into place), or not
 * at all. A lock of a process that is gone, or too old to be an install, is taken over by renaming
 * it away first: of two that find it stale, only one gets it.
 */
/** A lock («pid nonce») of a process that is gone, or older than any install could be. */
function stale(text: string, mtimeMs: number, maxAgeMs = LOCK_STALE_MS): boolean {
  const pid = Number(text.split(' ')[0]);
  if (!(Number.isInteger(pid) && pid > 1 && pidAlive(pid))) return true;
  return mtimeMs > 0 && Date.now() - mtimeMs > maxAgeMs;
}

async function takeLock(dir: string): Promise<() => Promise<void>> {
  const file = join(dir, '.lock');
  const mine = `${process.pid} ${randomBytes(6).toString('hex')}\n`;
  const tmp = join(dir, `.lock.${process.pid}.${randomBytes(6).toString('hex')}`);
  await writeFile(tmp, mine, { mode: 0o600 });
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      try {
        await link(tmp, file);
        return async () => { if ((await readFile(file, 'utf8').catch(() => '')) === mine) await rm(file, { force: true }); };
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
        const [text, st] = await Promise.all([readFile(file, 'utf8').catch(() => ''), stat(file).catch(() => null)]);
        if (!stale(text, st?.mtimeMs ?? 0)) break;
        // Taking over is itself exclusive (a second lock, `.lock.take`), and only the very lock that was
        // judged stale is moved away: a fresh one another process linked meanwhile is left alone.
        const take = join(dir, '.lock.take');
        try { await link(tmp, take); } catch (te) {
          if ((te as NodeJS.ErrnoException).code !== 'EEXIST') throw te;
          const [tText, tSt] = await Promise.all([readFile(take, 'utf8').catch(() => ''), stat(take).catch(() => null)]);
          // A taker that died in the middle: its own take is cleared, and the next round tries again.
          if (stale(tText, tSt?.mtimeMs ?? 0, 60_000)) await rm(take, { force: true });
          continue;
        }
        try {
          if ((await readFile(file, 'utf8').catch(() => '')) === text) await rename(file, join(dir, `.lock.stale.${randomBytes(6).toString('hex')}`)).catch(() => {});
        } finally {
          if ((await readFile(take, 'utf8').catch(() => '')) === mine) await rm(take, { force: true });
        }
      }
    }
  } finally { await rm(tmp, { force: true }); }
  throw new Error('release: another install is under way');
}

/** What an install cut short left: a download, a half-unpacked version, a stale lock. Never fatal. */
async function sweep(dir: string): Promise<void> {
  for (const name of await readdir(dir)) {
    if (name.startsWith('.incoming-') || name.endsWith('.partial') || name.startsWith('.lock.stale.')) await removeTree(join(dir, name)).catch(() => {});
  }
}

/** The first line of a regular file (never a link, a FIFO or a folder); '' if not that. */
async function firstLine(file: string): Promise<string> {
  const st = await lstat(file).catch(() => null);
  if (!st || !st.isFile()) return '';
  return (await readFile(file, 'utf8').catch(() => '')).split('\n')[0]!.trim();
}

async function freeBytesOf(dir: string): Promise<number> {
  const s = await statfs(dir);
  return Number(s.bavail) * Number(s.bsize);
}

/** The system's tar, by its path, with nothing of Battuta's environment, and no metadata beyond modes. */
export async function untar(file: string, dest: string, more: string[] = []): Promise<void> {
  const extra = process.platform === 'darwin' ? ['--no-same-owner', '--no-xattrs', '--no-acls', '--no-mac-metadata'] : ['--no-same-owner'];
  // Windows 10 and later carry bsdtar in System32; macOS and Linux have the system's tar.
  const tar = process.platform === 'win32'
    ? join(process.env.SystemRoot ?? `${process.env.SystemDrive ?? 'C:'}${sep}Windows`, 'System32', 'tar.exe')
    : '/usr/bin/tar';
  const env = process.platform === 'win32'
    ? { LC_ALL: 'C', SystemRoot: process.env.SystemRoot ?? `${process.env.SystemDrive ?? 'C:'}${sep}Windows` }
    : { PATH: '/usr/bin:/bin', LC_ALL: 'C' };
  await run(tar, ['-xzf', file, ...extra, ...more, '-C', dest], { env, timeout: 10 * 60_000, maxBuffer: 1 << 20 });
}

/**
 * Only folders, files and links that stay inside (as written and once resolved); no hard links,
 * no setuid, setgid or sticky bits; owner can read and write, nobody else can write; none of the
 * names an install adds; and exactly the signed number of entries and file bytes.
 */
export async function validate(root: string, want?: { bytes: number; entries: number }): Promise<void> {
  const top = await realpath(root);
  let entries = 0;
  let bytes = 0;
  const walk = async (dir: string, rel: string): Promise<void> => {
    for (const name of await readdir(dir)) {
      const r = rel ? `${rel}/${name}` : name;
      const p = join(dir, name);
      if (!rel && KEPT.has(name)) throw new Error(`release: the package holds ${name}, which only the install writes`);
      entries++;
      const st = await lstat(p);
      if (st.isSymbolicLink()) {
        const target = await readlink(p);
        const lexical = posix.normalize(posix.join(posix.dirname(r), target));
        let real = '';
        try { real = await realpath(p); } catch { /* dangling */ }
        if (isAbsolute(target) || lexical === '..' || lexical.startsWith('../') || !real || !(real === top || real.startsWith(top + sep))) throw new Error(`release: the link ${r} leads out of the version`);
        continue;
      }
      if (st.mode & 0o7000) throw new Error(`release: ${r} has a setuid, setgid or sticky bit`);
      if (st.isDirectory()) {
        await chmod(p, (st.mode & 0o755) | 0o700);
        await walk(p, r);
      } else if (st.isFile()) {
        if (st.nlink > 1) throw new Error(`release: ${r} is a hard link`);
        bytes += st.size;
        await chmod(p, (st.mode & 0o755) | 0o600);
      } else {
        throw new Error(`release: ${r} is not a file, a folder or a link`);
      }
    }
  };
  await walk(root, '');
  await chmod(root, 0o755);
  if (want && (entries !== want.entries || bytes !== want.bytes)) throw new Error(`release: it unpacked to ${entries} entries and ${bytes} bytes, the manifest says ${want.entries} and ${want.bytes}`);
}

/** The version says it is this one, for this computer, in a layout the app's entry knows, with what the entry runs. */
async function checkContents(root: string, version: string, platform: string, arch: string): Promise<void> {
  if ((await firstLine(join(root, 'VERSION'))) !== version) throw new Error('release: its VERSION is not the manifest\'s');
  if ((await firstLine(join(root, 'LAYOUT'))) !== String(LAYOUT)) throw new Error('release: its LAYOUT is not one this Battuta knows');
  const pj = join(root, 'app', 'packaged.json');
  let p: Record<string, unknown>;
  try {
    if (!(await lstat(pj)).isFile()) throw new Error('not a file');
    p = JSON.parse(await readFile(pj, 'utf8')) as Record<string, unknown>;
  } catch { throw new Error('release: its packaged.json cannot be read'); }
  if (p.version !== version || p.platform !== platform || p.arch !== arch || p.layout !== LAYOUT) throw new Error('release: its packaged.json is not this version for this computer');
  for (const [rel, exec] of [['node/bin/node', true], ['app/src/main.ts', false], ['app/src/launcher.ts', false]] as const) {
    let st;
    try { st = await lstat(join(root, rel)); } catch { throw new Error(`release: it lacks ${rel}`); }
    if (!st.isFile() || (exec && !(st.mode & 0o100))) throw new Error(`release: ${rel} is not a ${exec ? 'runnable ' : ''}file`);
  }
}

/**
 * The packages a version leaves out, fetched into `nodeModules`: from the npm registry only,
 * each checked against its signed integrity before anything is unpacked, then unpacked under the same
 * rules as the rest, its package.json checked, and the Claude Code binary of the package per system
 * runnable. Returns their trees and the folders made only to hold them (relative to `root`). Used by
 * an install (release-install) and by the container's own copy (sdk-store).
 */
export async function fetchNpmPackages(o: {
  root: string; nodeModules: string; incoming: string;
  list: readonly { name: string; version: string; integrity: string }[];
  fetch: Fetch; signal?: AbortSignal;
}): Promise<{ trees: Record<string, string>; made: string[] }> {
  const out: { trees: Record<string, string>; made: string[] } = { trees: {}, made: [] };
  for (const [i, x] of o.list.entries()) {
    if (!notRedistributed(x.name)) throw new Error(`release: ${x.name} is not one of the packages fetched apart`);
    const tgz = join(o.incoming, `npm-${i}.tgz`);
    await downloadTo(npmTarballUrl(x.name, x.version), tgz, { maxSize: NPM_MAX_BYTES, integrity: x.integrity }, { fetch: o.fetch, hosts: 'npm', ...(o.signal ? { signal: o.signal } : {}), totalMs: 60 * 60_000 });
    if (o.signal?.aborted) throw new Error('release: stopped');
    const dest = join(o.nodeModules, x.name);
    if ((await lstat(dest).catch(() => null)) !== null) throw new Error(`release: the package holds ${x.name}, which it must leave out`);
    // The folders made only to hold it (absent from a signed tree) are recorded, and skipped later.
    const first = await mkdir(dirname(dest), { recursive: true, mode: 0o755 });
    if (first) {
      for (let d = dirname(dest); d.length >= first.length; d = dirname(d)) out.made.push(relative(o.root, d).split(sep).join('/'));
    }
    await mkdir(dest, { mode: 0o755 });
    await untar(tgz, dest, ['--strip-components=1']);
    await validate(dest);
    const pjFile = join(dest, 'package.json');
    let pj: { name?: unknown; version?: unknown };
    try {
      if (!(await lstat(pjFile)).isFile()) throw new Error('not a file');
      pj = JSON.parse(await readFile(pjFile, 'utf8')) as typeof pj;
    } catch { throw new Error(`release: ${x.name} from npm has no package.json`); }
    if (pj.name !== x.name || pj.version !== x.version) throw new Error(`release: what npm gave is not ${x.name} ${x.version}`);
    // The package per system is the Claude Code binary: it must be there, and runnable.
    if (x.name !== '@anthropic-ai/claude-agent-sdk') {
      const bin = await lstat(join(dest, 'claude')).catch(() => null);
      if (!bin?.isFile() || !(bin.mode & 0o100)) throw new Error(`release: what npm gave for ${x.name} lacks a runnable claude`);
    }
    out.trees[x.name] = treeHash(await treeOf(dest));
  }
  return out;
}

const inside = (child: string, parent: string): boolean => { const r = relative(parent, child); return r === '' || (!r.startsWith('..') && !isAbsolute(r)); };

export async function installVersion(o: InstallOptions): Promise<{ version: string; path: string }> {
  const v = verifyManifest(o.manifestBytes, o.sigBytes, o.keys);
  if (!v.ok) throw new Error(`release: the manifest does not verify (${v.reason})`);
  const m = v.manifest;
  const pkg = packageFor(m, o.platform, o.arch);
  if (!pkg) throw new Error(`release: ${m.version} has no package for ${o.platform}/${o.arch}`);
  const dir = o.versionsDir;
  await ensureVersionsDir(dir);
  const unlock = await takeLock(dir);
  const partial = join(dir, `${m.version}.partial`);
  const final = join(dir, m.version);
  let incoming: string | null = null;
  try {
    try {
      await sweep(dir);
      // Never while a switch is under way, never over the version that runs.
      if ((await lstat(join(dir, 'pending')).catch(() => null)) !== null) throw new Error('release: a switch of version is under way');
      if ((await firstLine(join(dir, 'current'))) === m.version) throw new Error(`release: ${m.version} is the version that runs`);
      if (o.runningRoot) {
        const [runReal, finalReal] = await Promise.all([realpath(o.runningRoot).catch(() => o.runningRoot!), realpath(final).catch(() => final)]);
        if (inside(runReal, finalReal)) throw new Error(`release: ${m.version} is the version that runs`);
      }
      // The package, what it unpacks to, and room to spare.
      const free = await (o.freeBytes ?? freeBytesOf)(dir);
      // The package, what it unpacks to, what comes from npm, and room to spare.
      if (free < pkg.size + pkg.unpacked.bytes * 1.2 + pkg.npm.length * NPM_ROOM + 256 * 1024 ** 2) throw new Error('release: not enough free disk for the new version');
      incoming = await mkdtemp(join(dir, '.incoming-'));
      await chmod(incoming, 0o700);
      const file = join(incoming, 'package.tar.gz');
      await downloadTo(downloadUrl(m.version, pkg.file), file, pkg, { fetch: o.fetch, ...(o.signal ? { signal: o.signal } : {}), totalMs: 60 * 60_000 });
      if (o.signal?.aborted) throw new Error('release: stopped');
      await mkdir(partial, { mode: 0o700 });
      await untar(file, partial);
      await validate(partial, pkg.unpacked);
      await checkContents(partial, m.version, o.platform, o.arch);
      if (treeHash(await treeOf(partial)) !== pkg.tree) throw new Error('release: what unpacked is not the tree the manifest signed');
      // What the package leaves out, from the npm registry only, each checked against the
      // integrity the manifest signed before anything is unpacked, then under the same rules.
      const externals = await fetchNpmPackages({ root: partial, nodeModules: join(partial, 'app', 'node_modules'), incoming: incoming!, list: pkg.npm, fetch: o.fetch, ...(o.signal ? { signal: o.signal } : {}) });
      await writeFile(join(partial, EXTERNAL), JSON.stringify(externals, null, 2) + '\n', { mode: 0o644, flag: 'wx' });
      await writeFile(join(partial, 'release.json'), o.manifestBytes, { mode: 0o644, flag: 'wx' });
      await writeFile(join(partial, 'release.json.sig'), o.sigBytes, { mode: 0o644, flag: 'wx' });
      await removeTree(final);
      await rename(partial, final);
      // Taken anew: whatever was said of an earlier copy of it no longer holds.
      await dropFromList(dir, 'damaged', m.version).catch(() => {});
      return { version: m.version, path: final };
    } finally {
      if (incoming) await removeTree(incoming).catch(() => {});
      await removeTree(partial).catch(() => {});
    }
  } finally {
    await unlock();
  }
}

export type InstalledCheck = { ok: true } | { ok: false; reason: 'missing' | 'signature' | 'manifest' | 'tree' | 'error' };

/**
 * A kept version still is what was signed: its manifest verifies with the code's keys, names this
 * version, and its tree is the signed one. It reads every file (some seconds for a whole version),
 * so it runs in the background after a start, never before. `error`: it could not read (a busy
 * disk, too many open files): no answer, and nothing is done about it.
 */
export async function verifyInstalled(versionsDir: string, version: string, keys: readonly ReleaseKey[], at: { platform: string; arch: string }): Promise<InstalledCheck> {
  if (!parseVersion(version)) return { ok: false, reason: 'missing' };
  const root = join(versionsDir, version);
  let bytes: Buffer;
  let sig: Buffer;
  try { [bytes, sig] = await Promise.all([readFile(join(root, 'release.json')), readFile(join(root, 'release.json.sig'))]); } catch (e) {
    return { ok: false, reason: (e as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'error' };
  }
  const v = verifyManifest(bytes, sig, keys);
  if (!v.ok) return { ok: false, reason: v.reason === 'manifest' ? 'manifest' : 'signature' };
  if (v.manifest.version !== version) return { ok: false, reason: 'manifest' };
  const pkg = packageFor(v.manifest, at.platform, at.arch);
  if (!pkg) return { ok: false, reason: 'manifest' };
  let tree: string;
  // What came from npm: its trees as the install recorded them (not signed: it finds accidents),
  // and the folders the install made only to hold it, which the signed tree does not have.
  let recorded: { trees?: Record<string, unknown>; made?: unknown } = {};
  if (pkg.npm.length) {
    let text: string;
    try { text = await readFile(join(root, EXTERNAL), 'utf8'); } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      return { ok: false, reason: code === 'ENOENT' || code === 'EISDIR' ? 'tree' : 'error' };
    }
    // A record that cannot be read as one is a change, not a passing failure.
    try { const v = JSON.parse(text) as unknown; if (!v || typeof v !== 'object') return { ok: false, reason: 'tree' }; recorded = v as typeof recorded; } catch { return { ok: false, reason: 'tree' }; }
  }
  // Only the folders that can hold a package from npm may be skipped: `app`, `app/node_modules` and its scope.
  const holders = new Set(['app', 'app/node_modules', ...pkg.npm.filter((x) => x.name.includes('/')).map((x) => `app/node_modules/${x.name.split('/')[0]}`)]);
  const made = new Set((Array.isArray(recorded.made) ? recorded.made : []).filter((x): x is string => typeof x === 'string' && holders.has(x)));
  const fromNpm = new Set(pkg.npm.map((x) => `app/node_modules/${x.name}`));
  const entries = await treeOf(root, { skip: (rel) => KEPT.has(rel) || fromNpm.has(rel) }).catch(() => null);
  if (!entries) return { ok: false, reason: 'error' };
  tree = treeHash(entries.filter((e) => !(e.type === 'dir' && made.has(e.path))));
  if (tree !== pkg.tree) return { ok: false, reason: 'tree' };
  if (pkg.npm.length) {
    for (const x of pkg.npm) {
      let t: string;
      try { t = treeHash(await treeOf(join(root, 'app', 'node_modules', x.name))); } catch (e) {
        const code = (e as NodeJS.ErrnoException).code;
        if (code === 'ENOENT' || code === 'ENOTDIR') return { ok: false, reason: 'tree' };
        return { ok: false, reason: 'error' };
      }
      if (t !== recorded.trees?.[x.name]) return { ok: false, reason: 'tree' };
    }
  }
  return { ok: true };
}

/** A list in the versions folder, only when that folder is this person's (else: empty, nothing written). */
async function readList(versionsDir: string, name: string): Promise<string[]> {
  try { await checkMine(versionsDir); } catch { return []; }
  const file = join(versionsDir, name);
  const st = await lstat(file).catch(() => null);
  if (!st || !st.isFile()) return [];
  const text = await readFile(file, 'utf8').catch(() => '');
  return [...new Set(text.split('\n').map((l) => l.trim()).filter((l) => parseVersion(l)))];
}

async function writeList(versionsDir: string, name: string, list: string[]): Promise<void> {
  await checkMine(versionsDir);
  const file = join(versionsDir, name);
  const tmp = `${file}.${randomBytes(6).toString('hex')}`;
  await writeFile(tmp, list.length ? list.join('\n') + '\n' : '', { mode: 0o600, flag: 'wx' });
  await rename(tmp, file);
}

async function addToList(versionsDir: string, name: string, version: string): Promise<void> {
  if (!parseVersion(version)) return;
  const list = await readList(versionsDir, name);
  if (!list.includes(version)) await writeList(versionsDir, name, [...list, version]);
}

async function dropFromList(versionsDir: string, name: string, version: string): Promise<void> {
  const list = await readList(versionsDir, name);
  if (list.includes(version)) await writeList(versionsDir, name, list.filter((v) => v !== version));
}

/** The versions that did not start on this computer: never offered again. */
export const readFailed = (versionsDir: string): Promise<string[]> => readList(versionsDir, 'failed');
export const addFailed = (versionsDir: string, version: string): Promise<void> => addToList(versionsDir, 'failed', version);

/**
 * The versions that changed after they were taken: said in Ajustes, kept across starts until a
 * check finds the version whole again or it is installed anew. The version keeps running (going
 * back to an older copy could meet data a newer one already wrote), and the person is asked for the
 * latest installer.
 */
export const readDamaged = (versionsDir: string): Promise<string[]> => readList(versionsDir, 'damaged');
export const addDamaged = (versionsDir: string, version: string): Promise<void> => addToList(versionsDir, 'damaged', version);
export const clearDamaged = (versionsDir: string, version: string): Promise<void> => dropFromList(versionsDir, 'damaged', version);

/** Two paths name the same folder once their links are followed (a home reached through a link, /var and /private/var). */
export function samePlace(a: string, b: string): boolean {
  const real = (p: string) => { try { return realpathSync(p); } catch { return resolvePath(p); } };
  return real(a) === real(b);
}
