import type { VNode } from 'preact';
import { TASK_CHILDREN_MAX, type TaskView } from '../../../../src/shared/tasks.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { Button, Field, Input } from '../../design/primitives.tsx';
import { t } from '../../store.ts';

/** The slices of a main task, and the form that turns an open task into one: its own component. */
export function TaskSlices({ task, slices, canBecomeFeature, discarded, adding, sliceText, busy, onOpenTask, onAdd, onAdding, setSliceText }: {
  task: TaskView;
  slices: readonly TaskView[];
  canBecomeFeature: boolean;
  discarded: boolean;
  adding: boolean;
  sliceText: string;
  busy: boolean;
  onOpenTask?: (id: string) => void;
  onAdd: (e: Event) => void;
  onAdding: (adding: boolean) => void;
  setSliceText: (text: string) => void;
}): VNode | null {
  const tr = t.value;
  const isParent = !!task.isParent;
  if (!isParent && !canBecomeFeature) return null;
  const capReached = slices.length >= TASK_CHILDREN_MAX;
  return (
    <div class="bt-task-slices">
      {isParent ? (
        slices.length ? (
          <ul class="bt-task-slice-list">
            {slices.map((s) => (
              <li key={s.id}>
                <button type="button" class="bt-task-slice-open" onClick={() => onOpenTask?.(s.id)}>
                  <span class="bt-task-slice-text">{s.text}</span>
                  <span class="ds-meta">{tr(`tasks.stage.${s.stage}` as Key)}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : <p class="ds-meta">{tr('tasks.slicesEmpty')}</p>
      ) : null}
      {canBecomeFeature && !discarded ? (
        adding ? (
          <form class="bt-task-slice-new" onSubmit={(e) => void onAdd(e)}>
            <Field id={`tp-slice-${task.id}`} label={tr('tasks.sliceText')} hint={tr('tasks.sliceTextHint')}>
              <Input type="text" value={sliceText} maxLength={500} autoComplete="off" onInput={(e) => setSliceText((e.target as HTMLInputElement).value)} />
            </Field>
            {capReached ? <p class="ds-meta">{tr('tasks.slicesFull', { n: TASK_CHILDREN_MAX })}</p> : null}
            <div class="bt-task-actions">
              <Button type="submit" size="sm" variant="secondary" disabled={busy || !sliceText.trim() || capReached} ariaBusy={busy}>{tr('tasks.addSlice')}</Button>
              <Button size="sm" variant="ghost" disabled={busy} onClick={() => onAdding(false)}>{tr('tasks.cancel')}</Button>
            </div>
          </form>
        ) : (
          <>
            <div class="bt-task-actions">
              <Button size="sm" variant="secondary" disabled={busy || capReached} onClick={() => onAdding(true)}>{tr('tasks.addSlice')}</Button>
            </div>
            {capReached ? <p class="ds-meta">{tr('tasks.slicesFull', { n: TASK_CHILDREN_MAX })}</p> : null}
          </>
        )
      ) : null}
    </div>
  );
}
