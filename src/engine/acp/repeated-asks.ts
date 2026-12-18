/** How long an answered permission is kept to answer a copy of it. */
export const REPEAT_MS = 2 * 60_000;
/** The most answers kept per session: the oldest goes first. */
export const REPEAT_MAX = 256;

/**
 * What an answer to a permission request decided, for its copies: any `allow_*` option chosen is an
 * allow, any other a denial; a «cancelled» that was no stop of the turn (an agent with no «once»
 * option) a denial too; one cancelled by a stop, `null` (nothing decided). A copy is then answered
 * with its own «once» option, never an «always» (Battuta never answers «always» to an agent).
 */
export function decisionOf(options: readonly { optionId: string; kind: string }[], answer: { outcome: { outcome: string; optionId?: string } }, stopped: boolean): 'allow' | 'reject' | null {
  if (answer.outcome.outcome !== 'selected') return stopped ? null : 'reject';
  const kind = options.find((o) => o.optionId === answer.outcome.optionId)?.kind ?? '';
  return kind.startsWith('allow_') ? 'allow' : 'reject';
}

/**
 * The permission decisions of one session, by `toolCallId`, so a copy of a request (OpenCode 2.3 asks
 * each permission twice) gets the same decision with no second card. One still waiting is kept
 * while it waits; an answered one, REPEAT_MS; one that ends with no decision (`null`: the turn was
 * stopped) is not kept, so a later request asks again.
 */
export class RepeatedAsks<D> {
  private readonly kept = new Map<string, { decision: Promise<D | null>; at: number | null }>();

  private readonly now: () => number;
  private readonly ms: number;
  private readonly max: number;

  constructor(now: () => number = Date.now, ms = REPEAT_MS, max = REPEAT_MAX) {
    this.now = now;
    this.ms = ms;
    this.max = max;
  }

  get size(): number { this.prune(); return this.kept.size; }

  /** The decision of an earlier request with this id, waiting or given; none if there was none. */
  get(id: string): Promise<D | null> | undefined {
    this.prune();
    return this.kept.get(id)?.decision;
  }

  set(id: string, decision: Promise<D | null>): void {
    this.prune();
    this.kept.delete(id);
    while (this.kept.size >= this.max) this.kept.delete(this.kept.keys().next().value as string);
    const entry: { decision: Promise<D | null>; at: number | null } = { decision, at: null };
    this.kept.set(id, entry);
    void decision.then((d) => {
      if (this.kept.get(id) !== entry) return;
      if (d === null) this.kept.delete(id);
      else entry.at = this.now();
    }, () => { if (this.kept.get(id) === entry) this.kept.delete(id); });
  }

  private prune(): void {
    const now = this.now();
    for (const [id, e] of this.kept) if (e.at !== null && now - e.at >= this.ms) this.kept.delete(id);
  }
}
