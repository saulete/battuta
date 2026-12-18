/**
 * The cap on an assistant's processes: OpenCode runs two processes per session, about 0.6–0.7 GB in all.
 * At most `perPerson` for each person and `total` on the server, counted over a register every Battuta
 * process on the server shares (src/system/slot-registry.ts; one process per person on a server).
 *
 * A start puts its place in the register first, then looks: places are granted in order of arrival
 * (ties by id, the same for every process), each one if its person and the server are under their
 * caps counting only the places granted before it. One person at their own cap holds up nobody else.
 * A place is taken only after a second look a moment later still grants it: a place another process
 * asked for at the same moment, published just after, is seen first. Over the cap it waits, looking
 * again every `pollMs` and at once when this process frees one, and says which cap it hit and since
 * when. A wait given up takes its place out of the register.
 *
 * At the person's own cap, a wait first asks to make room: Battuta puts to sleep one of their
 * sessions that is not working, and the wait says nothing of a cap while that place frees. Never on the
 * server's cap: that place goes to whoever asked first, maybe someone else.
 */
export interface SlotWait { cap: 'person' | 'total'; running: number; limit: number; since: number }

export interface SlotStore {
  create(owner: string): Promise<{ id: string; at: number }>;
  attach(id: string, agentPid: number | undefined, ref?: string): Promise<void>;
  /** Written on the place once it is granted. */
  markGranted(id: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** The places alive, oldest first. */
  list(): Promise<{ id: string; owner: string; at: number; granted?: number }[]>;
}

export interface Slot {
  /** Frees the place; once. */
  release(): void;
  /** Its process, once it runs (a launcher's: its reference, and its pid if real here): the place lives while it does. */
  attach(pid: number | undefined, ref?: string): Promise<void>;
}

/** The places granted, in order of arrival, counting only those granted before each one. */
export function grantedOf(list: readonly { id: string; owner: string; at: number; granted?: number }[], perPerson: number, total: number): Set<string> {
  const out = new Set<string>();
  const mine = new Map<string, number>();
  // Places already granted count first, all of them: a clock stepped back or a late publish never
  // puts a newcomer before them.
  for (const e of list) if (e.granted !== undefined) { out.add(e.id); mine.set(e.owner, (mine.get(e.owner) ?? 0) + 1); }
  // Then the others, the same way in every process: by when they were asked, then by id.
  const ordered = list.filter((e) => e.granted === undefined).sort((a, b) => (a.at - b.at) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  for (const e of ordered) {
    if (out.size >= total) break;
    const n = mine.get(e.owner) ?? 0;
    if (n >= perPerson) continue;
    mine.set(e.owner, n + 1);
    out.add(e.id);
  }
  return out;
}

const cancelled = () => new Error('cancelled');

export class AssistantSlots {
  readonly perPerson: number;
  readonly total: number;
  private readonly store: SlotStore;
  private readonly pollMs: number;
  private readonly settleMs: number;
  private readonly roomMs: number;
  private wake: (() => void)[] = [];

  constructor(o: { perPerson: number; total: number; store: SlotStore; pollMs?: number; settleMs?: number; /** How long a place made room for may take to free before the wait asks again. */ roomMs?: number }) {
    this.perPerson = o.perPerson;
    this.total = o.total;
    this.store = o.store;
    this.pollMs = o.pollMs ?? 1000;
    this.settleMs = o.settleMs ?? 150;
    this.roomMs = o.roomMs ?? 20_000;
  }

  /** How many places are granted on the server, and this person's. */
  async counts(owner: string): Promise<{ running: number; mine: number }> {
    const list = await this.store.list();
    const g = grantedOf(list, this.perPerson, this.total);
    return { running: g.size, mine: list.filter((e) => g.has(e.id) && e.owner === owner).length };
  }

  private nudge(): void {
    const w = this.wake;
    this.wake = [];
    for (const f of w) f();
  }

  private pause(ms: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => { clearTimeout(t); signal?.removeEventListener('abort', done); resolve(); };
      const t = setTimeout(done, ms);
      this.wake.push(done);
      signal?.addEventListener('abort', done, { once: true });
    });
  }

