import type { Facts, StepResult } from '../system/self-update.ts';
import type { SelfUpdateFailure, SelfUpdateRefusal, SelfUpdateResult, SelfUpdateTarget, SelfUpdateView, SelfUpdateWait } from '../shared/api.ts';

/**
 * Actualizar Battuta desde Battuta. The checkout moves forward to the commit the page
 * showed; `npm ci` when the dependencies change; the page is rebuilt. Only the page changed: done
 * at once, and the tabs offer to reload. The server changed: nothing is touched until Battuta is free
 * (nothing a restart would cut) or the user says «Reiniciar ya»; then forward, install, build and
 * restart in one go. A step that fails goes back to the previous commit here; a new version that
 * does not come up is rolled back by the helper, outside this code. Going back never loses a
 * commit: if HEAD moved meanwhile, or main has commits the origin does not, HEAD is parked first.
 *
 * «The previous commit» is the one this process started with, not where the checkout
 * was: a `git pull` by hand without a restart leaves commits in the checkout that Battuta does not
 * run yet («Hay cambios en la carpeta sin aplicar»), and applying them is the same update with
 * nothing to bring from the origin. That commit is kept on a local ref per worktree
 * (`refs/battuta/previous/…`), so a rewritten branch still has a way back.
 */
export interface SelfUpdateDeps {
  /** False in a container: a deploy is updated by deploying, not from inside. */
  enabled: boolean;
  inspect(fetch: boolean): Promise<Facts>;
  /** The commit the checkout is on now (null if unreadable). */
  head(): Promise<string | null>;
  /** «Volver a main»: switches the branch, nothing else. A clean worktree only. */
  switchToMain(main: string): Promise<StepResult>;
  /** Keeps HEAD on a ref of its own before going back (commits made on main meanwhile); its name. `base` names it. */
  park(base: string): Promise<string | null>;
  /** Where a saved ref's recipe starts: its newest meeting with `from` and with the origin. */
  savedBase?(from: string, ref: string): Promise<string | null>;
  /** Drops a parked ref if it still points at `sha` (its commits are in main again). */
  unpark(ref: string, sha: string): Promise<boolean>;
  fastForward(sha: string): Promise<StepResult>;
  resetTo(sha: string): Promise<StepResult & { detached?: boolean }>;
  install(): Promise<StepResult>;
  build(): Promise<StepResult>;
  /** Starts the helper and stops this process so the new version starts. */
  handOver(p: { from: string; to: string; install: boolean; build: boolean; local: boolean }): Promise<StepResult>;
  /** «Reiniciar Battuta»: stops this process so the same code starts again. */
  relaunch(): Promise<StepResult>;
  readResult(): Promise<SelfUpdateResult | null>;
  writeResult(r: SelfUpdateResult): Promise<void>;
  /** The commit the page in web/dist was built from (its stamp; null if unknown or built with changes). */
  pageCommit(): Promise<string | null>;
  /** The page was rebuilt: the open tabs offer to reload. */
  pageBuilt(): Promise<void>;
  /** What a restart would cut now. */
  waitingFor(): SelfUpdateWait[];
  publish(v: SelfUpdateView): void;
  /** Where the helper writes what it did (shown with the manual recovery). */
  logFile?: string;
  /** How often a waiting update looks again (default 2 s). */
  pollMs?: number;
  now?: () => number;
}

export type ApplyAnswer = 'ok' | 'disabled' | 'in-progress' | 'up-to-date' | 'changed' | SelfUpdateRefusal;
export type RelaunchAnswer = 'ok' | 'disabled' | 'in-progress' | 'busy' | 'failed';
/** «Volver a main»: a branch change and a look; never an update nor a restart. */
export type SwitchToMainAnswer =
  | { ok: true }
  | { ok: false; reason: 'disabled' | 'in-progress' | 'not-git' | 'not-branch' | 'dirty' | 'switch-failed'; detail?: string };

