import type { Key, Lang, T } from './i18n/t.ts';
import type { TaskDeliveryFile, TaskDetailView, TaskView } from './tasks.ts';

/**
 * A task as a Markdown document (spec 6): title, stage, project, brief, criteria, delivery,
 * subtasks with their stage and the history with date and event, in the person's language.
 * Shared by the page (download) and the server (Word conversion).
 *
 * `timeZone`: undefined keeps the runtime's local time (the page's Markdown); a valid IANA zone
 * writes the history in that time; null or an invalid zone writes UTC and labels it.
 */
export function taskExportFileName(text: string, ext: 'md' | 'docx' = 'md', date = new Date(), lang: Lang = 'es'): string {
  const slug = text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${lang === 'en' ? 'task' : 'tarea'}-${slug || (lang === 'en' ? 'untitled' : 'sin-titulo')}-${y}-${m}-${d}.${ext}`;
}

/** A page's time zone, accepted only when Intl knows it; null when missing or invalid. */
export function taskExportTimeZone(raw: string | null | undefined): string | null {
  const tz = raw?.trim();
  if (!tz || tz.length > 100) return null;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return tz;
  } catch {
    return null;
  }
}

const two = (n: number): string => String(n).padStart(2, '0');
/** The person's own local time, as the panel reads it, when an event happened. */
const localDate = (at: number): string => {
  const d = new Date(at);
  return `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
};
/** The event in the zone the page sent, or UTC with its label when the zone is missing or invalid. */
const eventDate = (at: number, timeZone: string | null | undefined): string => {
  if (timeZone === undefined) return localDate(at);
  if (timeZone === null) return `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(new Date(at));
  const p = Object.fromEntries(parts.map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}`;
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

export function taskExportMarkdown(detail: TaskDetailView, tr: T, timeZone?: string | null): string {
  const zone = timeZone === undefined ? undefined : taskExportTimeZone(timeZone);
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
    lines.push(`- ${eventDate(event.at, zone)} · ${tr(`tasks.event.${event.action}` as Key)} · ${actor}${note ? ` · ${note}` : ''}`);
  }
  return `${lines.join('\n')}\n`;
}
