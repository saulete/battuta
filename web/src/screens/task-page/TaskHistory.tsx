import type { VNode } from 'preact';
import type { TaskDetailView } from '../../../../src/shared/tasks.ts';
import { taskEventWords } from '../../../../src/shared/task-history.ts';
import { ago } from '../../format.ts';
import { projects } from '../../sessions.ts';
import { appState, now, t } from '../../store.ts';
import { TaskEditChange, type TaskHistoryEdits } from './TaskEditChange.tsx';

const TONE: Record<string, string> = { 'start-failed': 'red', 'changes-failed': 'red', delivered: 'green', accepted: 'green' };

/**
 * A task's history (spec 6): what happened, who did it and when, in words; a session is never read
 * as a person. An edit that kept its texts opens its before and after.
 */
export function TaskHistory({ events, edits }: { events: TaskDetailView['events']; edits: TaskHistoryEdits }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  if (!events.length) return <p class="ds-meta">{tr('tasks.historyEmpty')}</p>;
  return (
    <ul class="bt-task-events">
      {events.map((e) => {
        const { label, who, note } = taskEventWords(e, tr, (path) => projects.value.find((p) => p.path === path)?.name ?? null);
        return (
          <li key={e.id} class={`bt-task-event bt-task-event--${TONE[e.action] ?? 'neutral'}`}>
            <span class="bt-task-event-action">{label}</span>{' '}
            <span class="ds-meta">{['', who, ago(lang, e.at, now.value), note].filter((x) => x !== null).join(' · ').trim()}</span>
            {e.kept?.length || e.cut?.length ? <TaskEditChange event={e} edits={edits} /> : null}
          </li>
        );
      })}
    </ul>
  );
}
