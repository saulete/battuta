import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { TaskView } from '../../../../src/shared/tasks.ts';
import { api } from '../../api.ts';
import { Button, Field, Sheet, TextArea } from '../../design/primitives.tsx';
import { t } from '../../store.ts';
import type { TaskAction } from '../../tasks.ts';
import { TaskDelivery } from './TaskDelivery.tsx';

/**
 * A task in review: what was delivered, first in its page, with its two answers together. «Pedir
 * cambios» asks what has to change and the session goes on with it.
 */
export function TaskReview({ task, busy, onAct }: {
  task: TaskView;
  busy: boolean;
  /** Runs one move of the loop; false when it did not go through (what was written stays). */
  onAct: (fn: TaskAction) => Promise<boolean>;
}): VNode {
  const tr = t.value;
  const [asking, setAsking] = useState(false);
  const [note, setNote] = useState('');
  const box = useRef<HTMLTextAreaElement>(null);
  useEffect(() => { if (asking) box.current?.focus(); }, [asking]);
  const what = note.trim();
  return (
    <Sheet title={tr('tasks.delivery')} class="bt-task-review-sheet">
      <TaskDelivery task={task} />
      <div class="bt-task-actions">
        <Button size="sm" variant="primary" disabled={busy} tip={tr('tasks.reviewAcceptNote')} onClick={() => void onAct(() => api.acceptTask(task.id))}>{tr('tasks.reviewAccept')}</Button>
        <Button size="sm" variant="secondary" disabled={busy} ariaExpanded={asking} onClick={() => setAsking(!asking)}>{tr('tasks.reviewChanges')}</Button>
      </div>
      {asking ? (
        <div class="bt-task-review-panel">
          <Field id={`tp-changes-${task.id}`} label={tr('tasks.changesPrompt')}>
            <TextArea ref={box} rows={3} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} />
          </Field>
          <div class="bt-task-actions">
            <Button size="sm" variant="primary" disabled={busy || !what} onClick={() => void onAct(() => api.changesTask(task.id, what))}>{tr('tasks.reviewChanges')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => setAsking(false)}>{tr('tasks.cancel')}</Button>
          </div>
        </div>
      ) : null}
    </Sheet>
  );
}