/**
 * `undos`: how many times something started mid-apply and it went back. `saved`: where commits made
 * on main meanwhile were parked before going back (they are never thrown away). `from`: the commit
 * this process runs, where going back lands. `local`: main had commits the origin does not.
 * `restorable`: refs parked only for that (HEAD was `to`), dropped when it goes forward to `to` again.
 */
interface Pending { from: string; to: string; target: SelfUpdateTarget; forced: boolean; undos: number; waits: number; saved: string[]; restorable: string[]; local: boolean }

/** «Free» must hold this many looks in a row before applying (a routine that starts every minute). */
const FREE_TICKS = 3;
/** After going back this many times it stops trying by itself: «Reiniciar ya» stays. */
const MAX_UNDOS = 2;
/** A local look (no fetch) is reused this long while HEAD is the same: every tab asks on (re)connect. */
const LOOK_MS = 2000;

export class SelfUpdate {
  readonly deps: SelfUpdateDeps;
  private facts: Facts | null = null;
  private checkedAt: number | null = null;
  private checking: Promise<void> | null = null;
  private phase: SelfUpdateView['phase'] = 'idle';
  private step: SelfUpdateView['step'] = null;
  private pending: Pending | null = null;
  /** An «Actualizar» being looked at: a second one (another tab) is refused, never run alongside. */
  private claimed = false;
  private last: SelfUpdateResult | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private lastWaiting = '';
  private freeTicks = 0;
  private lookedAt: number | null = null;

  constructor(deps: SelfUpdateDeps) {
    this.deps = deps;
  }

  private now(): number { return (this.deps.now ?? Date.now)(); }

  view(): SelfUpdateView {
    const f = this.facts;
    return {
      enabled: this.deps.enabled,
      refusal: f?.refusal ?? null,
      detail: f?.detail ?? null,
      branch: f?.branch ?? null,
      switchTo: f?.switchTo ?? null,
      head: f?.head ?? null,
      running: f?.running ?? null,
      target: f?.target ?? null,
      checkedAt: this.checkedAt,
      checking: this.checking !== null,
      phase: this.phase,
      step: this.step,
      waitingFor: this.deps.enabled ? this.deps.waitingFor() : [],
      last: this.last,
      log: this.deps.logFile ?? null,
      undos: this.pending?.undos ?? 0,
      gaveUp: !!this.pending && this.pending.undos >= MAX_UNDOS,
      saved: f?.saved ?? [],
    };
  }

  private publish(): void { this.deps.publish(this.view()); }

  /** Asks the origin (or only looks at the checkout, without `fetch`). Never during an update. */
  async check(fetch = true): Promise<SelfUpdateView> {
    if (!this.deps.enabled) return this.view();
    if (this.phase !== 'idle' || this.claimed) return this.view();
    // A look a moment ago, with HEAD where it was: the same answer (one git call instead of a dozen).
    if (!fetch && !this.checking && this.facts && this.lookedAt !== null && this.now() - this.lookedAt < LOOK_MS) {
      const head = await this.deps.head().catch(() => null);
      if (head && head === this.facts.head?.sha) return this.view();
    }
    if (!this.checking) {
      this.checking = (async () => {
        try {
          this.facts = await this.deps.inspect(fetch);
          this.lookedAt = this.now();
          if (fetch) this.checkedAt = this.now();
        } catch { /* the last facts stay */ }
      })();
      if (fetch) this.publish();
      await this.checking;
      this.checking = null;
      this.publish();
    } else {
      await this.checking;
    }
    return this.view();
  }

  /** Reads what the helper left after a restart; tells the tabs when it changes. */
  async refreshLast(): Promise<void> {
    const r = await this.deps.readResult().catch(() => null);
    if (JSON.stringify(r) === JSON.stringify(this.last)) return;
    this.last = r;
    this.publish();
  }

