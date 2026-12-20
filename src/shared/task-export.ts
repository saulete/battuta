import type { Key, T } from './i18n/t.ts';
import type { TaskDetailView, TaskView } from './tasks.ts';

/**
 * A task as a Markdown document (spec 6): title, stage, project, brief, criteria, delivery,
 * subtasks with their stage and the history with date and event, in the person's language.
 * Shared by the page (download) and the server (Word conversion).
 */
export function taskExportFileName(text: string, ext: 'md' | 'docx' = 'md', date = new Date()): string {
  const slug = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `tarea-${slug || 'sin-titulo'}-${y}-${m}-${d}.${ext}`;
}

const isoDate = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';

function deliveryLines(task: TaskView, tr: T): string[] {
  if (!task.delivery) return [tr('tasks.exportDoc.noDelivery')];
  const lines: string[] = [];
  if (task.delivery.summary.trim()) lines.push(task.delivery.summary.trim());
  if (task.delivery.files.length) {
    lines.push('');
    for (const f of task.delivery.files) {
      const label = f.name && f.name !== f.path ? `${f.name}: ` : '';
      lines.push(`- ${label}\`${f.path}\`${f.caption ? ` — ${f.caption}` : ''}`);
    }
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
    lines.push(`- ${isoDate(event.at)} · ${tr(`tasks.event.${event.action}` as Key)} · ${actor}${note ? ` · ${note}` : ''}`);
  }
  return `${lines.join('\n')}\n`;
}
