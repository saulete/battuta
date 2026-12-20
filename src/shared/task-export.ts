import type { Key, Lang, T } from './i18n/t.ts';
import type { TaskDeliveryFile, TaskDetailView, TaskView } from './tasks.ts';

/**
 * A task as a Markdown document (spec 6): title, stage, project, brief, criteria, delivery,
 * subtasks with their stage and the history with date and event, in the person's language.
 * Shared by the page (download) and the server (Word conversion).
 */
export function taskExportFileName(text: string, ext: 'md' | 'docx' = 'md', date = new Date(), lang: Lang = 'es'): string {
  const slug = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${lang === 'en' ? 'task' : 'tarea'}-${slug || (lang === 'en' ? 'untitled' : 'sin-titulo')}-${y}-${m}-${d}.${ext}`;
}

const two = (n: number): string => String(n).padStart(2, '0');
/** The person's own local time, as the panel reads it, when an event happened. */
const localDate = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};

/** A delivered file's own name, never the folder it lives in. */
const fileNameOf = (f: TaskDeliveryFile): string => {
  const named = f.name?.trim();
  const from = named || f.path;
  return from.split(/[\\/]/).filter(Boolean).pop() ?? from;
};

function deliveryLines(task: TaskView, tr: T): string[] {
  if (!task.delivery) return [tr('tasks.exportDoc.noDelivery')];
  const lines: string[] = [];
  if (task.delivery.summary.trim()) lines.push(task.delivery.summary.trim());
  if (task.delivery.files.length) {
    lines.push('');
    for (const f of task.delivery.files) lines.push(`- ${fileNameOf(f)}${f.caption ? ` — ${f.caption}` : ''}`);
  }
  return lines;
}

export function taskExportMarkdown(detail: TaskDetailView, tr: T): string {
  const task = detail.task;
  const lines: string[] = [
    `# ${task.text}`,
    '',
    `- **${tr('tasks.exportDoc.stage')}:** ${tr(`tasks.stage.${task.stage}` as Key)}`,
    `- **${tr('tasks.project')}:** ${task.project ?? tr('tasks.projectNone')}`,
    '',
    `## ${tr('tasks.brief')}`,
    '',
    task.brief?.trim() || tr('tasks.noBrief'),
    '',
    `## ${tr('tasks.criteria')}`,
    '',
    task.criteria?.trim() || tr('tasks.noCriteria'),
    '',
    `## ${tr('tasks.delivery')}`,
    '',
    ...deliveryLines(task, tr),
    '',
    `## ${tr('tasks.slices')} (${detail.slices.length})`,
    '',
  ];
  if (!detail.slices.length) lines.push(tr('tasks.exportDoc.noSubtasks'));
  else for (const slice of detail.slices) {
    lines.push(`- **${tr(`tasks.stage.${slice.stage}` as Key)}** — ${slice.text}`);
  }
  lines.push('', `## ${tr('tasks.history')}`, '');
  if (!detail.events.length) lines.push(tr('tasks.exportDoc.noHistory'));
  else for (const event of detail.events) {
    const actor = tr(event.actor.kind === 'session' ? 'tasks.bySession' : 'tasks.byPerson');
    const note = event.note?.replace(/\s+/g, ' ').trim();
    lines.push(`- ${localDate(event.at)} · ${tr(`tasks.event.${event.action}` as Key)} · ${actor}${note ? ` · ${note}` : ''}`);
  }
  return `${lines.join('\n')}\n`;
}
