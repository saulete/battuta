import { api, ApiError } from '../../api.ts';
import { launchWithTrust } from '../../folder-trust.ts';
import { upsert } from '../../sessions.ts';
import { openSession, t } from '../../store.ts';

/**
 * A session Paneles opens («Nuevo panel», «Cambiar este panel»): through the folder's trust
 * question, then on screen. False when the person cancelled that question.
 */
export async function launchSession(run: (folderTrust?: 'without') => Promise<{ id: string }>): Promise<boolean> {
  const made = await launchWithTrust(run);
  if (!made) return false;
  await api.session(made.id).then((r) => upsert(r.summary), () => {});
  openSession(made.id);
  return true;
}

/** Why it did not open, in words. */
export const launchFailed = (e: unknown): string =>
  t.value(e instanceof ApiError && e.message === 'stopping' ? 'session.stoppingNew' : 'newSession.errorGeneric');
