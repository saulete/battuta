import type { ReleaseUpdateView, SelfUpdateWait } from '../shared/api.ts';
import type { ReleaseResult } from '../system/release-switch.ts';

/**
 * «Actualizar» in the app: take the published version the last look found (downloaded and
 * checked whole, release-install.ts), wait until Battuta is free (nothing a restart would cut, for a
 * few looks in a row) or the person says «Reiniciar ya» (the prepared restart runs it), then
 * hand over to the helper, which switches and restarts, and goes back by itself if the new version
 * does not confirm itself. Never without the person asking; only the signed-in page calls it.
 */
export interface ReleaseUpdateDeps {
  /** The app on a computer of one person. */
  enabled: boolean;
  running: string;
  /** The manifest and signature of the version the last look found, if it is `version`. */
  raw: (version: string) => { bytes: Buffer; sig: Buffer } | null;
  install: (bytes: Buffer, sig: Buffer) => Promise<{ version: string; path: string }>;
  waitingFor: () => SelfUpdateWait[];
  /** Starts the helper and stops this Battuta with 0 (launchd does not restart it). */
  handOver: (p: { from: string; to: string }) => Promise<{ ok: boolean; detail: string }>;
  readResult: () => Promise<ReleaseResult | null>;
  writeResult: (r: ReleaseResult) => Promise<void>;
  publish: (v: ReleaseUpdateView) => void;
  pollMs?: number;
}

export type ApplyRelease = 'ok' | 'disabled' | 'in-progress' | 'changed';

/** Why «Actualizar» did not go, in words the page has (the detail stays in the log). */
export function errorKind(message: string): NonNullable<ReleaseUpdateView['error']> {
  if (/not enough free disk/.test(message)) return 'disk';
  if (/under way|busy|is the version that runs/.test(message)) return 'busy';
  if (/helper|no-app-entry/.test(message)) return 'helper';
  if (/does not verify|sha256|sha512|size|tree|VERSION|LAYOUT|packaged\.json|leads out|hard link|setuid|not a file|entries|lacks|no package|leave out|what npm gave|from npm/.test(message)) return 'damaged';
  return 'network';
}

/** «Free» must hold this many looks in a row before switching (a routine that starts every minute). */
const FREE_TICKS = 3;

export class ReleaseUpdate {
  private readonly d: ReleaseUpdateDeps;
  private phase: ReleaseUpdateView['phase'] = 'idle';
  private version: string | null = null;
  private error: ReleaseUpdateView['error'] = null;
  private last: ReleaseResult | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private freeTicks = 0;
  private lastWaiting = '';

  constructor(d: ReleaseUpdateDeps) { this.d = d; }

  view(): ReleaseUpdateView {
    return { enabled: this.d.enabled, phase: this.phase, version: this.version, error: this.error, waitingFor: this.phase === 'waiting' ? this.d.waitingFor() : [], last: this.last };
  }

  private publish(): void { this.d.publish(this.view()); }

  async apply(version: string): Promise<ApplyRelease> {
    if (!this.d.enabled) return 'disabled';
    // Claimed before the first await: two confirmed clicks never take two versions.
    if (this.phase !== 'idle') return 'in-progress';
    const raw = this.d.raw(version);
    if (!raw) return 'changed';
    this.phase = 'downloading';
    this.version = version;
    this.error = null;
    this.publish();
    void (async () => {
      try {
        await this.d.install(raw.bytes, raw.sig);
      } catch (e) {
        this.phase = 'idle';
        const message = e instanceof Error ? e.message : String(e);
        console.error(`release: taking ${version} failed: ${message}`);
        this.error = errorKind(message);
        this.publish();
        return;
      }
      if (this.d.waitingFor().length) this.wait();
      else await this.go();
    })();
    return 'ok';
  }

  /** «Reiniciar ya» (the page confirmed what gets cut, or the prepared restart is done). */
  async restartNow(): Promise<boolean> {
    if (this.phase !== 'waiting') return false;
    this.unwatch();
    await this.go();
    return true;
  }

  /** Stops waiting; nothing was switched (a later «Actualizar» takes the version again). */
  cancel(): boolean {
    if (this.phase !== 'waiting') return false;
    this.unwatch();
    this.phase = 'idle';
    this.version = null;
    this.publish();
    return true;
  }

  private wait(): void {
    this.phase = 'waiting';
    this.freeTicks = 0;
    this.lastWaiting = JSON.stringify(this.d.waitingFor());
    this.timer = setInterval(() => this.tick(), this.d.pollMs ?? 2000);
    this.timer.unref?.();
    this.publish();
  }

  private unwatch(): void { if (this.timer) clearInterval(this.timer); this.timer = null; }

  private tick(): void {
    if (this.phase !== 'waiting') { this.unwatch(); return; }
    const list = this.d.waitingFor();
    this.freeTicks = list.length === 0 ? this.freeTicks + 1 : 0;
    if (this.freeTicks >= FREE_TICKS) { this.unwatch(); void this.go(); return; }
    const key = JSON.stringify(list);
    if (key !== this.lastWaiting) { this.lastWaiting = key; this.publish(); }
  }

  private async go(): Promise<void> {
    if (this.phase === 'restarting' || !this.version) return;
    this.phase = 'restarting';
    this.publish();
    const r = await this.d.handOver({ from: this.d.running, to: this.version }).catch((e: unknown) => ({ ok: false, detail: String(e) }));
    if (r.ok) return;
    this.phase = 'idle';
    console.error(`release: the switch did not start: ${r.detail}`);
    this.error = r.detail === 'busy' ? 'busy' : 'helper';
    this.publish();
  }

  /** What the last switch left (the helper, or the version that went back). */
  async refreshLast(): Promise<void> {
    const r = await this.d.readResult().catch(() => null);
    if (JSON.stringify(r) === JSON.stringify(this.last)) return;
    this.last = r;
    this.publish();
  }

  async seen(): Promise<void> {
    if (!this.last || this.last.seen) return;
    this.last = { ...this.last, seen: true };
    await this.d.writeResult(this.last);
    this.publish();
  }

  stop(): void { this.unwatch(); }
}
