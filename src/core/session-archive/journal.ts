import { z } from 'zod';
import { readJson, removeFileQueued, writeJsonAtomic } from '../../system/store.ts';

/** One session still to archive, and how many times its archive was tried. */
const EntrySchema = z.object({ id: z.string().uuid(), attempts: z.number().int().nonnegative().default(0) });
export type ArchiveEntry = z.infer<typeof EntrySchema>;

/**
 * The journal of a batch: written before the first close and after each one, so a restart in the
 * middle finds what is left. A batch is a few dozen ids; the file goes away when it is done.
 */
export const ArchiveJournalSchema = z.object({
  version: z.literal(1),
  at: z.number(),
  days: z.number().nonnegative(),
  entries: z.array(EntrySchema).max(10_000),
});
export type ArchiveJournal = z.infer<typeof ArchiveJournalSchema>;

/** At most this many attempts on one session: a permanent refusal does not retry on every start. */
export const MAX_ATTEMPTS = 3;

/** The journal of the batches of one Battuta (one person's folder, with several people). */
export class ArchiveJournalFile {
  private readonly file: string;

  constructor(file: string) { this.file = file; }

  async read(): Promise<ArchiveJournal | null> {
    const data = await readJson(this.file, ArchiveJournalSchema.nullable(), () => null);
    return data && data.entries.length ? data : null;
  }

  write(journal: ArchiveJournal): Promise<void> {
    return writeJsonAtomic(this.file, journal);
  }

  async clear(): Promise<void> {
    await removeFileQueued(this.file);
  }
}
