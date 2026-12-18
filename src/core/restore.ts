import { z } from 'zod';
import { COPY_NAME } from '../shared/backup-rules.ts';
import type { RestoreDoneView, RestoreProblemCode, RestoreSummaryView, RestoreView } from '../shared/api.ts';

export type { RestoreDoneView, RestoreProblemCode, RestoreSummaryView, RestoreView };

/**
 * Restoring a backup (spec 4 «Copias de seguridad»): choose a copy, type its password, check it
 * whole, see what it brings and what it replaces, and confirm. Applying it happens at the next start,
 * before anything reads the data folder (system/restore-apply.ts); the page then restarts Battuta
 * with the usual prepared restart. The rules live here; staging, the summary and the files are given.
 *
 * - One copy is checked at a time; a new check, a cancel or a failure drops the one before.
 * - The password is used for that check and never kept.
 * - Nothing in the data folder changes until the restart, and a check can always be cancelled.
 */
export const RestoreCheckSchema = z.object({
  name: z.string().regex(COPY_NAME),
  /** Desktop: a copy in a folder other than the backups' one, chosen with the folder picker. */
  folder: z.string().min(1).max(4096).optional(),
  password: z.string().min(1).max(256),
}).strict();

export interface RestoreDeps {
  /** Where the named copy is: the backups' folder, or (desktop) another folder already checked. Null when not one of ours. */
  locate(name: string, folder?: string): Promise<string | null>;
  /** Decrypts and checks the copy whole into a new staging folder; its summary. Throws with `code`. */
  stage(file: string, password: string, id: string, signal: AbortSignal): Promise<RestoreSummaryView>;
  /** Removes every staging folder. */
  dropStaging(): Promise<void>;
  /** Writes the note the next start applies; removes it. */
  writePending(id: string): Promise<void>;
  dropPending(): Promise<void>;
  newId(): string;
  /** The last restore applied at start, said once in Ajustes. */
  done(): Promise<RestoreDoneView | null>;
  publish(v: RestoreView): void;
  log?(m: string): void;
}

export class Restore {
  private view: RestoreView = { phase: 'idle', done: null };
  private id: string | null = null;
  private turn = 0;
  private running: AbortController | null = null;
  private readonly d: RestoreDeps;
  constructor(d: RestoreDeps) { this.d = d; }

  /** After the start applied (or finished) any pending restore: what the last one did. */
  async load(): Promise<void> {
    this.view = { phase: 'idle', done: await this.d.done().catch(() => null) };
  }

  state(): RestoreView { return this.view; }

  private set(v: RestoreView): void { this.view = v; this.d.publish(v); }

  /** Starts checking a copy; the answer comes through `publish`. */
  async check(b: z.infer<typeof RestoreCheckSchema>): Promise<{ ok: true } | { ok: false; reason: 'busy' | 'not-found' }> {
    if (this.view.phase === 'checking' || this.view.phase === 'pending') return { ok: false, reason: 'busy' };
    // Taken before any wait: two checks at once never both start.
    const turn = ++this.turn;
    const done = this.view.done;
    this.set({ phase: 'checking', name: b.name, done });
    const file = await this.d.locate(b.name, b.folder);
    if (!file) { if (turn === this.turn) this.set({ phase: 'idle', done }); return { ok: false, reason: 'not-found' }; }
    await this.d.dropStaging().catch(() => {});
    const id = this.d.newId();
    this.id = id;
    const ctl = new AbortController();
    this.running = ctl;
    void this.d.stage(file, b.password, id, ctl.signal).finally(() => { if (this.running === ctl) this.running = null; }).then(
      (summary) => { if (turn === this.turn) this.set({ phase: 'ready', name: b.name, summary, done }); },
      async (e: unknown) => {
        if (turn !== this.turn) return;
        const code = (e as { code?: string })?.code;
        const known: RestoreProblemCode[] = ['not-a-copy', 'newer', 'wrong-password', 'damaged', 'unsafe', 'no-room'];
        if (!known.includes(code as RestoreProblemCode)) this.d.log?.(`restore: check failed: ${e instanceof Error ? e.message : String(e)}`);
        this.id = null;
        await this.d.dropStaging().catch(() => {});
        this.set({ phase: 'failed', name: b.name, code: known.includes(code as RestoreProblemCode) ? code as RestoreProblemCode : 'failed', done });
      },
    );
    return { ok: true };
  }

  /** Drops the checked copy, or the pending restore before the restart. */
  async cancel(): Promise<void> {
    this.turn++;
    this.running?.abort();
    this.running = null;
    this.id = null;
    await this.d.dropPending().catch(() => {});
    await this.d.dropStaging().catch(() => {});
    this.set({ phase: 'idle', done: this.view.done });
  }

  /** The checked copy is applied at the next start: the page restarts Battuta after this. */
  async confirm(): Promise<{ ok: true } | { ok: false; reason: 'not-ready' }> {
    if (this.view.phase !== 'ready' || !this.id) return { ok: false, reason: 'not-ready' };
    await this.d.writePending(this.id);
    this.set({ phase: 'pending', name: this.view.name, summary: this.view.summary, done: this.view.done });
    return { ok: true };
  }

  /** «Entendido» on the result of the last restore. */
  async seen(clear: () => Promise<void>): Promise<void> {
    await clear().catch(() => {});
    this.view = { ...this.view, done: null };
    this.d.publish(this.view);
  }
}
