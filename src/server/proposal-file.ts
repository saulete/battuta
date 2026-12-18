import type { Library } from '../core/library.ts';
import type { ProposalStore, StoredProposal } from '../core/proposal-store.ts';
import type { SessionProposals } from '../core/session-proposals.ts';
import type { TaskProposals } from '../core/tasks/index.ts';

/** The three lists that share `proposals.json`: sessions, skills and recipes, and tasks. */
export interface ProposalLists {
  sessions: SessionProposals;
  library: Library;
  tasks: TaskProposals;
}

/**
 * The one place that writes the waiting proposals to disk. Every list is written whole when one of
 * them changes, because they share a file; a failed write is the list's own error, never another's.
 */
export class ProposalFile {
  private readonly store: ProposalStore;
  private readonly lists: ProposalLists;

  constructor(o: { store: ProposalStore; lists: ProposalLists }) {
    this.store = o.store;
    this.lists = o.lists;
  }

  /** What waits, as the file keeps it: every list's entries. */
  stored(): StoredProposal[] {
    return [...this.lists.sessions.stored(), ...this.lists.library.stored(), ...this.lists.tasks.stored()];
  }

  /** A write a change nobody waits on: a failure is reported by the store's own listener. */
  save(): Promise<void> { return this.store.save(this.stored()); }

  /** A write «Aceptar» waits for: if it cannot be written, nothing is created. */
  write(): Promise<void> { return this.store.write(this.stored()); }

  /** Every change of a list writes the whole file, once. */
  watch(): void {
    this.lists.sessions.onStored(() => void this.save());
    this.lists.tasks.onStored(() => void this.save());
    this.lists.library.onChange((what) => { if (what === 'proposals') void this.save(); });
  }

  /**
   * Reads the file once the sessions are loaded, brings back what is still valid, starts watching
   * every list and writes it again whole. A file that cannot be read is held, never written over.
   */
  async restoreAtStart(owns: (sessionId: string) => boolean): Promise<void> {
    const loaded = await this.load().catch((e: unknown) => {
      console.error('proposals.json: not read, and not written over:', e);
      this.hold();
      return null;
    });
    if (loaded) {
      const mine = loaded.entries.filter((e) => owns(e.sessionId));
      const restored = this.lists.tasks.restore(mine)
        + this.lists.sessions.restore(mine)
        + await this.lists.library.restore(mine);
      const { invalid, old, duplicate } = loaded.dropped;
      const gone = loaded.entries.length - mine.length;
      const failed = mine.length - restored;
      if (loaded.broken) console.error(`proposals.json: unreadable, set aside as ${loaded.broken}; nothing brought back from it`);
      if (restored || gone || failed || invalid || old || duplicate) console.log(`proposals: ${restored} brought back; left out: ${old} older than 7 days, ${gone} of a session no longer here, ${failed} no longer valid, ${invalid + duplicate} not readable`);
    }
    this.watch();
    if (loaded) await this.save();
  }

  /** The file's own state for the restart warnings and the closing wait. */
  get dirty(): boolean { return this.store.dirty; }
  load(): ReturnType<ProposalStore['load']> { return this.store.load(); }
  hold(): void { this.store.hold(); }
  flush(): Promise<void> { return this.store.flush(); }
  close(): void { this.store.close(); }
}
