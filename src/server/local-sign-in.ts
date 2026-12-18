import { randomBytes, randomInt } from 'node:crypto';
import { safeEqual } from './auth.ts';
import type { DialogAnswer } from '../system/confirm-dialog.ts';

/**
 * «Entrar en este equipo» (spec 4): the turn and its limits, in memory only (a restart forgets
 * everything and gives nothing).
 *
 * - One request at a time; five every ten minutes, the ones said no to included. What the routes
 *   refuse before (another origin, account or machine) never reaches here.
 * - The question shows four digits the page shows too, so the person can tell it is theirs.
 * - The request's id is what hands over the session, so it is a secret: random and long like the
 *   one-time code, good for one handing over, and dead with the question.
 * - The question opens when the page waits for it (`wait`), so its answer always has someone to go
 *   to, however quick. A request nobody waits for within fifteen seconds opens nothing and frees the turn.
 * - A question that cannot be shown turns the button off for five minutes, then it is tried again.
 */
export const LOCAL_SIGN_IN = { attempts: 5, windowMs: 10 * 60_000, retryMs: 5 * 60_000, claimMs: 15_000 } as const;

export type LocalStart = { ok: true; id: string; digits: string } | { ok: false; error: 'busy' | 'too-many' | 'unavailable' };
export type LocalWait = { ok: true; session: string } | { ok: false; error: 'no-request' | 'denied' | 'timeout' | 'unavailable' | 'cancelled' };

export interface LocalSignInDeps {
  /** Shows the question with these digits; `signal` closes it. */
  dialog: (digits: string, signal: AbortSignal) => Promise<DialogAnswer>;
  /** A new page session, the same one the one-time code gives. */
  issue: () => string;
  now?: () => number;
}

/** Only a desktop Battuta of one person: never in a container, at a public address or with any extension. */
export function localSignInEnabled(o: { container: boolean; publicOrigin: string | undefined; extension: boolean; onePersonSignIn: boolean | undefined }): boolean {
  return !o.container && !o.publicOrigin && !o.extension && o.onePersonSignIn !== false;
}

interface Pending { id: string; digits: string; at: number; claimed: boolean; stop: AbortController }

export class LocalSignIn {
  private pending: Pending | null = null;
  private opened: number[] = [];
  private offUntil = 0;
  private readonly now: () => number;
  private readonly deps: LocalSignInDeps;

  constructor(deps: LocalSignInDeps) {
    this.deps = deps;
    this.now = deps.now ?? Date.now;
  }

  /** False for a while after a question could not be shown. */
  usable(): boolean {
    return this.now() >= this.offUntil;
  }

  /** The request in the turn; one nobody claimed in time is dropped. */
  private current(): Pending | null {
    const p = this.pending;
    if (p && !p.claimed && this.now() - p.at >= LOCAL_SIGN_IN.claimMs) this.pending = null;
    return this.pending;
  }

  start(): LocalStart {
    const now = this.now();
    if (!this.usable()) return { ok: false, error: 'unavailable' };
    if (this.current()) return { ok: false, error: 'busy' };
    this.opened = this.opened.filter((t) => now - t < LOCAL_SIGN_IN.windowMs);
    if (this.opened.length >= LOCAL_SIGN_IN.attempts) return { ok: false, error: 'too-many' };
    this.opened.push(now);
    const id = randomBytes(18).toString('base64url');
    const digits = String(randomInt(0, 10_000)).padStart(4, '0');
    this.pending = { id, digits, at: now, claimed: false, stop: new AbortController() };
    return { ok: true, id, digits };
  }

  /**
   * Opens the question of the request `id` and waits for its answer; `signal` is the page going
   * away, which closes it. The question opens before anything is awaited.
   */
  async wait(id: unknown, signal: AbortSignal): Promise<LocalWait> {
    const p = this.current();
    if (!p || p.claimed || typeof id !== 'string' || !safeEqual(id, p.id)) return { ok: false, error: 'no-request' };
    p.claimed = true;
    if (signal.aborted) { this.pending = null; return { ok: false, error: 'cancelled' }; }
    const gone = () => p.stop.abort();
    signal.addEventListener('abort', gone, { once: true });
    let a: DialogAnswer;
    try {
      a = await this.deps.dialog(p.digits, p.stop.signal).catch((): DialogAnswer => 'unavailable');
    } finally {
      signal.removeEventListener('abort', gone);
      // The id dies with the question.
      if (this.pending === p) this.pending = null;
    }
    if (p.stop.signal.aborted) return { ok: false, error: 'cancelled' };
    if (a === 'allow') return { ok: true, session: this.deps.issue() };
    if (a === 'unavailable') this.offUntil = this.now() + LOCAL_SIGN_IN.retryMs;
    return { ok: false, error: a === 'deny' ? 'denied' : a };
  }

  /** Battuta closes: the question goes with it, and its answer gives nothing. */
  close(): void {
    this.pending?.stop.abort();
    this.pending = null;
  }
}
