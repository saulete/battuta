import { randomBytes } from 'node:crypto';
import { link, mkdir, readFile, readdir, rename, rm, stat, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ownFolder } from './agent-folders.ts';

/**
 * The server-wide register of an assistant's places: one file per place, in the
 * server's folder, shared by every Battuta process on it (one per person on a server). No lock: each
 * place is its own file, written to a temporary name and published with `link`, which fails if the
 * name exists, so a file is always whole and never overwritten by another.
 *
 * A place says who asked (a hash of the person's data folder, never the path), the Battuta process
 * that asked (pid and start), its OpenCode once it runs (pid and start), the machine's boot and when it
 * was asked. Another process's place lives while its OpenCode does, or, before it has one, while its
 * Battuta does: same pid, same start, same boot. A dead one is freed. One that cannot be read (being
 * written, or broken) neither blocks nor grants; once it is older than `invalidGraceMs` and not this
 * process's own, it is set aside in `bad/`, never deleted.
 */
export interface ProcessIdentityLike {
  /** undefined: it could not be read now. */
  bootId(): Promise<string | undefined>;
  /** A start, null (no such process) or undefined (it could not be told): only null frees. */
  startOf(pid: number): Promise<string | null | undefined>;
}

export interface SlotEntry {
  v: 1;
  id: string;
  owner: string;
  boot: string;
  battuta: { pid: number; start: string };
  agent?: { pid: number; start: string };
  /** When it was asked, ms: the order of arrival (ties by id, the same for everyone). */
  at: number;
  /** When it was granted: a granted place counts before any other, whatever the clocks say. */
  granted?: number;
  /** Started by an extension's launcher (contract 2): its opaque reference; its life is asked to it. */
  launcher?: { ref: string };
}

export interface SlotRegistryOptions {
  dir: string;
  identity: ProcessIdentityLike;
  now?: () => number;
  /** How long a place that cannot be read is left alone (default 2 s). */
  invalidGraceMs?: number;
  /** The launcher's `agentAlive`, when this process has one. */
  launcherAlive?: (ref: string) => Promise<boolean | undefined>;
  /** How long a launcher's «cannot tell» keeps a place counted (default 24 h). */
  doubtMs?: number;
  /** A place no longer counted after that doubt: said once. */
  onDoubtDropped?: (e: SlotEntry) => void;
}

const ID = /^[A-Za-z0-9_-]{1,64}$/;

function valid(x: unknown): x is SlotEntry {
  if (!x || typeof x !== 'object') return false;
  const e = x as Partial<SlotEntry>;
  const proc = (p: unknown) => !!p && typeof p === 'object' && Number.isInteger((p as { pid?: unknown }).pid) && (p as { pid: number }).pid > 0 && typeof (p as { start?: unknown }).start === 'string' && (p as { start: string }).start.length > 0;
  return e.v === 1 && typeof e.id === 'string' && ID.test(e.id) && typeof e.owner === 'string' && e.owner.length > 0 && e.owner.length <= 128
    && typeof e.boot === 'string' && e.boot.length > 0 && proc(e.battuta) && (e.agent === undefined || proc(e.agent))
    && typeof e.at === 'number' && Number.isFinite(e.at) && e.at > 0
    && (e.granted === undefined || (typeof e.granted === 'number' && Number.isFinite(e.granted) && e.granted > 0))
    && (e.launcher === undefined || (!!e.launcher && typeof e.launcher.ref === 'string' && /^[A-Za-z0-9._:-]{1,128}$/.test(e.launcher.ref)));
}

/** A place written by a later Battuta: left alone, never set aside (an update runs both for a while). */
const later = (x: unknown): boolean => !!x && typeof x === 'object' && typeof (x as { v?: unknown }).v === 'number' && (x as { v: number }).v > 1;

