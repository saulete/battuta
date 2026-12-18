import { randomBytes } from 'node:crypto';
import { chmod, link, lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { downloadTo, type Fetch } from './releases.ts';
import { npmTarballUrl } from './release-external.ts';
import { untar, validate } from './release-install.ts';
import { pidAlive } from './lock.ts';
import { lockPrint, packageSteps, TREE_LICENSES, type LockedTree } from '../mcp/npm-lock.ts';

/**
 * A connector Battuta installs: the closed tree from `npm-lock.ts`, from the npm registry only, each
 * tarball checked against its integrity before it is unpacked, unpacked under the rules of a release
 * (nothing outside, no links out, no setuid, nobody else writes) and put in place with one rename.
 * No npm, no npx and no `.cmd`: the local server starts with Battuta's own `process.execPath` on the
 * installed file.
 *
 * The folder hangs from the person's `Paths` (`<Battuta home>/connectors/packages/<id>-<version>`),
 * is 0700 and is never a link. One install at a time (a lock with its pid); a second that finds it
 * waits a little and then says so. An installed tree is reused only if its marker and every
 * package's version still say it is this lock: nothing else is trusted.
 */

const LOCK_STALE_MS = 2 * 3600_000;
const WAIT_MS = 120_000;
const MAX_PACKAGE_BYTES = 256 * 1024 ** 2;
const MARKER = 'battuta-connector.json';

const sleep = (ms: number): Promise<void> => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });

async function ensureDir(dir: string): Promise<void> {
  const st = await lstat(dir).catch(() => null);
  if (st) {
    if (st.isSymbolicLink() || !st.isDirectory()) throw new Error(`connector: ${dir} is not a folder`);
    if ((st.mode & 0o077) !== 0) await chmod(dir, 0o700);
    return;
  }
  await mkdir(dir, { recursive: true, mode: 0o700 });
  await chmod(dir, 0o700).catch(() => {});
}

/** What a cut install left: incoming folders, replaced ones and stale lock leftovers. */
async function sweep(dir: string): Promise<void> {
  for (const name of await readdir(dir).catch(() => [] as string[])) {
    // `.old-*` is not swept: after a failed rollback it may be the only copy of the old tree.
    if (name.startsWith('.incoming-') || name.startsWith('.lock.stale.')) await rm(join(dir, name), { recursive: true, force: true }).catch(() => {});
  }
}

async function takeLock(dir: string): Promise<() => Promise<void>> {
  const file = join(dir, '.lock');
  const end = Date.now() + WAIT_MS;
  const mine = `${process.pid} ${randomBytes(6).toString('hex')}\n`;
  for (;;) {
    try {
      const fh = await open(file, 'wx', 0o600);
      await fh.writeFile(mine);
      await fh.close();
      return async () => { await rm(file, { force: true }).catch(() => {}); };
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
    }
    const text = await readFile(file, 'utf8').catch(() => '');
    const st = await stat(file).catch(() => null);
    const pid = Number(text.split(' ')[0]);
    const stale = !pid || !pidAlive(pid) || (st !== null && Date.now() - st.mtimeMs > LOCK_STALE_MS);
    if (stale) {
      // Take it away whole and check it is still the lock that was read: a live install may have
      // replaced it between the read and the rename. If it did, it is put back (when no newer lock
      // is already there) and the loop waits for it.
      const moved = join(dir, `.lock.stale.${process.pid}.${randomBytes(6).toString('hex')}`);
      try { await rename(file, moved); } catch { continue; }
      const got = await readFile(moved, 'utf8').catch(() => '');
      if (got !== text) { try { await link(moved, file); } catch { /* a newer lock is already there */ } }
      await rm(moved, { force: true }).catch(() => {});
      continue;
    }
    if (Date.now() >= end) throw new Error('connector: another install is in progress; try again');
    await sleep(200);
  }
}

interface Marker {
  lockfileVersion: 3;
  id: string;
  version: string;
  print: string;
}

