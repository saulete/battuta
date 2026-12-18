import { compareVersions, packageFor, parseVersion, LAYOUT } from '../system/release-manifest.ts';
import { releasePage, type ReleaseLook } from '../system/releases.ts';
import type { ReleaseAvailable, ReleaseView } from '../shared/api.ts';

export type { ReleaseLook };

/**
 * Published versions: whether there is one newer than the version that runs. The app and a
 * container look about once an hour, a few minutes after starting and then with a random margin, so
 * many installs do not ask at the same second; a checkout with git never looks (it follows main as
 * before, core/self-update.ts). Looking only reads: nothing is downloaded here. One look per process
 * (one per person's Battuta), shared by all its tabs, and never more often than once a minute.
 *
 * Off with BATTUTA_UPDATE_CHECK=0 (whoever runs it: a server's administrator), or with the switch in
 * Ajustes (the app on a computer of one person). The look itself is passed in: system/releases.ts,
 * with the keys of the code. A build with no trusted keys in the code (one published before releases
 * were signed) never looks either: nothing could verify the answer, so it says, as `off: 'unsigned'`,
 * that it does not look by itself, instead of failing every hour.
 */
export interface ReleaseCheckDeps {
  /** What runs: the app, a container, or null for a checkout with git. */
  mode: 'app' | 'container' | null;
  /** Whether the code carries trusted keys (RELEASE_KEYS): without them it never looks. */
  signed: boolean;
  envOff: boolean;
  settingOn: () => boolean;
  /** Whether this Battuta may change the switch: the app, on a computer of one person. */
  canSwitch: boolean;
  running: string;
  platform: string;
  arch: string;
  look: (signal: AbortSignal) => Promise<ReleaseLook>;
  /** The versions that failed on this computer (release-install.ts): never offered again. */
  failed?: () => Promise<string[]>;
  publish: (v: Omit<ReleaseView, 'dismissed'>) => void;
  now?: () => number;
}

/** The delay to the next look: 2–5 minutes after starting, then 55–65 minutes. */
export function nextDelay(first: boolean, random: () => number = Math.random): number {
  const r = Math.min(Math.max(random(), 0), 1);
  return first ? 2 * 60_000 + Math.round(r * 3 * 60_000) : 55 * 60_000 + Math.round(r * 10 * 60_000);
}

/** A look a moment ago is the answer: «Buscar ahora» pressed in a loop asks GitHub once a minute at most. */
const FLOOR_MS = 60_000;

export class ReleaseCheck {
  private readonly d: ReleaseCheckDeps;
  private readonly mode: ReleaseCheckDeps['mode'];
  private found: ReleaseAvailable | null = null;
  private failedHere: string | null = null;
  /** The signed manifest of what was found, for «Actualizar» (never sent to the page). */
  private raw: { version: string; bytes: Buffer; sig: Buffer } | null = null;
  private damaged: string | null = null;
  private result: ReleaseView['result'] = null;
  private checkedAt: number | null = null;
  private inFlight: Promise<void> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private isStopped = false;
  private readonly abort = new AbortController();

  /** Battuta closed: nothing more is looked at or said. */
  get stopped(): boolean { return this.isStopped; }

  constructor(d: ReleaseCheckDeps) {
    this.d = d;
    // A version that is not x.y.z (a build without its number) cannot be compared: it does not look.
    this.mode = parseVersion(d.running) ? d.mode : null;
  }

  private now(): number { return (this.d.now ?? Date.now)(); }

  private off(): ReleaseView['off'] {
    if (!this.mode) return null;
    // Before the variable and the switch: neither of them could make it look.
    if (!this.d.signed) return 'unsigned';
    if (this.d.envOff) return 'env';
    // The switch counts only where it can be changed: a saved «off» never hides the look on an app
    // that became shared, where nobody could turn it on again.
    if (this.mode === 'app' && this.d.canSwitch && !this.d.settingOn()) return 'setting';
    return null;
  }

  private enabled(): boolean { return !!this.mode && this.off() === null; }