export const bySeniority = (a: SlotEntry, b: SlotEntry): number => (a.at - b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

export class SlotRegistry {
  private readonly o: SlotRegistryOptions;
  private readonly now: () => number;
  private readonly grace: number;
  private readonly own = new Set<string>();
  private ready: Promise<void> | null = null;
  /** When this process first saw a place it could not read. */
  private readonly unreadable = new Map<string, number>();
  /** Since when the launcher cannot tell whether a place's assistant lives; and those already said dropped. */
  private readonly doubt = new Map<string, number>();
  private readonly dropped = new Set<string>();

  constructor(o: SlotRegistryOptions) {
    this.o = o;
    this.now = o.now ?? Date.now;
    this.grace = o.invalidGraceMs ?? 2000;
  }

  private folder(): Promise<void> {
    this.ready ??= ownFolder(this.o.dir, 'opencode-slots').then(() => this.sweep()).catch((e: unknown) => { this.ready = null; throw e; });
    return this.ready;
  }

  /** Once per process, best effort: half-written leftovers older than a minute, and what was set aside a week ago. */
  private async sweep(): Promise<void> {
    await this.sweepNow().catch((e: unknown) => console.error('opencode places sweep:', e instanceof Error ? e.message : e));
  }

  private async sweepNow(): Promise<void> {
    const now = Date.now();
    for (const n of await readdir(this.o.dir).catch(() => [] as string[])) {
      if (!n.startsWith('.tmp-')) continue;
      const st = await stat(join(this.o.dir, n)).catch(() => null);
      if (st && now - st.mtimeMs > 60_000) await rm(join(this.o.dir, n), { recursive: true, force: true }).catch(() => {});
    }
    for (const n of await readdir(join(this.o.dir, 'bad')).catch(() => [] as string[])) {
      const st = await stat(join(this.o.dir, 'bad', n)).catch(() => null);
      if (st && now - st.mtimeMs > 7 * 86_400_000) await rm(join(this.o.dir, 'bad', n), { recursive: true, force: true }).catch(() => {});
    }
  }

  private file(id: string): string { return join(this.o.dir, `${id}.json`); }

  /** Written whole under a temporary name, then published under its own (never over another's). */
  private async publish(e: SlotEntry, replace: boolean): Promise<void> {
    const tmp = join(this.o.dir, `.tmp-${e.id}-${randomBytes(4).toString('hex')}`);
    await writeFile(tmp, JSON.stringify(e), { mode: 0o600, flag: 'wx' });
    try {
      if (replace) {
        // Its own file only: a rename over it is atomic; Windows may refuse while it is being read.
        for (let i = 0; ; i++) {
          try { await rename(tmp, this.file(e.id)); return; } catch (err) { if (i >= 20) throw err; await new Promise((r) => setTimeout(r, 25)); }
        }
      }
      // A file system without hard links (SMB, exFAT): a rename, its random id never another's.
      await link(tmp, this.file(e.id)).catch(async (err: NodeJS.ErrnoException) => {
        if (err.code !== 'EPERM' && err.code !== 'ENOTSUP' && err.code !== 'ENOSYS' && err.code !== 'EOPNOTSUPP') throw err;
        await rename(tmp, this.file(e.id));
      });
    } finally {
      await unlink(tmp).catch(() => {});
    }
  }

  async create(owner: string): Promise<SlotEntry> {
    await this.folder();
    const start = await this.o.identity.startOf(process.pid);
    if (!start) throw new Error('slot-registry: this process\'s start cannot be read');
    // A boot that cannot be read now is «unknown»: no process frees a place for its boot then.
    const boot = (await this.o.identity.bootId()) ?? 'unknown';
    const e: SlotEntry = { v: 1, id: randomBytes(9).toString('base64url'), owner, boot, battuta: { pid: process.pid, start }, at: this.now() };
    await this.publish(e, false);
    this.own.add(e.id);
    return e;
  }

  /**
   * Its OpenCode, once it runs: from now on the place lives while that process does. Started by a
   * launcher, its reference (asked to the launcher), and its pid only when it is a real one here. Tried
   * for a few seconds.
   */
  async attach(id: string, agentPid: number | undefined, ref?: string): Promise<void> {
    if (agentPid === undefined) { if (ref) await this.change(id, (e) => ({ ...e, launcher: { ref } })); return; }
    for (let i = 0; i < 20; i++) {
      const start = await this.o.identity.startOf(agentPid);
      if (start === null) { if (ref) await this.change(id, (e) => ({ ...e, launcher: { ref } })); return; }
      if (start) { await this.change(id, (e) => ({ ...e, agent: { pid: agentPid, start }, ...(ref ? { launcher: { ref } } : {}) })); return; }
      await new Promise((r) => setTimeout(r, 250));
    }
    throw new Error('slot-registry: its OpenCode\'s start could not be read');
  }

  /** Granted: it counts before any later look, whatever the clocks say. */
  async markGranted(id: string): Promise<void> {
    await this.change(id, (e) => ({ ...e, granted: this.now() }));
  }

  private async change(id: string, f: (e: SlotEntry) => SlotEntry): Promise<void> {
    const e = JSON.parse(await readFile(this.file(id), 'utf8')) as SlotEntry;
    await this.publish(f(e), true);
  }

  async remove(id: string): Promise<void> {
    this.own.delete(id);
    await unlink(this.file(id)).catch(() => {});
  }

  /** The places alive now, oldest first. Dead ones are freed; unreadable ones left alone, then set aside. */
  async list(): Promise<SlotEntry[]> {
    await this.folder();
    const boot = await this.o.identity.bootId();
    const names = (await readdir(this.o.dir)).filter((n) => n.endsWith('.json'));
    const out: SlotEntry[] = [];
    const seen = new Set<string>();
    // A launcher's places asked all at once: a launcher that hangs costs one wait, not one per place.
    const asks: Promise<void>[] = [];
    for (const name of names) {
      seen.add(name);
      const id = name.slice(0, -'.json'.length);
      const raw = await readFile(join(this.o.dir, name), 'utf8').catch(() => null);
      let e: unknown = null;
      try { e = raw === null ? null : JSON.parse(raw); } catch { e = null; }
      if (later(e)) continue;
      if (!valid(e) || e.id !== id) {
        if (raw === null) continue;
        await this.unreadableSeen(name, id);
        continue;
      }
      this.unreadable.delete(name);
      if (this.own.has(e.id)) { out.push(e); continue; }
      const settle = async (entry: SlotEntry, life: 'alive' | 'dead' | 'skip') => {
        if (life === 'alive') out.push(entry);
        else if (life === 'dead') await unlink(join(this.o.dir, name)).catch(() => {});
      };
      if (e.launcher) { const entry = e; asks.push(this.launcherLife(entry).then((life) => settle(entry, life))); continue; }
      await settle(e, (await this.alive(e, boot)) ? 'alive' : 'dead');
    }
    await Promise.all(asks);
    for (const k of [...this.unreadable.keys()]) if (!seen.has(k)) this.unreadable.delete(k);
    return out.sort(bySeniority);
  }

  /**
   * A launcher's place: its life asked to the launcher. Without the launcher's answer here, kept (never
   * judged by a pid of another namespace). A «cannot tell» keeps it for `doubtMs` at most, then it no
   * longer counts (its file stays), said once: a launcher that never answers cannot hold places for ever.
   */
  private async launcherLife(e: SlotEntry): Promise<'alive' | 'dead' | 'skip'> {
    if (!this.o.launcherAlive) return 'alive';
    // Its answer within 5 s, or «cannot tell»; never a hang or a throw that stops every look.
    const ask = Promise.resolve().then(() => this.o.launcherAlive!(e.launcher!.ref)).catch(() => undefined);
    const a = await Promise.race([ask, new Promise<undefined>((r) => setTimeout(() => r(undefined), 5000).unref?.())]);
    if (a === true) { this.doubt.delete(e.id); return 'alive'; }
    if (a === false) { this.doubt.delete(e.id); return 'dead'; }
    const since = this.doubt.get(e.id) ?? this.now();
    this.doubt.set(e.id, since);
    if (this.now() - since < (this.o.doubtMs ?? 86_400_000)) return 'alive';
    if (!this.dropped.has(e.id)) { this.dropped.add(e.id); this.o.onDoubtDropped?.(e); }
    return 'skip';
  }

  /** Dead only when sure: another boot (both known), or its process gone or another one under its pid. */
  private async alive(e: SlotEntry, boot: string | undefined): Promise<boolean> {
    if (boot && e.boot !== 'unknown' && e.boot !== boot) return false;
    const p = e.agent ?? e.battuta;
    const start = await this.o.identity.startOf(p.pid);
    if (start === undefined) return true;
    return start === p.start;
  }

  /** Left alone while it may be being written; set aside once old (by this process's watch and by its file). */
  private async unreadableSeen(name: string, id: string): Promise<void> {
    if (this.own.has(id)) return;
    const first = this.unreadable.get(name) ?? this.now();
    this.unreadable.set(name, first);
    if (this.now() - first < this.grace) return;
    const st = await stat(join(this.o.dir, name)).catch(() => null);
    if (!st || Date.now() - st.mtimeMs < this.grace) return;
    await mkdir(join(this.o.dir, 'bad'), { recursive: true, mode: 0o700 });
    await rename(join(this.o.dir, name), join(this.o.dir, 'bad', name)).catch(() => {});
    this.unreadable.delete(name);
  }
}
