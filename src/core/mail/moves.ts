import { randomBytes } from 'node:crypto';
import type { MailMoveLabel, MailMoveView } from '../../shared/mail.ts';
import { mailLabelOf, type MailLabel } from '../../shared/mail-labels.ts';
import type { MailStore } from './store.ts';

/** Who moved a thread by hand; `name` is for the screens and the hook, `id` for the record. */
export interface MailMoveBy { id: string; name?: string }

/** What a committed move tells the rest of the server: the labels, the threads and when. */
export interface MailMoveThread {
  account: string;
  thread: string;
  root: string;
  messages: number;
  /** `auth` or `blocked` when the rule that set the category still guards this thread. */
  guarded: 'auth' | 'blocked' | null;
  /** The thread's label before the move; out of Spam only when it was `spam`. */
  from: MailLabel | null;
}

export interface MailMoveCommitted {
  /** The move's id, the one its marks still carry while the hook runs. */
  id: string;
  at: number;
  label: MailMoveLabel;
  by: MailMoveBy;
  /** The ids of the messages the move took; a message that arrived later is not one. */
  messages: string[];
  threads: MailMoveThread[];
}

export interface MailMovesDeps {
  store: MailStore;
  now?: () => number;
  /** The window to undo, 15 s by default; tests make it shorter. */
  windowMs?: number;
  /** The longest a bar can hold the window with the pointer or the focus, 60 s by default. */
  holdMaxMs?: number;
  /** Tests: the timer. */
  schedule?: (fn: () => void, ms: number) => () => void;
  /**
   * The undo window closed and the move is kept. The service moves a thread labelled Spam to the
   * account's spam folder and returns it to the inbox when the label is no longer Spam; `guarded`
   * says that nothing learned from that thread may rescue a sender the rules did not verify or one
   * the person blocked.
   */
  onCommit?: (move: MailMoveCommitted) => void | Promise<void>;
  log?: (line: string) => void;
}

export class MailMoveError extends Error {
  readonly code: 'not-found' | 'label' | 'no-store';
  constructor(code: MailMoveError['code'], detail?: string) {
    super(detail ? `${code}: ${detail}` : code);
    this.name = 'MailMoveError';
    this.code = code;
  }
}

interface MarkSnapshot {
  id: string;
  category: string;
  important: boolean;
  manual: boolean;
  manualLabel: string | null;
  movedAt: number;
  movedBy: string | null;
  movedByName: string | null;
  classify: string;
  /** «Los otros N son normales» moved it: later learning leaves it out. */
  bulk: boolean;
  notified: boolean;
  movePendingUntil: number;
  moveId: string | null;
  /** The label the thread had before this move. */
  from: MailLabel;
  /** What a previous spam move left on the mark, restored by an undo. */
  moveFrom: MailLabel | null;
  moveFolder: string | null;
  moveUid: number;
  moveUidValidity: number;
  moveMessageId: string | null;
  moveSize: number;
  moveReceivedAt: number;
}

interface PendingMove {
  id: string;
  label: MailMoveLabel;
  by: MailMoveBy;
  at: number;
  expiresAt: number;
  /** Milliseconds left when it is held; the window when it is not. */
  remaining: number;
  held: boolean;
  timer: (() => void) | null;
  holdTimer: (() => void) | null;
  marks: MarkSnapshot[];
  threads: MailMoveThread[];
}

/**
 * Manual moves with one undo window. The move is written now, so the list answers at once; the
 * window only decides whether it is kept. The category the rules wrote (`auth`, `blocked`, `list`…)
 * is never overwritten: the person's label goes in `manualLabel`, so the row keeps its warning.
 * Undo writes back every mark exactly as it was, and only when the mark is still the one this move
 * left (a later move in another tab is not touched). When the window closes, the move is committed:
 * that is where the service moves a Spam-labelled thread to the account's spam folder, and where
 * the learning from the person's decisions is written; `guarded` marks what must never be learned.
 */
export class MailMoves {
  private readonly d: MailMovesDeps;
  private readonly now: () => number;
  private readonly windowMs: number;
  private readonly holdMaxMs: number;
  private readonly schedule: (fn: () => void, ms: number) => () => void;
  private readonly pending = new Map<string, PendingMove>();
  private recovered = false;
  private readonly running = new Set<Promise<void>>();
  /** Goes up at each `stop()`: work that began before it confirms nothing new after it. */
  private generation = 0;

