import { api } from './api.ts';
import { saveAs } from './panels/FileViews.tsx';
import { hideToast, showToast } from './toast.ts';
import { taskExportFileName, taskExportMarkdown } from '../../src/shared/task-export.ts';
import type { Lang, T } from '../../src/shared/i18n/t.ts';
import type { TaskDetailView } from '../../src/shared/tasks.ts';

/**
 * «Exportar» in a task's panel (spec 6): Markdown made on the page, downloaded with the existing
 * saveAs; «Exportar a Word» sends the same document's bytes to Battuta's existing Word converter
 * and saves the result. The file name carries the short title and the day.
 */
export async function exportTaskFile(detail: TaskDetailView, lang: Lang, tr: T, to: 'md' | 'docx' = 'md'): Promise<boolean> {
  const name = taskExportFileName(detail.task.text, to, new Date(), lang);
  const working = showToast(tr('tasks.exportWorking', { name }));
  try {
    if (to === 'md') {
      saveAs(new Blob([taskExportMarkdown(detail, tr)], { type: 'text/markdown;charset=utf-8' }), name);
    } else {
      saveAs(await api.exportTaskWord(detail.task.id, lang, Intl.DateTimeFormat().resolvedOptions().timeZone), name);
    }
    hideToast(working);
    showToast(tr('tasks.exported', { name }));
    return true;
  } catch {
    hideToast(working);
    showToast(tr('tasks.exportFailed'));
    return false;
  }
}
