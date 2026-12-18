/**
 * The cap on a coordinator session (spec 6): at most `max` messages between it and
 * the sessions that answer to it without the user taking part, its own (send_to_session) and
 * Battuta's forwarding of their answers, which is the ping-pong path. Taking part is writing from the
 * box in the coordinator or in one that answers to it, or answering a question there; «Seguir» sets
 * it to zero too. In memory: a restart sets every counter to zero (the cap still bounds, per start).
 *
 * It also keeps what the user wrote to a session that answers to a coordinator: a copy reaches the
 * coordinator with the next message it gets, without starting a turn of its own.
 */
export const DEFAULT_CAP = 10;
/** Copies kept per coordinator, newest last; each one cut: together at most 20,000 characters, as a forwarded answer. */
const MAX_COPIES = 10;
const COPY_CHARS = 2_000;

export interface CapView { sent: number; max: number; reached: boolean }

export class CoordinatorCap {
  private readonly sent = new Map<string, number>();
  private readonly copies = new Map<string, { answeringId: string; name: string; text: string }[]>();
  private readonly listeners: (() => void)[] = [];
  private maxOf: () => number;

  constructor(max: () => number = () => DEFAULT_CAP) { this.maxOf = max; }

  onChange(fn: () => void): void { this.listeners.push(fn); }
  private changed(): void { for (const fn of this.listeners) fn(); }

  get max(): number { return Math.max(1, Math.floor(this.maxOf())); }

  /** One more message between `coordinatorId` and those that answer to it; false (and none spent) at the cap. */
  spend(coordinatorId: string): boolean {
    const n = this.sent.get(coordinatorId) ?? 0;
    if (n >= this.max) return false;
    this.sent.set(coordinatorId, n + 1);
    this.changed();
    return true;
  }

  /** A spent message that did not go after all (the send failed): given back. */
  refund(coordinatorId: string): void {
    const n = this.sent.get(coordinatorId) ?? 0;
    if (n <= 0) return;
    if (n === 1) this.sent.delete(coordinatorId); else this.sent.set(coordinatorId, n - 1);
    this.changed();
  }

  reached(coordinatorId: string): boolean { return (this.sent.get(coordinatorId) ?? 0) >= this.max; }

  /** The user took part (or said «Seguir»): that coordinator starts again from zero. */
  reset(coordinatorId: string): void {
    if (!this.sent.has(coordinatorId)) return;
    this.sent.delete(coordinatorId);
    this.changed();
  }

  /** What the page shows: each coordinator with messages counted. */
  view(): Record<string, CapView> {
    const max = this.max;
    return Object.fromEntries([...this.sent].map(([id, n]) => [id, { sent: n, max, reached: n >= max }]));
  }

  /** The user wrote `text` to `answeringId` (`name`), which answers to `coordinatorId`: a copy waits for its next message. */
  copy(coordinatorId: string, answeringId: string, name: string, text: string): void {
    const list = [...(this.copies.get(coordinatorId) ?? []), { answeringId, name, text: text.length > COPY_CHARS ? `${text.slice(0, COPY_CHARS)}…` : text }];
    this.copies.set(coordinatorId, list.slice(-MAX_COPIES));
  }

  /**
   * The copies waiting for `coordinatorId`, taken (each goes once); only of sessions that still
   * answer to it (`stillAnswers`): one let go or moved elsewhere meanwhile takes its copies away.
   */
  takeCopies(coordinatorId: string, stillAnswers: (answeringId: string) => boolean = () => true): { name: string; text: string }[] {
    const list = (this.copies.get(coordinatorId) ?? []).filter((c) => stillAnswers(c.answeringId));
    this.copies.delete(coordinatorId);
    return list.map(({ name, text }) => ({ name, text }));
  }

  /** A session deleted or let go: nothing of it to keep, as a coordinator nor as one that answers. */
  forget(id: string): void {
    this.copies.delete(id);
    for (const [k, list] of this.copies) {
      const rest = list.filter((c) => c.answeringId !== id);
      if (rest.length) this.copies.set(k, rest); else this.copies.delete(k);
    }
    if (this.sent.delete(id)) this.changed();
  }
}
