import type { RoutineView } from '../../src/shared/api.ts';
import { ApiError, api } from './api.ts';
import { launchWithTrust } from './folder-trust.ts';
import { openSession, t } from './store.ts';
import { showToast } from './toast.ts';

/**
 * A session Battuta opens about a routine and its steps («Pasarla a pasos»; «Arreglarla», «Editar con
 * IA» and «Buscar mejoras» on a routine with steps): the server opens it in
 * the routine's project with its context as the first message, after the folder's trust like any new
 * session there; the page goes to it with the routine as its origin. Refusals become a toast that
 * says why (the folder gone or in a forbidden place, as «Editar» says it).
 */
export async function openRoutineSession(r: Pick<RoutineView, 'id'>, o: { purpose: 'steps' | 'fix' | 'edit' | 'improve'; run?: string; step?: string; text?: string }): Promise<string | null> {
  const tr = t.value;
  try {
    const made = await launchWithTrust((folderTrust) => api.routineSession(r.id, { ...o, ...(folderTrust ? { folderTrust } : {}) }));
    if (!made) return null;
    openSession(made.sessionId, { from: { kind: 'routines', key: `r-${r.id}` } });
    return made.sessionId;
  } catch (e) {
    const out = e instanceof ApiError && e.status === 409 && e.message === 'routine-folder' ? e.body as { reason?: string; path?: string } | null : null;
    showToast(out
      ? tr(out.reason === 'forbidden' ? 'routines.folderOut.forbidden' : 'routines.folderOut.gone', { path: out.path ?? '' })
      : tr('files.failed', { detail: e instanceof Error ? e.message : '' }));
    return null;
  }
}
