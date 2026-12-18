import { api } from '../api.ts';
import { launchWithTrust } from '../folder-trust.ts';
import { launchDraft } from '../launch-draft.ts';
import { launchFailure } from '../launch-failure.ts';
import { limitsRefusal } from '../limits-refusal.ts';
import { defaults } from '../models.ts';
import { projects, upsert } from '../sessions.ts';
import { go, t } from '../store.ts';

/**
 * A session an app's screen opens for the person (docs/spec.md, «Aplicaciones»), the same way for
 * every assistant: as the launch box does, with its folder's trust asked first when it is needed and
 * the person's permission mode. Its project's limits and start note are its own, as for any session.
 */

/**
 * Makes the session and sends its first message; its id, or why it could not (a refusal of its
 * project's limits in its own words). Never throws. `assistant` and `model`: the person's defaults
 * when absent.
 */
export async function launchSession(o: { cwd: string; text: string; name: string; assistant?: string; model?: string }): Promise<{ id: string } | { why: string }> {
  try {
    const made = await launchWithTrust((folderTrust) => api.createSession({
      cwd: o.cwd, text: o.text, name: o.name, permissionMode: defaults.value.permissionMode,
      ...(o.assistant ? { assistant: o.assistant } : {}), ...(o.model ? { model: o.model } : {}), ...(folderTrust ? { folderTrust } : {}),
    }));
    if (!made) return { why: t.value('newSession.errorGeneric') };
    await api.session(made.id).then((r) => upsert(r.summary), () => {});
    // Its project known before the session opens, so the session opens with its app's panel: the
    // event that tells the page may come later.
    await api.projects().then((list) => { projects.value = list; }, () => {});
    return { id: made.id };
  } catch (e) {
    return { why: limitsRefusal(e) ?? t.value(launchFailure(e)) };
  }
}

/**
 * The launch box of one of its projects, with a first message written for the person to change
 * before sending. False when the project is not known to the page.
 */
export async function openLaunchBox(o: { projectPath: string; text: string }): Promise<boolean> {
  let p = projects.value.find((x) => x.path === o.projectPath);
  if (!p) {
    await api.projects().then((list) => { projects.value = list; }, () => {});
    p = projects.value.find((x) => x.path === o.projectPath);
  }
  if (!p) return false;
  launchDraft.value = { projectId: p.id, text: o.text };
  go('new', p.id);
  return true;
}