/** Whether the folder is exactly this lock's tree: its marker and every package's own version. */
/**
 * A connector's own empty working folder (`<Battuta home>/connectors/work/<name>`, 0700): where a
 * command the person added runs, so it never starts in Battuta's working folder and reads a `.env`
 * or anything else that is there. Made when it starts; it goes with the connector.
 */
export async function connectorWorkFolder(home: string, name: string): Promise<string> {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) throw new Error('connector: bad name');
  const base = join(home, 'connectors');
  await ensureDir(base);
  await ensureDir(join(base, 'work'));
  const dir = join(base, 'work', name);
  await ensureDir(dir);
  return dir;
}

/** Its working folder goes with the connector. */
export async function removeConnectorWorkFolder(home: string, name: string): Promise<void> {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(name)) return;
  const dir = join(home, 'connectors', 'work', name);
  const st = await lstat(dir).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return;
  await rm(dir, { recursive: true, force: true });
}

/** Whether this lock's tree is already in place, so an install would reuse it and replace nothing. */
export async function treeInstalled(home: string, tree: LockedTree): Promise<boolean> {
  return installed(join(home, 'connectors', 'packages', `${tree.id}-${tree.version}`), tree);
}

async function installed(root: string, tree: LockedTree): Promise<boolean> {
  try {
    const marker = JSON.parse(await readFile(join(root, MARKER), 'utf8')) as Marker;
    if (marker.lockfileVersion !== 3 || marker.id !== tree.id || marker.version !== tree.version || marker.print !== lockPrint(tree)) return false;
    for (const p of tree.packages) {
      const steps = packageSteps(p);
      if (!steps) return false;
      const pj = JSON.parse(await readFile(join(root, ...folderOf(steps), 'package.json'), 'utf8')) as { name?: unknown; version?: unknown };
      if (pj.name !== p.name || pj.version !== p.version) return false;
    }
    const main = await lstat(join(root, 'node_modules', tree.packages[0]!.name, tree.main));
    return main.isFile();
  } catch { return false; }
}

/** `node_modules/<a>/node_modules/<b>…`: where a package's steps put it. */
const folderOf = (steps: string[]): string[] => steps.flatMap((s) => ['node_modules', s]);

export interface InstalledConnector {
  root: string;
  /** The root package's own folder (`<root>/node_modules/<name>`): a catalogue command's `{package}`. */
  package: string;
  /** The file `process.execPath` runs. */
  main: string;
}

export interface InstallConnectorOptions {
  /** The Battuta folder (`Paths.battutaHome`): the packages hang from here, never from the code. */
  home: string;
  tree: LockedTree;
  fetch: Fetch;
  signal?: AbortSignal;
}