  constructor(d: MailMovesDeps) {
    this.d = d;
    this.now = d.now ?? Date.now;
    this.windowMs = Math.max(1, d.windowMs ?? 15_000);
    this.holdMaxMs = Math.max(1, d.holdMaxMs ?? 60_000);
    this.schedule = d.schedule ?? timer;
  }

  /** Moves every thread named by its root row, with the label; returns the handle to undo it. */
  async move(ids: string[], label: MailMoveLabel, by: MailMoveBy, o: { bulk?: boolean } = {}): Promise<MailMoveView> {
    if (!(label in LABELS)) throw new MailMoveError('label');
    const roots = [...new Set(ids.map((id) => id.trim()).filter(Boolean))];
    if (!roots.length) throw new MailMoveError('not-found');
    const generation = this.generation;
    const seen = new Set<string>();
    const marks: MarkSnapshot[] = [];
    const threads: MailMoveThread[] = [];
    for (const root of roots) {
      const message = await this.d.store.message(root);
      if (!message) continue;
      const account = String(message.data.account ?? '');
      const key = String(message.data.threadKey ?? '');
      const items = key
        ? await this.d.store.thread(account, key, 'latest')
        : [{ message, mark: await this.d.store.mark(root) }];
      const identity = `${account}\0${key || root}`;
      if (seen.has(identity)) continue;
      seen.add(identity);
      const found = items.filter((item) => item.mark);
      if (!found.length) continue;
      const current: MarkSnapshot[] = [];
      for (const item of found) {
        const data = item.mark!.data;
        current.push({
          id: item.message.id,
          category: typeof data.category === 'string' && data.category ? data.category : 'normal',
          important: data.important === true,
          manual: data.manual === true,
          manualLabel: typeof data.manualLabel === 'string' ? data.manualLabel : null,
          movedAt: Number(data.movedAt ?? 0),
          movedBy: typeof data.movedBy === 'string' ? data.movedBy : null,
          movedByName: typeof data.movedByName === 'string' ? data.movedByName : null,
          classify: typeof data.classify === 'string' && data.classify ? data.classify : 'skipped',
          bulk: data.bulk === true,
          notified: item.message.data.notified === true,
          movePendingUntil: Number(data.movePendingUntil ?? 0),
          moveId: typeof data.moveId === 'string' ? data.moveId : null,
          from: mailLabelOf(data.category, data.manualLabel).label,
          moveFrom: labelOf(data.moveFrom),
          moveFolder: typeof data.moveFolder === 'string' && data.moveFolder ? data.moveFolder : null,
          moveUid: Number(data.moveUid ?? 0),
          moveUidValidity: Number(data.moveUidValidity ?? 0),
          moveMessageId: typeof data.moveMessageId === 'string' && data.moveMessageId ? data.moveMessageId : null,
          moveSize: Number(data.moveSize ?? 0),
          moveReceivedAt: Number(data.moveReceivedAt ?? 0),
        });
      }
      marks.push(...current);
      threads.push({
        account,
        thread: key,
        root,
        messages: items.length,
        guarded: current.some((mark) => mark.category === 'blocked') ? 'blocked'
          : current.some((mark) => mark.category === 'auth') ? 'auth' : null,
        from: current[0]?.from ?? null,
      });
    }
    if (!marks.length) throw new MailMoveError('not-found');
    const at = this.now();
    const id = randomBytes(18).toString('base64url');
    const expiresAt = at + this.windowMs;
    await this.d.store.markMany(marks.map((mark) => ({
      id: mark.id,
      data: {
        important: label === 'important',
        manual: true,
        manualLabel: label,
        movedAt: at,
        movedBy: by.id,
        movedByName: by.name ?? null,
        classify: 'skipped',
        bulk: o.bulk === true,
        moveId: id,
        movePendingUntil: expiresAt,
        moveFrom: mark.from,
      },
    })));
    await this.d.store.setNotified(marks.map((mark) => mark.id));
    const move: PendingMove = {
      id, label, by, at, expiresAt,
      remaining: this.windowMs,
      held: false,
      timer: null,
      holdTimer: null,
      marks,
      threads,
    };
    // A stop came while the marks were written: the window is not armed on a stopped instance, and
    // the marks stay pending for `recover()` on the next start.
    if (generation !== this.generation) return this.view(move);
    this.pending.set(move.id, move);
    this.arm(move, this.windowMs);
    return this.view(move);
  }

