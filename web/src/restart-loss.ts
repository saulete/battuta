import { t } from './store.ts';
import { api } from './api.ts';

/**
 * For a confirmation before restarting, updating or closing: how many proposals still wait
 * for an answer and would be lost. With nothing working the restart goes at once and its view is
 * never seen, so the question says it. Read from the server (the page may not have every list);
 * none, or it could not be read: ''.
 */
export async function lossLine(): Promise<string> {
  const n = await api.restartView().then((v) => v.proposals?.length ?? 0, () => 0);
  if (!n) return '';
  return t.value(n === 1 ? 'restartPrep.confirmProposalsOne' : 'restartPrep.confirmProposalsMany', { n });
}

/** `body` with the line, when there is one. */
export const withLoss = (body: string, line: string): string => (line ? `${body} ${line}` : body);