/** The tree's folder and its main file, installing it first when it is not there as this lock says. */
export async function installConnectorTree(o: InstallConnectorOptions): Promise<InstalledConnector> {
  if (!/^[a-z][a-z0-9-]{0,40}$/.test(o.tree.id) || !/^[0-9A-Za-z.+-]{1,40}$/.test(o.tree.version)) throw new Error('connector: bad installed tree');
  const base = join(o.home, 'connectors');
  const packages = join(base, 'packages');
  await ensureDir(base);
  await ensureDir(packages);
  const root = join(packages, `${o.tree.id}-${o.tree.version}`);
  const pkg = join(root, 'node_modules', o.tree.packages[0]!.name);
  const main = join(pkg, o.tree.main);
  const done: InstalledConnector = { root, package: pkg, main };
  if (await installed(root, o.tree)) return done;
  const unlock = await takeLock(packages);
  let incoming: string | null = null;
  try {
    await sweep(packages);
    if (await installed(root, o.tree)) return done;
    incoming = await mkdtemp(join(packages, '.incoming-'));
    await chmod(incoming, 0o700);
    const nodeModules = join(incoming, 'node_modules');
    await mkdir(nodeModules, { mode: 0o755 });
    // Every name and path checked before anything is fetched; the top ones go first, so a nested
    // package lands inside the folder of the package it belongs to.
    const placed = o.tree.packages.map((p) => {
      const steps = packageSteps(p);
      if (!steps) throw new Error(p.path ? `connector: a package in the lock is not a package path: ${p.path}` : `connector: a package name in the lock is not a package name: ${p.name}`);
      return { p, steps };
    });
    // A nested package sits inside a package of this tree, and each place holds one package: a path
    // under a package the lock does not have (`ghost/node_modules/x`) is not npm's layout.
    const places = new Set<string>();
    for (const { p, steps } of placed) {
      const place = steps.join('/node_modules/');
      if (places.has(place)) throw new Error(`connector: a package in the lock is not a package path: ${p.path ?? p.name} twice`);
      places.add(place);
    }
    for (const { p, steps } of placed) {
      if (steps.length > 1 && !places.has(steps.slice(0, -1).join('/node_modules/'))) throw new Error(`connector: a package in the lock is not a package path: ${p.path} (its parent is not in the lock)`);
    }
    const ordered = [...placed.entries()].sort((a, b) => a[1].steps.length - b[1].steps.length || a[0] - b[0]);
    for (const [i, { p, steps }] of ordered) {
      if (o.signal?.aborted) throw new Error('connector: stopped');
      const tgz = join(incoming, `npm-${i}.tgz`);
      await downloadTo(npmTarballUrl(p.name, p.version), tgz, { maxSize: MAX_PACKAGE_BYTES, integrity: p.integrity }, {
        fetch: o.fetch, hosts: 'npm', totalMs: 10 * 60_000, ...(o.signal ? { signal: o.signal } : {}),
      });
      const dest = join(incoming, ...folderOf(steps));
      await mkdir(dirname(dest), { recursive: true, mode: 0o755 });
      await mkdir(dest, { mode: 0o755 });
      await untar(tgz, dest, ['--strip-components=1']);
      await validate(dest);
      let pj: { name?: unknown; version?: unknown; license?: unknown };
      try { pj = JSON.parse(await readFile(join(dest, 'package.json'), 'utf8')) as typeof pj; } catch { throw new Error(`connector: ${p.name} from npm has no package.json`); }
      if (pj.name !== p.name || pj.version !== p.version) throw new Error(`connector: what npm gave is not ${p.name} ${p.version}`);
      // The licence that was reviewed is the one it declares: another one is another package.
      const declared = TREE_LICENSES[`${p.name}@${p.version}`];
      const license = typeof pj.license === 'string' ? pj.license : (pj.license as { type?: unknown } | undefined)?.type;
      if (declared !== undefined && license !== declared) throw new Error(`connector: ${p.name} ${p.version} from npm does not declare the licence that was reviewed`);
      await rm(tgz, { force: true });
    }
    const marker: Marker = { lockfileVersion: 3, id: o.tree.id, version: o.tree.version, print: lockPrint(o.tree) };
    await writeFile(join(incoming, MARKER), `${JSON.stringify(marker, null, 2)}\n`, { mode: 0o644, flag: 'wx' });
    // The old folder is renamed aside first, never removed under a running connector: a Windows
    // install with the server running can rename what it cannot delete.
    let old: string | null = null;
    if ((await lstat(root).catch(() => null)) !== null) {
      old = join(packages, `.old-${o.tree.id}-${o.tree.version}-${process.pid}-${randomBytes(4).toString('hex')}`);
      await rename(root, old);
    }
    try {
      await rename(incoming, root);
      incoming = null;
    } catch (e) {
      if (old) await rename(old, root).catch(() => {});
      throw e;
    }
    if (old) await rm(old, { recursive: true, force: true }).catch(() => {});
    return done;
  } finally {
    if (incoming) await rm(incoming, { recursive: true, force: true }).catch(() => {});
    await unlock();
  }
}
