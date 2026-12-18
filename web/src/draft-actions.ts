import { flushDraft } from './catalog.ts';
import { t } from './store.ts';
import { showToast } from './toast.ts';

/**
 * Sends what is pending in the box of `id` and waits for it, before an action that needs it.
 * False, with a notice, if it could not be saved: then the action does not run.
 * Apart from catalog.ts, which is loaded without a page in the tests.
 */
export async function draftSaved(id: string): Promise<boolean> {
  if (await flushDraft(id)) return true;
  showToast(t.value('session.draftNotSaved'));
  return false;
}
