import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { externalFromLock, type NpmPackage } from './release-external.ts';
import { fetchNpmPackages } from './release-install.ts';
import type { Fetch } from './releases.ts';
import { treeHash, treeOf } from './release-tree.ts';
import { withoutSecrets } from './exec.ts';

/**
 * The container's own copy of the Claude Agent SDK and its Claude Code. The image never
 * carries them (their licence gives no written permission to redistribute them): Battuta, as its own
 * unprivileged user, downloads them at start from the npm registry, at the exact version and
 * integrity of the image's package-lock.json, and keeps them in the volume, per installation:
 *
 *   BATTUTA_HOME/sdk/<version>/node_modules/@anthropic-ai/claude-agent-sdk[-linux-<arch>]
 *   BATTUTA_HOME/sdk/<version>/node_modules/<peer> → the image's own (zod, the API SDK, MCP)
 *   BATTUTA_HOME/sdk/<version>/ready.json   what was fetched, written last
 *   BATTUTA_HOME/sdk/bin/claude             → the binary of the version in use (on the PATH)
 *
 * A restart finds `ready.json` matching the lock and downloads nothing. A new image with another
 * version fetches it and removes the old one once the new is ready. Offline, it says why and tries
 * again a minute later, then every five minutes; nothing half done is ever used.
 *
 * The folders are Battuta's user's own: a copy another user can write, a link, or one that is not
 * whole is not used. `ready.json` keeps each package's tree, checked at each start and before the
 * server imports the SDK; a change means damaged, and it is downloaded again. That finds accidents
 * (a disk, a half removal), not an attack: the sessions run as Battuta's own user, who can already
 * read this folder's token and secrets, and could rewrite the tree and its record together.
 */
export const sdkDirOf = (home: string): string => join(home, 'sdk');
export const sdkClaudeOf = (home: string): string => join(sdkDirOf(home), 'bin', 'claude');

export type SdkState =
  | { state: 'ready'; version: string; dir: string }
  | { state: 'downloading' }
  /** `folder`: the volume does not let Battuta keep it as its own; `exec`: its Claude Code does not run (a noexec volume). */
  | { state: 'missing'; reason: 'network' | 'damaged' | 'disk' | 'folder' | 'exec' | 'other'; at: number };

/** What `ready.json` keeps: the pinned packages and the tree each one was unpacked into. */
interface Ready { list: NpmPackage[]; trees: Record<string, string> }

/** A try asked by hand (Estado, a session) within this long of the last failure answers with it. */
const MANUAL_FLOOR_MS = 10_000;

export interface SdkStoreOptions {
  home: string;
  /** The image's code: its package-lock.json and the peers the SDK imports. */
  appRoot: string;
  platform: string;
  arch: string;
  fetch: Fetch;
  /** Called once the copy is ready (Estado and the sessions see it). */
  onChange?: (s: SdkState) => void;
  /** Tests: the waits before trying again (default 1 minute, then 5 minutes). */
  retryMs?: [number, number];
}

const uid = (): number | null => (typeof process.getuid === 'function' ? process.getuid() : null);

/** Battuta's user's own folder, not a link, that nobody else can write. */
async function mine(dir: string): Promise<boolean> {
  const st = await lstat(dir).catch(() => null);
  if (!st || st.isSymbolicLink() || !st.isDirectory()) return false;
  const me = uid();
  return (me === null || st.uid === me) && (st.mode & 0o022) === 0;
}

function reasonOf(e: unknown): Extract<SdkState, { state: 'missing' }>['reason'] {
  const m = e instanceof Error ? e.message : String(e);
  if (/ENOSPC|not enough free disk/.test(m)) return 'disk';
  if (m.startsWith('claude-sdk: folder')) return 'folder';
  if (m.startsWith('claude-sdk: exec')) return 'exec';
  if (/sha512|what npm gave|leads out|hard link|setuid|not a file|lacks|no package\.json|must leave out/.test(m)) return 'damaged';
  if (/fetch failed|network|timeout|stalled|redirect|status \d|ECONN|ENOTFOUND|EAI_AGAIN|missing/.test(m)) return 'network';
  return 'other';
}

export class SdkStore {
  private readonly o: SdkStoreOptions;
  private current: SdkState = { state: 'missing', reason: 'other', at: 0 };
  private inFlight: Promise<SdkState> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private failures = 0;
  private stopped = false;
  private module: Promise<unknown> | null = null;
  private readonly abort = new AbortController();
  private started = false;

  constructor(o: SdkStoreOptions) { this.o = o; }

  status(): SdkState { return this.current; }

  private set(s: SdkState): void {
    this.current = s;
    if (!this.stopped) this.o.onChange?.(s);
  }

  /** Each package's tree as it is on disk now. */
  private async trees(dir: string, list: NpmPackage[]): Promise<Record<string, string>> {
    const out: Record<string, string> = {};
    for (const x of list) out[x.name] = treeHash(await treeOf(join(dir, 'node_modules', x.name)));
    return out;
  }