  /**
   * `makeRoom`, at the person's own cap: puts one of their sessions that is not working to sleep, and
   * says whether it did (its place frees when its process ends).
   */
  /** Whether one of the person's places freed would be granted to `id`. */
  private freedGoesTo(list: readonly { id: string; owner: string; at: number; granted?: number }[], owner: string, id: string): boolean {
    const g = grantedOf(list, this.perPerson, this.total);
    const one = list.find((x) => x.owner === owner && g.has(x.id));
    return !!one && grantedOf(list.filter((x) => x !== one), this.perPerson, this.total).has(id);
  }

  /** A place if one is free now, with no wait and no room made; null when the caps are full. */
  async tryAcquire(owner: string): Promise<Slot | null> {
    const e = await this.store.create(owner);
    try {
      const g = grantedOf(await this.store.list(), this.perPerson, this.total);
      if (!g.has(e.id)) { await this.store.remove(e.id).catch(() => {}); this.nudge(); return null; }
      await this.store.markGranted(e.id);
    } catch (err) {
      await this.store.remove(e.id).catch(() => {});
      this.nudge();
      throw err;
    }
    let done = false;
    return {
      release: () => {
        if (done) return;
        done = true;
        void this.store.remove(e.id).catch(() => {}).finally(() => this.nudge());
      },
      attach: (pid, ref) => this.store.attach(e.id, pid, ref).catch((err: unknown) => console.error('opencode place:', err instanceof Error ? err.message : err)),
    };
  }

  async acquire(owner: string, onWait: (w: SlotWait) => void, signal?: AbortSignal, makeRoom?: () => boolean): Promise<Slot> {
    if (signal?.aborted) throw cancelled();
    const e = await this.store.create(owner);
    let told = '';
    /**
     * Room made, and how many places the person held then: until one frees (or roomMs passes) nothing
     * more is asked or said. One that never frees in time ends the asking: sessions do not go to sleep
     * one after another for a close that hangs.
     */
    let made: { at: number; mine: number } | null = null;
    let noRoom = false;
    try {
      for (;;) {
        if (signal?.aborted) throw cancelled();
        const list = await this.store.list();
        let g = grantedOf(list, this.perPerson, this.total);
        if (g.has(e.id)) {
          // A second look: a place asked for at the same moment elsewhere, published just after.
          await new Promise((r) => setTimeout(r, this.settleMs));
          if (signal?.aborted) throw cancelled();
          g = grantedOf(await this.store.list(), this.perPerson, this.total);
          if (g.has(e.id)) { await this.store.markGranted(e.id); break; }
          continue;
        }
        const mine = list.filter((x) => g.has(x.id) && x.owner === owner).length;
        if (made && mine < made.mine) made = null;
        if (made && Date.now() - made.at >= this.roomMs) { made = null; noRoom = true; }
        if (made) { await this.pause(this.pollMs, signal); continue; }
        // Only when the place it frees would be this start's: never for someone else's start ahead.
        if (mine >= this.perPerson && makeRoom && !noRoom && this.freedGoesTo(list, owner, e.id) && makeRoom()) { made = { at: Date.now(), mine }; continue; }
        const w: SlotWait = mine >= this.perPerson ? { cap: 'person', running: mine, limit: this.perPerson, since: e.at } : { cap: 'total', running: g.size, limit: this.total, since: e.at };
        const why = `${w.cap}:${w.running}`;
        if (why !== told) { told = why; onWait(w); }
        await this.pause(this.pollMs, signal);
      }
    } catch (err) {
      await this.store.remove(e.id).catch(() => {});
      this.nudge();
      throw err;
    }
    let done = false;
    return {
      release: () => {
        if (done) return;
        done = true;
        void this.store.remove(e.id).catch(() => {}).finally(() => this.nudge());
      },
      attach: (pid, ref) => this.store.attach(e.id, pid, ref).catch((err: unknown) => console.error('opencode place:', err instanceof Error ? err.message : err)),
    };
  }
}
