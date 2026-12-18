import type { VNode } from 'preact';
import type { TaskView } from '../../../../src/shared/tasks.ts';
import { t } from '../../store.ts';
import { TaskDeliveryLink } from '../../components/TaskDeliveryLink.tsx';

/** The delivery of a task: its summary and the files it handed over, or that it is still missing. */
export function TaskDelivery({ task }: { task: TaskView }): VNode | null {
  const tr = t.value;
  if (!task.delivery && task.stage !== 'review') return null;
  return (
    <div class="bt-task-delivery">
      {task.delivery ? (
        <>
          <p class="bt-task-summary">{task.delivery.summary}</p>
          {task.delivery.files.length ? (
            <ul class="bt-task-files">
              {task.delivery.files.map((f) => (
                <li key={f.id ?? f.path}>
                  <TaskDeliveryLink file={f} session={task.session} fallbackSessionId={task.sessionId} />
                </li>
              ))}
            </ul>
          ) : <p class="ds-meta">{tr('tasks.noDeliverables')}</p>}
        </>
      ) : <p class="ds-meta">{tr('tasks.undelivered')}</p>}
    </div>
  );
}