  private async wanted(): Promise<NpmPackage[]> {
    const lock = JSON.parse(await readFile(join(this.o.appRoot, 'package-lock.json'), 'utf8')) as Parameters<typeof externalFromLock>[0];
    return externalFromLock(lock, this.o.platform, this.o.arch);
  }

  /** The copy of `list` is there whole: its record matches, its entry and binary are in place. */
  private async readyAt(dir: string, list: NpmPackage[]): Promise<boolean> {
    if (!(await mine(dir))) return false;
    let rec: Ready;
    try { rec = JSON.parse(await readFile(join(dir, 'ready.json'), 'utf8')) as Ready; } catch { return false; }
    if (JSON.stringify(rec.list) !== JSON.stringify(list) || !rec.trees) return false;
    const entry = await lstat(join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')).catch(() => null);
    const bin = list.find((x) => x.name !== '@anthropic-ai/claude-agent-sdk');
    const claude = bin ? await lstat(join(dir, 'node_modules', bin.name, 'claude')).catch(() => null) : null;
    if (!entry?.isFile() || !claude?.isFile() || (claude.mode & 0o100) === 0) return false;
    const now = await this.trees(dir, list).catch(() => null);
    return !!now && JSON.stringify(now) === JSON.stringify(rec.trees);
  }

  /** Its Claude Code answers `--version` (a volume mounted noexec does not). */
  private async runs(dir: string, list: NpmPackage[]): Promise<void> {
    const bin = list.find((x) => x.name !== '@anthropic-ai/claude-agent-sdk');
    if (!bin) return;
    await new Promise<void>((resolve, reject) => {
      execFile(join(dir, 'node_modules', bin.name, 'claude'), ['--version'], { timeout: 30_000, signal: this.abort.signal, env: withoutSecrets() }, (e) => {
        if (e) reject(new Error(`claude-sdk: exec: its Claude Code does not run here: ${e.message}`)); else resolve();
      });
    });
  }

  /** A try asked by hand: right after a failure it answers with that failure instead of trying again. */
  retry(): Promise<SdkState> {
    const s = this.current;
    if (s.state === 'missing' && s.at > 0 && Date.now() - s.at < MANUAL_FLOOR_MS) return Promise.resolve(s);
    return this.ensure();
  }

  /** Makes sure the copy is there (downloads it if not). One at a time; never throws. */
  ensure(): Promise<SdkState> {
    return this.inFlight ??= (async () => {
      try { return await this.fetchIfNeeded(); } finally { this.inFlight = null; }
    })();
  }

  private async fetchIfNeeded(): Promise<SdkState> {
    const root = sdkDirOf(this.o.home);
    let list: NpmPackage[];
    try { list = await this.wanted(); } catch (e) { const s: SdkState = { state: 'missing', reason: 'other', at: Date.now() }; console.error(`claude-sdk: ${e instanceof Error ? e.message : String(e)}`); this.failures++; this.set(s); return s; }
    const sdk = list.find((x) => x.name === '@anthropic-ai/claude-agent-sdk')!;
    const dir = join(root, sdk.version);
    try {
      await mkdir(root, { recursive: true, mode: 0o755 });
      if (!(await mine(root))) throw new Error(`claude-sdk: folder: ${root} is not Battuta's own folder (a link, another owner, others can write it, or a volume that forces its owner and modes)`);
      if (!(await this.readyAt(dir, list))) {
        this.set({ state: 'downloading' });
        await this.download(root, dir, list);
      }
      await this.runs(dir, list);
      await this.link(root, dir, list);
      await this.prune(root, sdk.version);
      this.failures = 0;
      const s: SdkState = { state: 'ready', version: sdk.version, dir };
      this.set(s);
      return s;
    } catch (e) {
      console.error(`claude-sdk: ${e instanceof Error ? e.message : String(e)}`);
      const s: SdkState = { state: 'missing', reason: reasonOf(e), at: Date.now() };
      this.failures++;
      this.set(s);
      return s;
    }
  }

  private async download(root: string, dir: string, list: NpmPackage[]): Promise<void> {
    for (const name of await readdir(root)) {
      if (name.endsWith('.partial') || name.startsWith('.incoming-')) await rm(join(root, name), { recursive: true, force: true });
    }
    const partial = `${dir}.partial`;
    const incoming = await mkdtemp(join(root, '.incoming-'));
    try {
      await mkdir(partial, { mode: 0o755 });
      const nm = join(partial, 'node_modules');
      const { trees } = await fetchNpmPackages({ root: partial, nodeModules: nm, incoming, list, fetch: this.o.fetch, signal: this.abort.signal });
      // The SDK imports its peers by name: from the volume they are the image's own copies.
      const pj = JSON.parse(await readFile(join(nm, '@anthropic-ai', 'claude-agent-sdk', 'package.json'), 'utf8')) as { peerDependencies?: Record<string, string> };
      for (const peer of Object.keys(pj.peerDependencies ?? {})) {
        const target = join(this.o.appRoot, 'node_modules', peer);
        if (!(await lstat(target).catch(() => null))) continue;
        await mkdir(join(nm, peer, '..'), { recursive: true, mode: 0o755 });
        await symlink(target, join(nm, peer));
      }
      const ready: Ready = { list, trees };
      await writeFile(join(partial, 'ready.json'), JSON.stringify(ready), { mode: 0o644 });
      await chmod(partial, 0o755);
      await rm(dir, { recursive: true, force: true });
      await rename(partial, dir);
    } finally {
      await rm(incoming, { recursive: true, force: true });
      await rm(partial, { recursive: true, force: true });
    }
  }

  /** `bin/claude` → the binary of this version, replaced by rename (never missing in between). */
  private async link(root: string, dir: string, list: NpmPackage[]): Promise<void> {
    const bin = list.find((x) => x.name !== '@anthropic-ai/claude-agent-sdk');
    if (!bin) return;
    const binDir = join(root, 'bin');
    await mkdir(binDir, { recursive: true, mode: 0o755 });
    const tmp = join(binDir, `.claude.${process.pid}`);
    await rm(tmp, { force: true });
    await symlink(join(dir, 'node_modules', bin.name, 'claude'), tmp);
    await rename(tmp, join(binDir, 'claude'));
  }

  /** Other versions, once this one is ready. */
  private async prune(root: string, keep: string): Promise<void> {
    for (const name of await readdir(root)) {
      if (name === keep || name === 'bin' || name.startsWith('.')) continue;
      if (!/^\d+\.\d+\.\d+/.test(name)) continue;
      // Its record first: a removal cut halfway never leaves a copy that looks whole.
      await rm(join(root, name, 'ready.json'), { force: true });
      await rm(join(root, name), { recursive: true, force: true });
    }
  }

  /** The SDK's module, from the volume; throws `claude-sdk: <state>` while it is not there. */
  async load(): Promise<unknown> {
    const s = this.current.state === 'ready' ? this.current : await this.retry();
    if (s.state !== 'ready') throw new Error(`claude-sdk: ${s.state}${s.state === 'missing' ? ` (${s.reason})` : ''}`);
    return this.module ??= this.checkedImport(s.dir).catch((e: unknown) => { this.module = null; throw e; });
  }

  /** The copy is damaged: its record goes, the state says so, and it is downloaded again. */
  private async damaged(dir: string, why: string): Promise<never> {
    await rm(join(dir, 'ready.json'), { force: true });
    this.set({ state: 'missing', reason: 'damaged', at: Date.now() });
    // Fetched again now, and retried by itself if that fails (offline): the chain had ended at ready.
    if (this.started) this.run(); else void this.ensure();
    throw new Error(`claude-sdk: missing (damaged)${why ? `: ${why}` : ''}`);
  }

  /** Checked against its record right before the server imports it. */
  private async checkedImport(dir: string): Promise<unknown> {
    let list: NpmPackage[] | null = null;
    try { list = await this.wanted(); } catch { /* the record decides below */ }
    if (!list || !(await this.readyAt(dir, list))) return this.damaged(dir, '');
    try {
      return await import(pathToFileURL(join(dir, 'node_modules', '@anthropic-ai', 'claude-agent-sdk', 'sdk.mjs')).href);
    } catch (e) {
      return this.damaged(dir, e instanceof Error ? e.message : String(e));
    }
  }

  /** At start: now, and again after a failure (a minute, then every five minutes) until it is ready. */
  start(): void {
    this.started = true;
    this.run();
  }

  /** One try, and the next one scheduled if it failed; one chain at a time. */
  private run(): void {
    if (this.stopped || this.timer) return;
    const [first, then] = this.o.retryMs ?? [60_000, 5 * 60_000];
    void this.ensure().then((s) => {
      if (this.stopped || s.state === 'ready' || this.timer) return;
      this.timer = setTimeout(() => { this.timer = null; this.run(); }, this.failures <= 1 ? first : then);
      this.timer.unref?.();
    });
  }

  /**
   * At start, before Estado is first worked out: a copy already whole on the volume is ready at
   * once (no «downloading» for the seconds its check takes). Downloads nothing; never throws.
   */
  async peek(): Promise<void> {
    try {
      const list = await this.wanted();
      const root = sdkDirOf(this.o.home);
      const sdk = list.find((x) => x.name === '@anthropic-ai/claude-agent-sdk')!;
      const dir = join(root, sdk.version);
      if (this.current.state === 'missing' && this.current.at === 0 && await mine(root) && await this.readyAt(dir, list)) {
        this.current = { state: 'ready', version: sdk.version, dir };
      }
    } catch { /* ensure() says why */ }
  }

  stop(): void {
    this.stopped = true;
    this.abort.abort();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}