  async seen(): Promise<void> {
    if (!this.last || this.last.seen) return;
    this.last = { ...this.last, seen: true };
    await this.deps.writeResult(this.last);
    this.publish();
  }

  /**
   * «Volver a main»: only from another branch, only with a clean worktree. Then it
   * looks at the origin at once, because the user asked: the point or «N commits» shows immediately
   * instead of on the hour. It never applies an update nor restarts Battuta: that is the next decision.
   */
  async switchToMain(): Promise<SwitchToMainAnswer> {
    if (!this.deps.enabled) return { ok: false, reason: 'disabled' };
    if (this.phase !== 'idle' || this.claimed) return { ok: false, reason: 'in-progress' };
    this.claimed = true;
    try {
      // A look at the origin under way (the hourly one) finishes first.
      if (this.checking) await this.checking;
      const facts = await this.deps.inspect(false);
      this.facts = facts;
      if (facts.refusal === 'not-git') { this.publish(); return { ok: false, reason: 'not-git' }; }
      const s = facts.switchTo;
      if (!s) { this.publish(); return { ok: false, reason: 'not-branch' }; }
      if (s.dirty.length) { this.publish(); return { ok: false, reason: 'dirty', detail: s.dirty.join(', ') }; }
      const r = await this.deps.switchToMain(s.main);
      if (!r.ok) { this.publish(); return { ok: false, reason: 'switch-failed', detail: r.detail }; }
      // The branch moved: show main at once, even if the look at the origin fails. The user acted,
      // so look with `fetch` now, not on the hour.
      this.facts = { ...facts, branch: s.main, switchTo: null, refusal: null, detail: null };
      try {
        this.facts = await this.deps.inspect(true);
        this.checkedAt = this.now();
        this.lookedAt = this.checkedAt;
      } catch {
        this.facts = await this.deps.inspect(false).catch(() => this.facts);
      }
      this.publish();
      return { ok: true };
    } finally {
      this.claimed = false;
    }
  }

  /** «Actualizar», to the commit the page showed (`sha`). */
  async apply(sha: string): Promise<ApplyAnswer> {
    if (!this.deps.enabled) return 'disabled';
    // Claimed before the first await: two confirmed clicks never run two updates on one checkout.
    if (this.phase !== 'idle' || this.claimed) return 'in-progress';
    this.claimed = true;
    try {
      // A look at the origin under way (the hourly one) finishes first.
      if (this.checking) await this.checking;
      const facts = await this.deps.inspect(false);
      this.facts = facts;
      if (facts.refusal) { this.publish(); return facts.refusal; }
      if (!facts.target || !facts.head) { this.publish(); return 'up-to-date'; }
      if (facts.target.sha !== sha) { this.publish(); return 'changed'; }
      // Back to what this process runs, which may be behind the checkout.
      const from = (facts.running ?? facts.head).sha;
      this.pending = { from, to: sha, target: facts.target, forced: false, undos: 0, waits: 0, saved: [], restorable: [], local: facts.local };
      if (facts.target.restart && this.deps.waitingFor().length) this.wait();
      else void this.run();
      return 'ok';
    } finally {
      this.claimed = false;
    }
  }

  /** Stops waiting; only possible while nothing has been touched. */
  cancel(): boolean {
    if (this.phase !== 'waiting') return false;
    this.unwatch();
    this.pending = null;
    this.phase = 'idle';
    this.publish();
    return true;
  }

  /**
   * «Reiniciar Battuta»: a plain restart, so the process runs what the folder has (the
   * way out of «started-dirty» and «started-gone»). The same rule as an update: nothing working, or
   * the page confirmed what gets cut (`force`).
   */
  async relaunch(force: boolean): Promise<RelaunchAnswer> {
    if (!this.deps.enabled) return 'disabled';
    if (this.phase !== 'idle' || this.claimed) return 'in-progress';
    if (!force && this.deps.waitingFor().length) return 'busy';
    this.phase = 'restarting';
    this.step = null;
    this.publish();
    const r = await this.deps.relaunch().catch((e: unknown) => ({ ok: false, detail: String(e) }));
    if (r.ok) return 'ok';
    this.phase = 'idle';
    this.publish();
    return 'failed';
  }

