import type { SelfUpdateWait } from '../shared/api.ts';

/**
 * Whether Battuta lets new work start. Two ways to close it:
 * - **Hold** (`battuta wait-free --hold`): only granted while Battuta is free, so nothing new starts
 *   between «free» and the deploy that follows. It ends by itself, or with a release.
 * - **Drain** (SIGTERM with `BATTUTA_DRAIN_SECONDS`): closed for good; waits, up to a limit, for what
 *   is working to end before the orderly stop.
 * Closed means: no new session, no message that would start a turn, no «Al acabar» sent, no routine
 * run nor scheduled message. Answering what waits for the user stays open (it lets a turn end).
 */
export interface GateDeps {
  /** What a restart would cut now: the «free» rule of «Actualizar Battuta» and «Reiniciar ahora». */
  whatWorks(): SelfUpdateWait[];
  /** It opened again (a hold ended): what waited «Al acabar» goes now. */
  onReopen(): void;
  /** What the drain waits for changed (the server's log says it). */
  onWaiting?(list: SelfUpdateWait[]): void;
  /** Held or draining changed (the page shows a bar). */
  onChange?(state: GateState): void;
  /** A monotonic clock (ms) for the hold and the drain: a clock change never shortens nor lengthens them. */
  now?: () => number;
  /** The wall clock, only to report until when it is held. */
  wall?: () => number;
  /** How often a drain looks again (default 1 s). */
  pollMs?: number;
}

/** `heldUntil` in wall time (ms since the epoch). */
export interface GateState { heldUntil: number | null; draining: boolean; preparing: boolean }

export type HoldAnswer = { ok: true; until: number } | { ok: false; waitingFor: SelfUpdateWait[] };

/**
 * What a drain waits for: everything a restart would cut except a session's scheduled tasks (a
 * `/loop` never ends by itself, so waiting for it only delays the stop).
 */
export const drainWaitsFor = (list: SelfUpdateWait[]): SelfUpdateWait[] => list.filter((w) => w.kind !== 'crons');

export class Gate {
  private readonly d: GateDeps;
  private heldUntil = 0;
  private draining = false;
  /** A prepared restart is under way (spec 5): closed until it restarts or is cancelled. */
  private preparing = false;
  private reopenTimer: ReturnType<typeof setTimeout> | null = null;
  private endDrain: (() => void) | null = null;

  constructor(d: GateDeps) {
    this.d = d;
  }

  private now(): number { return this.d.now ? this.d.now() : performance.now(); }
  private wall(): number { return (this.d.wall ?? Date.now)(); }
  private changed(): void { this.d.onChange?.(this.state()); }

  /** True while nothing new may start. */
  closed(): boolean {
    return this.draining || this.preparing || this.now() < this.heldUntil;
  }

  /** What a restart would cut now. */
  whatWorks(): SelfUpdateWait[] {
    return this.d.whatWorks();
  }

  state(): GateState {
    const left = this.heldUntil - this.now();
    return { heldUntil: left > 0 ? Math.round(this.wall() + left) : null, draining: this.draining, preparing: this.preparing };
  }

  /**
   * Closes it for `ms` if Battuta is free right now (checked and closed in one step, so nothing
   * starts in between). A second hold while free extends it.
   */
  hold(ms: number): HoldAnswer {
    const list = this.d.whatWorks();
    if (list.length) return { ok: false, waitingFor: list };
    this.heldUntil = Math.max(this.heldUntil, this.now() + ms);
    this.schedule();
    this.changed();
    return { ok: true, until: this.state().heldUntil ?? this.wall() };
  }

  /** A prepared restart closes it (true) and, cancelled or failed, opens it again (false; a hold or a drain stays). */
  setPreparing(on: boolean): void {
    if (this.preparing === on) return;
    const was = this.closed();
    this.preparing = on;
    this.changed();
    if (was && !this.closed()) this.d.onReopen();
  }

  /** Ends a hold now (a deploy that failed). A drain stays. */
  release(): void {
    const was = this.closed();
    this.heldUntil = 0;
    this.unschedule();
    if (was && !this.closed()) { this.changed(); this.d.onReopen(); }
  }

  private schedule(): void {
    this.unschedule();
    const left = this.heldUntil - this.now();
    this.reopenTimer = setTimeout(() => {
      this.reopenTimer = null;
      if (this.closed()) { if (!this.draining) this.schedule(); return; }
      this.changed();
      this.d.onReopen();
    }, Math.max(0, left));
    this.reopenTimer.unref?.();
  }

  private unschedule(): void {
    if (this.reopenTimer) clearTimeout(this.reopenTimer);
    this.reopenTimer = null;
  }

  /**
   * Closes it for good and waits, up to `maxMs`, until nothing a drain waits for is left. Returns
   * what was still working when it gave up (empty: everything ended).
   */
  async drain(maxMs: number): Promise<SelfUpdateWait[]> {
    this.draining = true;
    this.unschedule();
    this.changed();
    const end = this.now() + Math.max(0, maxMs);
    let last = '';
    for (;;) {
      const list = drainWaitsFor(this.d.whatWorks());
      const key = JSON.stringify(list);
      if (key !== last) { last = key; this.d.onWaiting?.(list); }
      if (!list.length || this.now() >= end) return list;
      const stopped = await new Promise<boolean>((resolve) => {
        const t = setTimeout(() => { this.endDrain = null; resolve(false); }, Math.min(this.d.pollMs ?? 1000, Math.max(1, end - this.now())));
        this.endDrain = () => { clearTimeout(t); this.endDrain = null; resolve(true); };
      });
      if (stopped) return drainWaitsFor(this.d.whatWorks());
    }
  }

  /** Battuta stops: a drain under way ends now, and nothing reopens. */
  stop(): void {
    this.unschedule();
    this.draining = true;
    this.endDrain?.();
  }
}
