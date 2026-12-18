import { api, errorCodeOf } from '../api.ts';
import { showToast } from '../toast.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { TaskRestoreView, TaskView } from '../../../src/shared/tasks.ts';

type Tr = (key: Key, vars?: Record<string, string | number>) => string;

/** What the screen that removes a task does with the answer: the same for a row, a card and the task's page. */
export interface TaskRemoveHandlers {
  /** The task is gone from the server: take it off the screen. */
  gone: () => void;
  /** «Deshacer» brought it back as it was (or detached, as the answer says). */
  back: (task: TaskRestoreView) => void;
  /** «Deshacer» failed: the task's text must not be lost unseen. */
  lost: (text: string, err: unknown) => void;
}

/**
 * «Borrar» with its «Deshacer»: removes the task and shows the toast that restores it as it was,
 * its project and its main task included. A task already gone (a double click, another tab) is
 * what was asked, with nothing to undo. Any other failure is thrown for the screen to show.
 */
export async function removeTaskWithUndo(task: Pick<TaskView, 'id' | 'text'>, tr: Tr, h: TaskRemoveHandlers): Promise<void> {
  try {
    await api.removeTask(task.id);
  } catch (err) {
    if (errorCodeOf(err) !== 'not-found') throw err;
    h.gone();
    return;
  }
  h.gone();
  showToast(tr('tasks.removed'), async () => {
    try {
      const back = await api.restoreTask(task.id);
      h.back(back);
      if (back.detached) showToast(tr('tasks.restoredDetached', { text: back.text }));
    } catch (err) {
      h.lost(task.text, err);
    }
  });
}