  /** The signed manifest and signature of the version found, if it is `version` and can be taken by updating. */
  rawFor(version: string): { bytes: Buffer; sig: Buffer } | null {
    if (!this.enabled() || this.found?.version !== version || this.found.action !== 'update' || this.raw?.version !== version) return null;
    return { bytes: this.raw.bytes, sig: this.raw.sig };
  }

  view(): Omit<ReleaseView, 'dismissed'> {
    const enabled = this.enabled();
    return {
      mode: this.mode, enabled, off: this.off(), canSwitch: this.mode === 'app' && this.d.canSwitch && this.d.signed && !this.d.envOff,
      running: this.d.running, checkedAt: enabled ? this.checkedAt : null, checking: this.inFlight !== null,
      result: enabled ? this.result : null, available: enabled ? this.found : null,
      failedHere: enabled ? this.failedHere : null, damaged: this.damaged,
    };
  }

  private publish(): void { if (!this.isStopped) this.d.publish(this.view()); }

  /** What to do with a newer version here. */
  private action(m: Extract<ReleaseLook, { kind: 'newer' }>['manifest']): ReleaseAvailable['action'] {
    if (this.mode === 'container') return 'notify';
    if (m.layout > LAYOUT) return 'installer';
    if (m.minFrom && compareVersions(this.d.running, m.minFrom) < 0) return 'installer';
    if (!packageFor(m, this.d.platform, this.d.arch)) return 'installer';
    return 'update';
  }

  /** Looks now (or joins the look under way, or gives the one of a moment ago). Off: nothing is asked. */
  async check(): Promise<Omit<ReleaseView, 'dismissed'>> {
    if (!this.enabled() || this.isStopped) return this.view();
    if (!this.inFlight && this.checkedAt !== null && this.now() - this.checkedAt < FLOOR_MS) return this.view();
    if (!this.inFlight) {
      this.inFlight = (async () => {
        try {
          const r = await this.d.look(this.abort.signal).catch((): ReleaseLook => ({ kind: 'failed', reason: 'network' }));
          const failed = r.kind === 'newer' ? await (this.d.failed?.() ?? Promise.resolve([])).catch(() => [] as string[]) : [];
          if (r.kind === 'newer' && failed.includes(r.manifest.version)) {
            // It did not come up on this computer before: said, never offered again.
            this.found = null;
            this.failedHere = r.manifest.version;
            this.result = 'none';
          } else if (r.kind === 'newer') {
            this.failedHere = null;
            const m = r.manifest;
            this.found = { version: m.version, date: m.date, notes: { es: m.notes.es, en: m.notes.en }, url: releasePage(m.version), action: this.action(m) };
            this.raw = r.bytes && r.sig ? { version: m.version, bytes: r.bytes, sig: r.sig } : null;
            this.result = 'found';
          } else if (r.kind === 'none') {
            this.raw = null;
            this.found = null;
            this.failedHere = null;
            this.result = 'none';
          } else {
            // A failure keeps what was found, and says only that it could not look: never «nothing new».
            this.result = 'failed';
          }
        } catch {
          this.result = 'failed';
        }
        this.checkedAt = this.now();
      })();
      this.publish();
      try { await this.inFlight; } finally { this.inFlight = null; }
      this.publish();
    } else {
      await this.inFlight;
    }
    return this.view();
  }

  /** The switch changed: turned off, what was found is forgotten; turned on, it looks. */
  changed(): void {
    if (!this.enabled()) { this.found = null; this.result = null; }
    this.publish();
    if (this.enabled()) void this.check().catch(() => {});
  }

  start(random: () => number = Math.random): void {
    if (!this.mode || !this.d.signed || this.d.envOff || this.timer || this.isStopped) return;
    const tick = (first: boolean) => {
      if (this.isStopped) return;
      this.timer = setTimeout(() => { void this.check().catch(() => {}).finally(() => tick(false)); }, nextDelay(first, random));
      this.timer.unref?.();
    };
    tick(true);
  }

  /** The version that runs no longer is what was signed (checked after the start): said in Ajustes. */
  setDamaged(version: string | null): void {
    this.damaged = version;
    this.publish();
  }

  /** Battuta closes: no more looks, the one under way is cut, and nothing more is published. */
  stop(): void {
    this.isStopped = true;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.abort.abort();
  }
}
