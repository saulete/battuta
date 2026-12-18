import { signal } from '@preact/signals';
import { api, ApiError } from './api.ts';
import { appState, go, t } from './store.ts';
import { loadProjects } from './sessions.ts';
import { showToast } from './toast.ts';
import { askConfirm } from './confirm.ts';
import type { AppState, DemoProjectView } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * The demo project on the page: the first-start question, and the same card in Recetas
 * and Ajustes. Its name on screen is the server's («Proyecto demo» or «Demo project»).
 */

export const demoView = signal<DemoProjectView | null>(null);

export async function loadDemo(): Promise<void> {
  demoView.value = await api.demoProject();
}

/**
 * The question shows once the guide and the profile are answered, whatever the profile is, while
 * this person has not answered it. Nothing here names a profile: a new one gets it too.
 */
export const demoOfferShown = (s: Pick<AppState, 'firstTime' | 'prepare' | 'modules' | 'demoProject'> | null): boolean =>
  !!s && !s.firstTime?.ask && !s.prepare && !s.modules?.ask && !!s.demoProject?.ask;

/** Why it could not be done, in words. */
function failText(e: unknown): Key {
  const code = e instanceof ApiError ? e.message : '';
  return code === 'foreign' ? 'projects.demo.foreign' : code === 'session-working' ? 'projects.demo.working' : code === 'create-failed' ? 'projects.demo.afterTrash' : 'projects.demo.failed';
}

const answeredHere = () => { const s = appState.value; if (s) appState.value = { ...s, demoProject: { ask: false } }; };

/**
 * «Crear», from the question, Recetas or Ajustes; `open` goes to it. `inline`: the question says a
 * passing failure itself, so no toast then; a folder that is not ours ends the question, and the
 * toast says it.
 */
export async function createDemo(open = false, inline = false): Promise<{ ok: true } | { ok: false; foreign: boolean; why: Key }> {
  try {
    const r = await api.demoAction({ action: 'create' });
    answeredHere();
    showToast(t.value('projects.demo.created'));
    await Promise.all([loadProjects(), loadDemo()]).catch(() => {});
    if (open && r.project) go('project', r.project.id);
    return { ok: true };
  } catch (e) {
    const foreign = e instanceof ApiError && e.message === 'foreign';
    // A first one that could not be made: nothing went to the trash, so nothing to undo.
    const why: Key = foreign ? 'projects.demo.foreign' : 'projects.demo.failed';
    if (!inline || foreign) showToast(t.value(why));
    await loadDemo().catch(() => {});
    return { ok: false, foreign, why };
  }
}

/** «Ahora no»: answered for this person, nothing made. */
export async function skipDemo(): Promise<void> {
  try { await api.answerDemo(); } catch { /* the question stays; it is asked again next time */ }
  answeredHere();
}

/** Undo of a reset or a removal: the old folder back, from Battuta's trash. */
const undoOf = (of: 'reset' | 'remove', trashId: string) => async () => {
  try { await api.demoAction({ action: 'undo', of, trashId, confirm: true }); } catch { showToast(t.value('projects.demo.undoFailed')); }
  await Promise.all([loadProjects(), loadDemo()]).catch(() => {});
};

/**
 * «Dejar como nuevo» and «Quitarlo»: asked first, with what is in it (open sessions, routines that
 * will fail), then done with «Deshacer». A session working there is refused by the server.
 */
export function changeDemo(v: DemoProjectView, action: 'reset' | 'remove'): void {
  const tr = t.value;
  const body = [
    tr(action === 'reset' ? 'projects.demo.resetBody' : 'projects.demo.removeBody'),
    ...(v.sessions || v.routines ? [tr('projects.demo.inUse', { sessions: v.sessions, routines: v.routines })] : []),
    ...(v.routines && action === 'remove' ? [tr('projects.demo.routinesStay')] : []),
  ].join(' ');
  askConfirm({
    title: tr(action === 'reset' ? 'projects.demo.resetTitle' : 'projects.demo.removeTitle'), body, danger: true,
    action: tr(action === 'reset' ? 'projects.demo.reset' : 'projects.demo.remove'),
    onYes: async () => {
      try {
        const r = await api.demoAction({ action, confirm: true });
        showToast(tr(action === 'reset' ? 'projects.demo.resetDone' : 'projects.demo.removeDone'), r.trashId ? undoOf(action, r.trashId) : undefined);
      } catch (e) {
        const trashId = e instanceof ApiError ? (e.body as { trashId?: string } | null)?.trashId : undefined;
        showToast(tr(failText(e)), trashId ? undoOf(action, trashId) : undefined);
      }
      await Promise.all([loadProjects(), loadDemo()]).catch(() => {});
    },
  });
}
