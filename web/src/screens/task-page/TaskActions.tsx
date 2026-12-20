import type { VNode } from 'preact';
import { taskRemovable, type TaskEventView, type TaskView } from '../../../../src/shared/tasks.ts';
import { api } from '../../api.ts';
import { ActionMenu, Button, Field, TextArea, type ActionMenuItem } from '../../design/primitives.tsx';
import { t } from '../../store.ts';
import type { TaskAction } from '../../tasks.ts';
import { TaskCoordinate } from '../../components/TaskCoordinate.tsx';
import { copyTaskLink } from '../task-menu.ts';

/** What the side column's actions need of the page; the rest they read from the task. */
export interface TaskActionsProps {
  task: TaskView;
  busy: boolean;
  slices: readonly TaskView[];
  events: readonly TaskEventView[];
  changesOpen: boolean;
  note: string;
  changesBox: { current: HTMLTextAreaElement | null };
  onEdit: () => void;
  onStart: () => void;
  onRemove: () => void;
  onChanges: () => void;
  onCloseChanges: () => void;
  setNote: (text: string) => void;
  onSendChanges: () => void;
  onAct: (fn: TaskAction) => void;
  onCoordinated: () => void;
  onError: (message: string) => void;
  onNeedsProject: () => void;
  /** «Exportar» (Markdown) and «Exportar a Word» in «···». */
  onExport: (to: 'md' | 'docx') => void;
}

/** Why starting cannot happen, in the person's words; null when it can. */
function startReason(task: TaskView, tr: (key: 'tasks.startNeedsGit' | 'tasks.startWorktreesOff' | 'tasks.startRepoUntrusted' | 'tasks.startFailed' | 'tasks.startNeedsProject', vars?: Record<string, string>) => string): string | null {
  if (!task.project) return tr('tasks.startNeedsProject');
  if (task.startError === 'not-a-repo') return tr('tasks.startNeedsGit');
  if (task.startError === 'worktrees-off') return tr('tasks.startWorktreesOff');
  if (task.startError === 'repo-untrusted') return tr('tasks.startRepoUntrusted');
  if (task.startError) return tr('tasks.startFailed', { detail: task.startError });
  return null;
}

/**
 * The actions of a task in the page's side column: the one that moves it now, «Editar», and the
 * rest behind «···» (mark done, discard, remove, ask for changes…). The reason a start cannot
 * happen is said by the button, with the rules of `offReason` and `ariaDisabled` (3.1).
 */
export function TaskActions({
  task, busy, slices, events, changesOpen, note, changesBox,
  onEdit, onStart, onRemove, onChanges, onCloseChanges, setNote, onSendChanges, onAct, onCoordinated, onError, onNeedsProject, onExport,
}: TaskActionsProps): VNode {
  const tr = t.value;
  const isParent = !!task.isParent;
  const running = task.stage === 'running' || task.stage === 'waiting';
  const review = task.stage === 'review';
  const done = task.stage === 'done';
  const discarded = task.stage === 'discarded';
  const failedTurn = task.stage === 'running' && !task.delivery && task.session?.lastTurnOk === false;
  const canEdit = task.stage === 'backlog' || (!done && !discarded);
  const canRemove = taskRemovable(task) && !task.hasHistory && !task.startError;
  const changesNote = note.trim();
  const blocked = startReason(task, tr);
  const canStart = task.stage === 'backlog' && !isParent;

  const items: ActionMenuItem[] = [];
  if (review) items.push({ label: tr('tasks.reviewChanges'), icon: 'pencil', onClick: onChanges });
  if (task.stage !== 'discarded' && task.stage !== 'done') {
    items.push({
      label: tr('tasks.markDone'), icon: 'check', sep: items.length > 0,
      onClick: () => void onAct(() => api.changeTask(task.id, { done: true })),
    });
  }
  if (!discarded) {
    items.push({ label: tr('tasks.reviewDiscard'), icon: 'close', sep: items.length > 0, onClick: () => void onAct(() => api.discardTask(task.id)) });
  }
  if (canRemove) {
    items.push({ label: tr('tasks.removeAction'), icon: 'trash', danger: true, sep: items.length > 0, ariaLabel: tr('tasks.remove', { text: task.text }), onClick: onRemove });
  }
  items.push({ label: tr('tasks.export'), icon: 'download', sep: items.length > 0, onClick: () => onExport('md') });
  items.push({ label: tr('tasks.exportWord'), icon: 'download', onClick: () => onExport('docx') });

  return (
    <>
      <div class="bt-task-actions">
        {canStart ? (
          <Button
            size="sm"
            variant="primary"
            class="bt-task-start"
            disabled={busy}
            offReason={task.startError ? blocked ?? undefined : undefined}
            ariaDisabled={!task.startError && !task.project ? true : undefined}
            tip={!task.startError && blocked ? blocked : undefined}
            onClick={() => {
              if (!task.startError && !task.project) { onNeedsProject(); return; }
              onStart();
            }}
          >
            {busy ? tr('tasks.starting') : tr('tasks.launchSession')}
          </Button>
        ) : null}
        {review ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void onAct(() => api.acceptTask(task.id))}>{tr('tasks.reviewAccept')}</Button>
        ) : null}
        {running && !isParent ? (
          failedTurn ? (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void onAct(() => api.continueTask(task.id))}>{tr('tasks.continue')}</Button>
          ) : (
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void onAct(() => api.deliverTask(task.id))}>{tr('tasks.passReview')}</Button>
          )
        ) : null}
        {done ? (
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void onAct(() => api.changeTask(task.id, { done: false }))}>{tr('tasks.undoDone')}</Button>
        ) : null}
        {discarded ? (
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void onAct(() => api.reopenTask(task.id))}>{tr('tasks.reopen')}</Button>
        ) : null}
        {canEdit ? (
          <Button size="sm" variant="secondary" class="bt-task-edit" id={`tp-edit-${task.id}`} disabled={busy} onClick={onEdit}>{tr('tasks.edit')}</Button>
        ) : null}
        <Button size="sm" variant="ghost" id={`tp-copy-${task.id}`} icon="copy" onClick={() => void copyTaskLink(task, tr)}>{tr('tasks.copyLink')}</Button>
        {items.length ? <ActionMenu label={tr('tasks.actionsFor', { text: task.text })} items={items} class="bt-task-more" /> : null}
      </div>

      <TaskCoordinate
        task={task}
        slices={slices}
        events={events}
        busy={busy}
        onCoordinated={onCoordinated}
        onError={onError}
        onNeedsProject={onNeedsProject}
      />

      {changesOpen && review ? (
        <div class="bt-task-review-panel">
          <Field id={`tp-changes-${task.id}`} label={tr('tasks.changesPrompt')}>
            <TextArea ref={changesBox} rows={3} value={note} onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)} />
          </Field>
          <div class="bt-task-actions">
            <Button size="sm" variant="primary" disabled={busy || !changesNote} onClick={onSendChanges}>{tr('tasks.reviewChanges')}</Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={onCloseChanges}>{tr('tasks.cancel')}</Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