  /** Undoes a move exactly, newest movement first at the caller, and only if the marks are still its. */
  async undo(id: string): Promise<boolean> {
    const move = this.pending.get(id);
    if (!move) return false;
    this.cancel(move);
    this.pending.delete(id);
    const restored: MarkSnapshot[] = [];
    for (const mark of move.marks) {
      const current = await this.d.store.mark(mark.id);
      if (!current || !this.isStillMine(current.data, move)) continue;
      restored.push(mark);
    }
    if (restored.length) {
      await this.d.store.markMany(restored.map((mark) => ({
        id: mark.id,
        data: {
          category: mark.category,
          important: mark.important,
          manual: mark.manual,
          manualLabel: mark.manualLabel,
          movedAt: mark.movedAt,
          movedBy: mark.movedBy,
          movedByName: mark.movedByName,
          classify: mark.classify,
          bulk: mark.bulk,
          moveId: mark.moveId && this.pending.has(mark.moveId) ? mark.moveId : null,
          movePendingUntil: mark.moveId && this.pending.has(mark.moveId) ? mark.movePendingUntil : 0,
          moveFrom: mark.moveFrom,
          moveFolder: mark.moveFolder,
          moveUid: mark.moveUid,
          moveUidValidity: mark.moveUidValidity,
          moveMessageId: mark.moveMessageId,
          moveSize: mark.moveSize,
          moveReceivedAt: mark.moveReceivedAt,
        },
      })));
      for (const mark of restored) if (!mark.notified) await this.d.store.setNotified([mark.id], false);
    }
    return true;
  }

  /** The pointer or the focus is on the undo bar: the window waits, but never more than `holdMaxMs`. */
  hold(id: string): boolean {
    const move = this.pending.get(id);
    if (!move || move.held) return false;
    move.remaining = Math.max(0, move.expiresAt - this.now());
    this.cancel(move);
    move.held = true;
    move.holdTimer = this.schedule(() => {
      move.holdTimer = null;
      if (move.held) this.launch(move);
    }, this.holdMaxMs);
    return true;
  }

  /** It left the bar: the window goes on with what was left. */
  resume(id: string): boolean {
    const move = this.pending.get(id);
    if (!move || !move.held) return false;
    move.held = false;
    this.cancel(move);
    this.arm(move, move.remaining);
    return true;
  }

  /** Another move joined the bar: this one gets the whole window again, and expires with the last. */
  keep(id: string): boolean {
    const move = this.pending.get(id);
    if (!move) return false;
    move.remaining = this.windowMs;
    if (move.held) {
      // The cap of the pause keeps running: a tab cannot hold it forever with this call.
      move.expiresAt = this.now() + this.windowMs;
      return true;
    }
    this.cancel(move);
    this.arm(move, this.windowMs);
    return true;
  }

  /** A restart confirms what was left pending, once, and clears the mark so it never repeats. */
  async recover(): Promise<number> {
    if (this.recovered) return 0;
    this.recovered = true;
    const generation = this.generation;
    const rows = await this.d.store.pendingMoves();
    const groups = new Map<string, { label: MailMoveLabel; by: MailMoveBy; ids: string[]; threads: MailMoveThread[] }>();
    for (const row of rows) {
      const id = typeof row.data.moveId === 'string' ? row.data.moveId : '';
      if (!id) continue;
      const label = row.data.manualLabel;
      if (label !== 'important' && label !== 'normal' && label !== 'bulletin' && label !== 'spam') continue;
      const group = groups.get(id) ?? { label, by: byOf(row.data), ids: [], threads: [] };
      group.ids.push(row.id);
      const account = String(row.data.account ?? '');
      const thread = String(row.data.threadKey ?? '');
      const current = group.threads.find((t) => t.account === account && t.thread === thread);
      if (current) {
        current.messages++;
        if (row.data.category === 'blocked') current.guarded = 'blocked';
        else if (row.data.category === 'auth' && !current.guarded) current.guarded = 'auth';
      } else group.threads.push({
        account, thread, root: String(row.data.message ?? row.id), messages: 1,
        guarded: row.data.category === 'blocked' ? 'blocked' : row.data.category === 'auth' ? 'auth' : null,
        from: labelOf(row.data.moveFrom),
      });
      groups.set(id, group);
    }
    let count = 0;
    for (const [id, group] of groups) {
      // A stop in the middle leaves the groups not yet confirmed pending for the next start.
      if (generation !== this.generation) break;
      await this.commitLike({
        id, label: group.label, by: group.by, at: this.now(), expiresAt: this.now(), remaining: 0,
        held: false, timer: null, holdTimer: null, marks: [], threads: group.threads,
      }, group.ids);
      count++;
    }
    return count;
  }

