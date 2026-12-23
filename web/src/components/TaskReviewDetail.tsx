import { useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { TaskView } from '../../../src/shared/tasks.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../api.ts';
import { openTask, type TaskAction } from '../tasks.ts';
import { Button, TextArea } from '../design/primitives.tsx';
import { TaskDeliveryLink } from './TaskDeliveryLink.tsx';
import { showToast } from '../toast.ts';
import { t } from '../store.ts';
import { taskUndelivered } from '../../../src/shared/tasks.ts';
import { projectName } from '../sessions.ts';

const failed = (e: unknown) =>
  showToast(t.value('files.failed', { detail: e instanceof ApiError ? e.message : e instanceof Error ? e.message : '' }));

/**
 * «Tarea en revisión» in Te toca (spec 6): what the session delivered, with the person's three
 * decisions — accept (it is done and its session closes), request changes (with the reason that
 * goes to the same session, written first) or discard. «Marcar hecha» reaches the same end by
 * another door, so it stays in Tareas only. One card per task: its session's card is not shown beside it.
 */
export function TaskReviewDetail({ task, onDone, onClose = onDone }: { task: TaskView; onDone?: () => void; onClose?: () => void }): VNode {
  const tr = t.value;
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const failedTurn = task.stage === 'running' && !task.delivery && task.session?.lastTurnOk === false;
  const act = async (fn: TaskAction) => {
    if (busy) return;
    setBusy(true);
    try { await fn(); onDone?.(); } catch (e) { failed(e); } finally { setBusy(false); }
  };
  return (
    <div class="bt-task-review">
      <p class="ds-meta">
        {task.project ? projectName(task.project) : tr('tasks.personal')} · {tr(failedTurn ? 'tasks.turnFailed' : task.stage === 'review' ? 'tasks.inReview' : taskUndelivered(task) ? 'tasks.undelivered' : `tasks.stage.${task.stage}` as Key)}
      </p>
      <p class="bt-task-review-text">{task.text}</p>
      {task.criteria ? <div class="bt-task-review-criteria"><h3 class="bt-details-label">{tr('tasks.criteria')}</h3><p>{task.criteria}</p></div> : null}
      {task.delivery ? (
        <>
          <h3 class="bt-details-label">{tr('tasks.delivery')}</h3>
          <p class="bt-task-review-summary">{task.delivery.summary}</p>
          {task.delivery.files.length ? (
            <ul class="bt-task-review-files">
              {task.delivery.files.map((f) => (
                <li key={f.id ?? f.path}>
                  <TaskDeliveryLink file={f} session={task.session} fallbackSessionId={task.sessionId} onOpened={onClose} />
                </li>
              ))}
            </ul>
          ) : <p class="ds-meta">{tr('tasks.noDeliverables')}</p>}
        </>
      ) : null}
      {task.stage === 'review' ? (
        <>
          <label class="bt-task-review-label" for={`tr-change-${task.id}`}>{tr('tasks.changesPrompt')}</label>
          <TextArea
            id={`tr-change-${task.id}`}
            class="bt-task-review-note"
            rows={3}
            value={note}
            onInput={(e) => setNote((e.target as HTMLTextAreaElement).value)}
          />
          {/* «Pedir cambios» needs the words: until they are written, the screen says so. */}
          {!note.trim() ? <p class="ds-meta" id={`tr-change-hint-${task.id}`}>{tr('tasks.changesHint')}</p> : null}
          <div class="bt-turn-actions">
            <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => api.acceptTask(task.id))}>
              {tr('tasks.reviewAccept')}
            </Button>
            <Button size="sm" variant="secondary" disabled={busy || !note.trim()} ariaDescribedby={!note.trim() ? `tr-change-hint-${task.id}` : undefined} onClick={() => void act(() => api.changesTask(task.id, note))}>
              {tr('tasks.reviewChanges')}
            </Button>
            <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.discardTask(task.id))}>
              {tr('tasks.reviewDiscard')}
            </Button>
          </div>
          <p class="ds-meta">{tr('tasks.reviewAcceptNote')}</p>
        </>
      ) : failedTurn ? (
        <div class="bt-turn-actions">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => api.continueTask(task.id))}>
            {tr('tasks.continue')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.discardTask(task.id))}>
            {tr('tasks.reviewDiscard')}
          </Button>
        </div>
      ) : (
        <div class="bt-turn-actions">
          <Button size="sm" variant="primary" disabled={busy} onClick={() => void act(() => api.deliverTask(task.id))}>
            {tr('tasks.passReview')}
          </Button>
          <Button size="sm" variant="ghost" disabled={busy} onClick={() => void act(() => api.discardTask(task.id))}>
            {tr('tasks.reviewDiscard')}
          </Button>
        </div>
      )}
      <div class="bt-turn-actions">
        <Button size="sm" variant="ghost" onClick={() => openTask(task.id)}>{tr('tasks.openTask', { text: task.text })}</Button>
      </div>
    </div>
  );
}
