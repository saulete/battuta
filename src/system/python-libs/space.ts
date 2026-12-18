import { createHash, randomBytes } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type { FlowLibraries, InstalledLibraries, Library } from '../../core/flows/index.ts';
import { normalName } from '../../shared/python-name.ts';
import { ownFolders } from '../download-place.ts';
import type { Fetch } from '../releases.ts';
import { removeTree, rulesFor, treeText, TreeCheck, TREE_LIST } from '../python/index.ts';
import { needed, markerEnv, requirementName } from './markers.ts';
import { downloadWheel, findWheel } from './pypi.ts';
import { downloadIndexWheel, findIndexWheel } from './simple-index.ts';
import { extractWheel, newSpaceState, openWheel, tagsProblem, type WheelLimits } from './wheel.ts';

/**
 * The spaces of a flow's libraries (plan of Flujos, second part, A2), in the server's folder beside
 * Battuta's Python, one per Python minor version:
 *
 *   <home>/runtimes/python-libs/<3.13>/<space>/{site/…, tree.txt}
 *
 * A space is an accepted version's own (`v-<fingerprint>`), or a trial's (`ensayo-<…>`, by what it
 * installs). It is made whole or not at all: every wheel found on PyPI by its declared sha256,
 * downloaded and checked (kept in `python-libs/wheels/` by its sha256, and checked again each time it
 * is used), every dependency it names declared too, all taken out into a new folder, its list
 * written, everything made read-only. A space already there is believed only when it is exactly
 * that list, taken out now from checked wheels; else it goes and the new one takes its place in one
 * step. The sha256 of its list is what the version keeps; before each use the space is checked whole
 * against it (tree-check.ts), as the tree of Python is. A step adds only `site/` to its `sys.path`.
 */

export interface PythonLibrariesOptions {
  /** The server's folder (BATTUTA_HOME). */
  home: string;
  /** This system's name for the wheels (`darwin-arm64`…), or null where Battuta's Python has none. */
  platform: string | null;
  /** Battuta's Python version (`3.13.1`): the wheels must fit it. */
  pythonVersion: string;
  fetch: Fetch;
  /**
   * The fetch for another index than PyPI (src/system/safe-net/, indexNet); absent: the same `fetch`.
   * Only reached for a library that names one, which the person allowed before anything is
   * installed (core/flows/publish.ts, try-flow.ts).
   */
  indexFetch?: Fetch;
  /** The setting «Los flujos pueden llegar a la red privada» now (flowsPrivateNetworks); absent: off. */
  indexPrivate?: () => boolean;
  /** Tests: other caps. */
  limits?: Partial<WheelLimits>;
}

const SPACE = /^(v|ensayo)-[0-9a-f]{16,64}$/;

export class PythonLibraries implements FlowLibraries {
  readonly platform: string | null;
  private readonly o: PythonLibrariesOptions;
  private readonly check = new TreeCheck();

  constructor(o: PythonLibrariesOptions) {
    this.o = o;
    this.platform = o.platform;
  }

  private get base(): string { return join(this.o.home, 'runtimes', 'python-libs', this.o.pythonVersion.split('.').slice(0, 2).join('.')); }

  private dirOf(space: string): string {
    if (!SPACE.test(space)) throw new Error(`folder: «${space.slice(0, 80)}» is not the name of a space`);
    return join(this.base, space);
  }

  async site(installed: InstalledLibraries): Promise<string> {
    const dir = this.dirOf(installed.space);
    if (!await this.check.whole(dir, installed.tree)) throw new Error('libraries: the libraries of this version are not installed whole on this computer: accept the version again to install them');
    return join(dir, 'site');
  }