  /**
   * The mail module stopped in order: the open windows keep their marks and are left pending for
   * `recover()` on the next start. Nothing is sent to the server here, so a stop never becomes the
   * moment a Spam move goes to the mailbox. A commit already running finishes first: its last
   * writes still find the store open when the owner closes it after the stop.
   */
  async stop(): Promise<void> {
    this.generation++;
    for (const move of [...this.pending.values()]) this.cancel(move);
    this.pending.clear();
    while (this.running.size) await Promise.allSettled([...this.running]);
  }

  private view(move: PendingMove): MailMoveView {
    return {
      id: move.id,
      label: move.label,
      threads: move.threads.length,
      at: move.at,
      expiresAt: move.expiresAt,
    };
  }

  private arm(move: PendingMove, ms: number): void {
    this.cancel(move);
    move.remaining = Math.max(0, ms);
    move.expiresAt = this.now() + move.remaining;
    move.timer = this.schedule(() => {
      move.timer = null;
      this.launch(move);
    }, move.remaining);
  }

  private cancel(move: PendingMove): void {
    move.timer?.();
    move.timer = null;
    move.holdTimer?.();
    move.holdTimer = null;
  }

  /** The moment to undo passed: the move stays, and the hook for the next steps runs once. */
  private async commit(move: PendingMove): Promise<void> {
    if (!this.pending.delete(move.id)) return;
    await this.commitLike(move, move.marks.map((mark) => mark.id));
  }

  /** A timer closed the window: the commit runs on its own, and a failure is logged, never left unhandled. */
  private launch(move: PendingMove): void {
    this.commit(move).catch((e: unknown) => {
      (this.d.log ?? console.error)(`mail move ${move.id}: ${e instanceof Error ? e.message : String(e)}`);
    });
  }

  /** Every commit, from a timer or from `recover()`, is kept until it ends, so `stop()` can wait for it. */
  private commitLike(move: PendingMove, ids: string[]): Promise<void> {
    const run: Promise<void> = this.commitNow(move, ids).finally(() => { this.running.delete(run); });
    this.running.add(run);
    return run;
  }

  private async commitNow(move: PendingMove, ids: string[]): Promise<void> {
    this.cancel(move);
    let alive = false;
    for (const id of ids) {
      const current = await this.d.store.mark(id);
      if (current && current.data.moveId === move.id) { alive = true; break; }
    }
    // A later move in another tab already replaced every mark: this one confirms nothing.
    if (!alive) return;
    try {
      await this.d.onCommit?.({ id: move.id, at: this.now(), label: move.label, by: move.by, messages: [...ids], threads: move.threads });
    } catch (e) {
      this.d.log?.(`mail move ${move.id}: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      const cleared: string[] = [];
      for (const id of ids) {
        const current = await this.d.store.mark(id);
        if (current && current.data.moveId === move.id) cleared.push(id);
      }
      if (cleared.length) {
        await this.d.store.markMany(cleared.map((id) => ({ id, data: { moveId: null, movePendingUntil: 0, moveFrom: null } })));
      }
    }
  }

  /** Whether this mark is still exactly the one the move left: another tab may have moved it since. */
  private isStillMine(data: Record<string, unknown>, move: PendingMove): boolean {
    return data.moveId === move.id
      && data.manual === true
      && data.manualLabel === move.label
      && data.movedAt === move.at
      && data.movedBy === move.by.id
      && (data.movedByName ?? null) === (move.by.name ?? null)
      && data.classify === 'skipped'
      && data.important === (move.label === 'important');
  }
}

const LABELS: Record<MailMoveLabel, true> = { important: true, normal: true, bulletin: true, spam: true };

/** The person a pending mark says moved it, or the app when an old mark lost the name. */
function byOf(data: Record<string, unknown>): MailMoveBy {
  const id = typeof data.movedBy === 'string' && data.movedBy ? data.movedBy : 'mail';
  const name = typeof data.movedByName === 'string' && data.movedByName ? data.movedByName : undefined;
  return { id, ...(name ? { name } : {}) };
}

/** A label read from a mark, or null when an older mark did not write it. */
function labelOf(value: unknown): MailLabel | null {
  return value === 'important' || value === 'normal' || value === 'bulletin' || value === 'spam' ? value : null;
}

function timer(fn: () => void, ms: number): () => void {
  const t = setTimeout(fn, ms);
  t.unref?.();
  return () => clearTimeout(t);
}