  /** «Reiniciar ya» (the page confirmed what gets cut). */
  async restartNow(): Promise<boolean> {
    const p = this.pending;
    if (!p || this.phase !== 'waiting') return false;
    p.forced = true;
    this.unwatch();
    void this.run();
    return true;
  }

  private wait(): void {
    this.phase = 'waiting';
    this.step = null;
    this.watch();
    this.publish();
  }

  private watch(): void {
    if (this.timer) return;
    this.freeTicks = 0;
    this.lastWaiting = JSON.stringify(this.deps.waitingFor());
    this.timer = setInterval(() => this.tick(), this.deps.pollMs ?? 2000);
    this.timer.unref?.();
  }

  private unwatch(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private tick(): void {
    if (this.phase !== 'waiting') { this.unwatch(); return; }
    const list = this.deps.waitingFor();
    const key = JSON.stringify(list);
    // Free for a few looks in a row, not for one moment between two runs of a routine; and after
    // going back twice it stops trying by itself (only «Reiniciar ya»).
    this.freeTicks = list.length === 0 ? this.freeTicks + 1 : 0;
    const gaveUp = (this.pending?.undos ?? 0) >= MAX_UNDOS;
    if (!gaveUp && this.freeTicks >= FREE_TICKS) { this.unwatch(); void this.run(); return; }
    if (key !== this.lastWaiting) { this.lastWaiting = key; this.publish(); }
  }

  /** Forward, install, build and, if the server changed, restart: all in one go. */
  private async run(): Promise<void> {
    const p = this.pending;
    // Taken synchronously: a tick and «Reiniciar ya» at once still run it once.
    if (!p || (this.phase !== 'idle' && this.phase !== 'waiting')) return;
    this.phase = 'applying';
    const stepTo = (s: SelfUpdateView['step']) => { this.step = s; this.publish(); };
    // Nothing new in the origin: the checkout is already there, and the forward is a
    // no-op; after going back to wait, it puts the checkout back on the commit it had.
    if (p.target.behind > 0) stepTo('pull');
    const ff = await this.deps.fastForward(p.to);
    if (!ff.ok) return this.finish(p, { ok: false, reason: 'pull-failed', detail: ff.detail, rolledBack: false, restarted: null });
    // Refs parked only because `to` was nowhere else: it is in main again, nothing to recover.
    for (const ref of p.restorable.splice(0)) {
      if (await this.deps.unpark(ref, p.to).catch(() => false)) p.saved = p.saved.filter((x) => x !== ref);
    }
    if (p.target.install) {
      stepTo('install');
      const r = await this.deps.install();
      if (!r.ok) return this.rollback(p, 'install-failed', r.detail);
    }
    // A retry after waiting without going back: the page is already built from `to`,
    // and rebuilding it every round under the old server is only churn.
    const built = p.waits > 0 && (await this.deps.pageCommit().catch(() => null)) === p.to;
    if (p.target.build && !built) {
      stepTo('build');
      const r = await this.deps.build();
      if (!r.ok) return this.rollback(p, 'build-failed', r.detail);
    }
    if (!p.target.restart) {
      if (p.target.build) await this.deps.pageBuilt().catch(() => {});
      return this.finish(p, { ok: true, reason: null, detail: '', rolledBack: false, restarted: null });
    }
    // Something started while it applied: the promise is to restart when free, and the old server
    // must not keep running over the new files. Back to where it was, and wait again.
    if (!p.forced && this.deps.waitingFor().length) {
      // «Sin aplicar» with nothing installed: the checkout was already on `to` (pulled by
      // hand) and only web/dist changed. Going back would leave it further back than the user did
      // for as long as it waits: it just waits, and rebuilds when it goes on.
      if (p.target.behind === 0 && !p.target.install) {
        p.waits++;
        if (this.pending === p) this.wait();
        return;
      }
      const back = await this.undo(p);
      if (!back.ok) return this.finish(p, { ok: false, reason: 'rollback-failed', detail: back.detail, rolledBack: false, restarted: null, ...(back.detached !== undefined ? { detached: back.detached } : {}) });
      p.undos++;
      if (this.pending === p) this.wait();
      return;
    }
    this.phase = 'restarting';
    this.step = null;
    this.publish();
    const r = await this.deps.handOver({ from: p.from, to: p.to, install: p.target.install, build: p.target.build, local: p.local });
    if (!r.ok) await this.rollback(p, 'helper-failed', r.detail);
  }

  /**
   * Back to `from` with its dependencies and page. A commit made in the checkout meanwhile (a
   * session working on main) is never thrown away: HEAD is parked on a ref first, named in the
   * detail and on the page, so it can be brought back with `git cherry-pick <to>..<ref>`. The same
   * when main had commits the origin does not (applied as «sin aplicar»): they are only
   * here, so HEAD is parked too, from `from` (`git cherry-pick <from>..<ref>`).
   */
  private async undo(p: Pending): Promise<{ ok: boolean; detail: string; detached?: boolean }> {
    const head = await this.deps.head();
    let note = '';
    if (head !== p.to || p.local) {
      const base = p.local ? p.from : p.to;
      const ref = await this.deps.park(base);
      if (!ref) return { ok: false, detail: `HEAD (${head ?? '?'}) could not be saved; nothing was reset.` };
      p.saved.push(ref);
      if (head === p.to) p.restorable.push(ref);
      const why = head !== p.to ? 'HEAD moved: main had commits on top of the update' : 'main had commits that are not in the origin';
      // A recipe counts from where the saved line meets the origin, as savedRefs does: `from` may
      // be outside main (a rewritten history), and `from..ref` would replay that whole history.
      const recipe = (this.deps.savedBase ? await this.deps.savedBase(p.from, ref).catch(() => null) : null) ?? base;
      note = `${why}; they are saved in ${ref} (git cherry-pick ${recipe.slice(0, 7)}..${ref}).`;
    }
    const back = await this.deps.resetTo(p.from);
    if (!back.ok) return { ok: false, detail: [note, back.detail].filter(Boolean).join('\n\n'), detached: back.detached };
    const again = [p.target.install ? await this.deps.install() : null, p.target.build ? await this.deps.build() : null];
    const bad = again.filter((s) => s && !s.ok).map((s) => s!.detail);
    return { ok: bad.length === 0, detail: [note, ...bad].filter(Boolean).join('\n\n'), detached: back.detached };
  }

  private async rollback(p: Pending, reason: SelfUpdateFailure, detail: string): Promise<void> {
    if (this.pending !== p) return;
    const back = await this.undo(p);
    await this.finish(p, { ok: false, reason: back.ok ? reason : 'rollback-failed', detail: [detail, back.detail].filter(Boolean).join('\n\n'), rolledBack: back.ok, restarted: null, ...(back.detached !== undefined ? { detached: back.detached } : {}) });
  }

  private async finish(p: Pending, r: Omit<SelfUpdateResult, 'from' | 'to' | 'at' | 'seen'>): Promise<void> {
    if (this.pending !== p) return;
    const last: SelfUpdateResult = { ...r, from: p.from, to: p.to, at: this.now(), seen: r.ok && !p.saved.length, saved: [...p.saved] };
    await this.deps.writeResult(last).catch(() => {});
    this.facts = await this.deps.inspect(false).catch(() => this.facts);
    this.last = last;
    this.pending = null;
    this.phase = 'idle';
    this.step = null;
    this.publish();
  }

  stop(): void { this.unwatch(); }
}
