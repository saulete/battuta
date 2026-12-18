/** «Resumir el hilo»: reads one thread and asks the reply model for its summary (summary.ts). */
import type { MailSummaryView } from '../../../shared/mail.ts';
import { MailSummaryError } from '../summary.ts';
import type { MailIo } from './deps.ts';
import { threadData } from './inbox.ts';

/** The text saved with a thread, if it still covers its messages; reading it marks nothing. */
export async function savedThreadSummary(io: MailIo, id: string): Promise<MailSummaryView | null> {
  const data = await threadData(io, id);
  if (!data || !io.summaries) return null;
  return await io.summaries.current(data.account, data.key, data.items);
}

/** Writes (or rewrites) the summary of one thread; only the person's click calls it. */
export async function summarizeThread(io: MailIo, id: string): Promise<MailSummaryView> {
  if (!io.summaries) throw new MailSummaryError('no-store');
  const data = await threadData(io, id);
  if (!data) throw new MailSummaryError('not-found');
  return await io.summaries.write(data.account, data.key, data.items);
}