  async install(libs: readonly Library[], space: string, signal?: AbortSignal): Promise<InstalledLibraries> {
    const platform = this.platform;
    if (!platform) throw new Error('platform: Battuta\'s Python has no package for this system');
    const dir = this.dirOf(space);
    await ownFolders(this.o.home, [join(this.o.home, 'runtimes'), join(this.o.home, 'runtimes', 'python-libs'), this.wheels, this.base]);
    const wanted = libs.map((l) => ({ l, sha256: l.wheels.todas ?? l.wheels[platform] }));
    const missing = wanted.find((w) => !w.sha256);
    if (missing) throw new Error(`platform: «${missing.l.nombre}» declares no wheel for this system (${platform})`);
    const rules = rulesFor(platform);
    // Each wheel, its bytes the declared ones: from the cache or from PyPI.
    const files: { l: Library; sha256: string; file: string }[] = [];
    for (const { l, sha256 } of wanted) {
      if (signal?.aborted) throw new Error('cancelled');
      files.push({ l, sha256: sha256!, file: await this.wheel(l, sha256!, platform, signal) });
    }
    // What each one needs, read wheel by wheel (never all of them in memory at once).
    const needs: { l: Library; requires: string[] }[] = [];
    for (const f of files) needs.push({ l: f.l, requires: (await openWheel(await this.bytesOf(f), { name: f.l.nombre, version: f.l.version, rules })).requires });
    undeclared(needs, markerEnv(platform, this.o.pythonVersion));
    const part = join(this.base, `.x-${randomBytes(9).toString('base64url')}.part`);
    try {
      await mkdir(part, { mode: 0o700 });
      await mkdir(join(part, 'site'), { mode: 0o700 });
      const state = newSpaceState();
      state.seen.set('site', { kind: 'd', path: 'site' });
      state.entries.push({ path: 'site', type: 'd', size: 0 });
      const limits = { entries: this.o.limits?.entries ?? 50_000, bytes: this.o.limits?.bytes ?? 1536 * 1024 * 1024 };
      for (const f of files) {
        if (signal?.aborted) throw new Error('cancelled');
        const w = await openWheel(await this.bytesOf(f), { name: f.l.nombre, version: f.l.version, rules });
        await extractWheel({ ...w, files: w.files.map((x) => ({ ...x, to: ['site', ...x.to] })) }, part, state, limits);
      }
      const list = treeText(state.entries);
      await writeFile(join(part, TREE_LIST), list, { mode: 0o400, flag: 'wx' });
      if (process.platform !== 'win32') {
        for (const e of state.entries) if (e.type === 'd') await chmod(join(part, ...e.path.split('/')), 0o500);
        await chmod(part, 0o500);
      }
      // The list taken out now from checked wheels is the only one believed: a space already there is
      // kept only when it is exactly that, never by its own tree.txt (it could have been planted).
      const tree = createHash('sha256').update(list).digest('hex');
      if (await this.check.whole(dir, tree)) return { space, tree };
      await removeTree(dir);
      try { await rename(part, dir); } catch (e) {
        // Another install made the same space meanwhile: it must be this very one.
        if (await this.check.whole(dir, tree)) return { space, tree };
        throw e;
      }
      if (!await this.check.whole(dir, tree)) throw new Error('sha256: the space in its place is not the one taken out');
      return { space, tree };
    } finally {
      await removeTree(part);
    }
  }

  /** Where checked wheels are kept by their sha256, for the next install: each one checked again before it is used. */
  private get wheels(): string { return join(this.o.home, 'runtimes', 'python-libs', 'wheels'); }

  /** The bytes of a wheel of the cache, only if they are still the declared ones. */
  private async bytesOf(f: { l: Library; sha256: string; file: string }): Promise<Buffer> {
    const bytes = await readFile(f.file);
    if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new Error(`sha256: the wheel of «${f.l.nombre}» changed on this computer while it was installed`);
    return bytes;
  }

  /**
   * The cached file of the wheel with this sha256 (`<sha256>.<file name on PyPI>`), downloaded and
   * checked first when there is none or its bytes are not that sha256. Its tags are checked by the
   * name PyPI gave it, both times.
   */
  private async wheel(l: Library, sha256: string, platform: string, signal?: AbortSignal): Promise<string> {
    const fits = (filename: string) => tagsProblem(filename, { name: l.nombre, version: l.version, platform: l.wheels.todas ? 'any' : platform, python: this.o.pythonVersion });
    for (const n of await readdir(this.wheels).catch(() => [] as string[])) {
      if (!n.startsWith(`${sha256}.`)) continue;
      const file = join(this.wheels, n);
      const st = await lstat(file).catch(() => null);
      const bytes = st?.isFile() ? await readFile(file).catch(() => null) : null;
      if (bytes && createHash('sha256').update(bytes).digest('hex') === sha256) {
        const bad = fits(n.slice(sha256.length + 1));
        if (bad) throw new Error(`wheel: ${bad}`);
        return file;
      }
      await rm(file, { force: true, recursive: true });
    }
    const index = l.indice;
    const net = { fetch: index ? this.o.indexFetch ?? this.o.fetch : this.o.fetch, ...(signal ? { signal } : {}), ...(index && this.o.indexPrivate ? { privateOk: this.o.indexPrivate } : {}) };
    const found = index ? await findIndexWheel(index, l.nombre, l.version, sha256, net) : await findWheel(l.nombre, l.version, sha256, net);
    if (!/^[A-Za-z0-9][A-Za-z0-9._+!-]*\.whl$/.test(found.filename)) throw new Error(`wheel: «${found.filename.slice(0, 120)}» is not the name of a wheel`);
    const bad = fits(found.filename);
    if (bad) throw new Error(`wheel: ${bad}`);
    const part = join(this.wheels, `.dl-${randomBytes(9).toString('base64url')}.part`);
    const file = join(this.wheels, `${sha256}.${found.filename}`);
    try {
      await (index ? downloadIndexWheel(index, found, sha256, part, net) : downloadWheel(found, sha256, part, net));
      await chmod(part, 0o400);
      await rename(part, file);
    } finally { await rm(part, { force: true }); }
    return file;
  }
}

/** Every dependency a wheel needs on this system is declared too: else the first one missing, in the person's words. */
function undeclared(opened: readonly { l: Library; requires: readonly string[] }[], env: Record<string, string>): void {
  const declared = new Set(opened.map(({ l }) => normalName(l.nombre)));
  for (const { l, requires } of opened) {
    for (const line of requires) {
      const name = requirementName(line);
      if (!name || !needed(line, env) || declared.has(normalName(name))) continue;
      throw new Error(`undeclared: «${l.nombre}» needs «${name}», which the flow does not declare: add it to «librerias» with its exact version and the sha256 of its wheel`);
    }
  }
}
