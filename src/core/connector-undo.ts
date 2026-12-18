import { randomUUID } from 'node:crypto';

/**
 * «Quitar conector»: what «Deshacer» needs to put one back for a moment. It is kept in memory only,
 * and never holds a key: a removal deletes the keys at once, as it says, and the undo brings back the
 * definition, the permissions, the projects and the rules. A connector that comes back asks for its
 * keys again. After the window (or a restart) the removal is final.
 */

/** One removed connector, kept for its undo window. */
export interface RemovedConnector {
  /** What the connector was, as it was in the file. */
  entry: Record<string, unknown>;
  /** Where it was in the list, so it comes back in its place. */
  index: number;
  /** The grants it had, removed one by one so each can come back. */
  grants: string[];
}

/** How long «Deshacer» can put a connector back; the toast that offers it lasts less. */
export const UNDO_MS = 2 * 60_000;
/** How many removals are kept at once. */
export const UNDO_MAX = 3;

export class RemovedConnectors {
  private readonly kept = new Map<string, RemovedConnector & { at: number }>();

  /** Keeps what «Deshacer» needs and says the id the page hands back with its undo. */
  keep(o: Omit<RemovedConnector, 'grants'> & { grants: Iterable<string> }): string {
    const id = randomUUID();
    const at = Date.now();
    this.prune(at);
    this.kept.set(id, { entry: o.entry, index: o.index, grants: [...o.grants], at });
    while (this.kept.size > UNDO_MAX) this.kept.delete(this.kept.keys().next().value!);
    return id;
  }

  /** The record to put back, once: an expired one is not here any more. */
  take(id: string): RemovedConnector | null {
    this.prune(Date.now());
    const kept = this.kept.get(id);
    if (!kept) return null;
    this.kept.delete(id);
    return { entry: kept.entry, index: kept.index, grants: [...kept.grants] };
  }

  private prune(now: number): void {
    for (const [id, kept] of this.kept) if (kept.at + UNDO_MS <= now) this.kept.delete(id);
  }
}
