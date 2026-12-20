import type { VNode } from 'preact';
import type { TaskDetailView } from '../../../../src/shared/tasks.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { ago } from '../../format.ts';
import { appState, now, t } from '../../store.ts';
import { TaskEditChange, type TaskHistoryEdits } from './TaskEditChange.tsx';

const TONE: Record<string, string> = { 'start-failed': 'red', 'changes-failed': 'red', delivered: 'green', accepted: 'green' };

/**
 * A task's history (spec 6): what happened, who did it and when; a session is never read as a person.
 * With `edits` (the full history, not the side column's last lines) an edit that kept its texts opens
 * its before and after. An event from before has none and reads as it always did.
 */
export function TaskHistory({ events, edits }: { events: TaskDetailView['events']; edits?: TaskHistoryEdits }): VNode {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  return (
    <>
      {events.length ? (
        <ul class="bt-task-events">
          {events.map((e) => (
            <li key={e.id} class={`bt-task-event bt-task-event--${TONE[e.action] ?? 'neutral'}`}>
              <span class="bt-task-event-action">{tr(`tasks.event.${e.action}` as Key)}</span>{' '}
              <span class="ds-meta">· {tr(e.actor.kind === 'session' ? 'tasks.bySession' : 'tasks.byPerson')} · {ago(lang, e.at, now.value)}{e.note ? ` · ${e.note}` : ''}</span>
              {edits && (e.kept?.length || e.cut?.length) ? <TaskEditChange event={e} edits={edits} /> : null}
            </li>
          ))}
        </ul>
      ) : <p class="ds-meta">{tr('tasks.historyEmpty')}</p>}
    </>
  );
}
