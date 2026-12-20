import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { ProjectView } from '../../../../src/shared/api.ts';
import {
  taskRemovable, TASK_CHILDREN_MAX, TASK_SLICES_RUNNING_MAX, TASK_TEXT_MAX,
  type TaskDetailView, type TaskEditBefore, type TaskStage, type TaskView,
} from '../../../../src/shared/tasks.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../../api.ts';
import type { TaskAction } from '../../tasks.ts';
import { closeTask, takeTaskTitleFocus } from '../../tasks.ts';
import { ASSISTANT_NAMES } from '../../../../src/shared/assistants.ts';
import { BannerBar, Button, IconButton, Page, Sheet, StatusBadge } from '../../design/primitives.tsx';
import { projects } from '../../sessions.ts';
import { appState, now, t } from '../../store.ts';
import { ago } from '../../format.ts';
import { showToast } from '../../toast.ts';
import { TaskMarkdown } from '../../components/TaskMarkdown.tsx';
import { TaskMeta, type TaskMetaChange } from './TaskMeta.tsx';
import { TaskActions } from './TaskActions.tsx';
import { TaskDelivery } from './TaskDelivery.tsx';
import { TaskSlices } from './TaskSlices.tsx';
import { useTaskWorktree } from './use-task-worktree.ts';
import { isOn } from '../../modules.ts';
import { TaskForm, type TaskFields } from './TaskForm.tsx';
import { beforeOf, editOf, fieldsOf, moveFields, STALE_LABEL } from './task-edit.ts';
import { TaskHistory } from './TaskHistory.tsx';
import type { TaskRecover } from './TaskEditChange.tsx';
import { exportTaskFile } from '../../task-export.ts';

type Tr = (key: Key, vars?: Record<string, string | number>) => string;

/** What `persist` throws when the task it must read again first cannot be read; the notice is already up. */
const UNREAD = Symbol('unread');

/** A field of the page that can be opened for editing. */
type EditField = 'title' | 'project' | 'agent' | 'model' | 'brief' | 'criteria' | 'when';

/** Where each field's control lives in the form, by its id prefix. */
const FIELD_CONTROL: Record<EditField, string> = {
  title: '#tp-title-',
  project: '#tp-project-',
  agent: '#tp-assistant-',
  model: '#tp-model-',
  brief: '#tp-brief-',
  criteria: '#tp-criteria-',
  when: '#tp-when-',
};

/** What went wrong, in words the person reads; the names of the loop's stops, translated. */
const detailOf = (e: unknown, tr: Tr): string => {
  if (e instanceof ApiError) {
    const b = e.body as { error?: string; detail?: string } | null;
    switch (b?.error) {
      case 'empty': return tr('tasks.titleEmpty');
      case 'too-long': return tr('tasks.titleTooLong', { n: TASK_TEXT_MAX });
      case 'forbidden':
        if (b.detail === 'project-not-allowed') return tr('tasks.projectNotAllowed');
        if (b.detail === 'project-system') return tr('tasks.projectSystem');
        break;
      case 'too-many-running': return tr('tasks.tooManyRunning', { n: TASK_SLICES_RUNNING_MAX });
      case 'open-children': return tr('tasks.openChildren');
      case 'too-many-children': return tr('tasks.slicesFull', { n: TASK_CHILDREN_MAX });
      case 'project-inherited': return tr('tasks.projectInherited');
      case 'has-children': return tr('tasks.hasChildren');
      case 'not-container': return tr('tasks.notContainer');
      case 'too-deep': return tr('tasks.tooDeep');
      case 'start-failed':
        if (b.detail === 'not-a-repo') return tr('tasks.startNeedsGit');
        if (b.detail === 'worktrees-off') return tr('tasks.startWorktreesOff');
        if (b.detail === 'repo-untrusted') return tr('tasks.startRepoUntrusted');
        break;
    }
    return b?.detail ?? b?.error ?? e.message;
  }
  return e instanceof Error ? e.message : '';
};

const assistantLabel = (value: string | null): string => {
  if (!value) return '';
  return (ASSISTANT_NAMES as Record<string, string>)[value] ?? value;
};

/** The project's name as the person reads it; a project that is gone keeps the last part of its path. */
function projectLabel(path: string | null): string {
  if (!path) return '';
  const known = projects.value.find((p) => p.path === path);
  return known ? known.name : path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;
}

function startErrorText(task: TaskView, tr: Tr): string | null {
  return task.startError === 'not-a-repo' ? tr('tasks.startNeedsGit')
    : task.startError === 'worktrees-off' ? tr('tasks.startWorktreesOff')
      : task.startError === 'repo-untrusted' ? tr('tasks.startRepoUntrusted')
        : task.startError ? tr('tasks.startFailed', { detail: task.startError }) : null;
}

/** The stage's tone in the header: the loop's one colour, never a second state of its own. */
const stageTone = (stage: TaskView['stage']): 'neutral' | 'accent' | 'amber' | 'green' | 'red' =>
  stage === 'running' || stage === 'waiting' ? 'accent'
    : stage === 'review' ? 'amber'
      : stage === 'done' ? 'green'
        : 'neutral';

/**
 * A task's own page (spec 6): its brief and criteria in the main column, its data and the short
 * history in the side one. The address names it (`#/tasks/<id>`), and `openTask`/`closeTask` are the
 * only doors. It is not a drawer: a long brief is read at the page's width.
 */
export function TaskPage({ task, onClose, onChanged, onRemove, onOpenTask }: {
  task: TaskView;
  onClose: () => void;
  onChanged: (task: TaskView) => void;
  onRemove: () => Promise<void>;
  onOpenTask?: (id: string) => void;
}): VNode {
  const tr = t.value as Tr;
  const lang = appState.value?.lang ?? 'es';
  const [mode, setMode] = useState<'read' | 'edit'>('read');
  const [fields, setFields] = useState<TaskFields>(() => ({
    text: '', project: '', assistant: '', model: '', brief: '', criteria: '', group: 'unsorted',
  }));
  const [note, setNote] = useState('');
  const [sliceText, setSliceText] = useState('');
  const [adding, setAdding] = useState(false);
  const [changesOpen, setChangesOpen] = useState(false);
  const [detail, setDetail] = useState<TaskDetailView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [errorField, setErrorField] = useState<'title' | null>(null);
  const [detailEpoch, setDetailEpoch] = useState(0);
  const taskWorktree = useTaskWorktree(task, isOn('worktrees') && isOn('vcs'));
  const opened = useRef<string | null>(null);
  const key = useRef<string>(crypto.randomUUID());
  const changesBox = useRef<HTMLTextAreaElement>(null);
  /** The field that opened the forms, or null when «Editar» did; and where the focus returns. */
  const editingField = useRef<EditField | null>(null);
  const focusAfterRead = useRef<EditField | 'edit' | null>(null);
  /** The fields as the person read them when the form opened: what an edit sends as `before`. */
  const read = useRef<TaskFields>(fieldsOf(task));
  const reset = (to: TaskView) => { read.current = fieldsOf(to); setFields(read.current); };
  /** The field whose `stale` could not be followed by reading the task again: the next Guardar reads it first. */
  const unread = useRef<string | null>(null);
  /** The task changed under the panel: what is read takes its values, and what the person wrote stays (all fields, or only `keys`). */
  const move = (to: TaskView, keys?: readonly (keyof TaskFields)[]): TaskFields => {
    const fresh = fieldsOf(to);
    const next = moveFields(read.current, fresh, fields, keys ?? (Object.keys(fresh) as (keyof TaskFields)[]));
    read.current = next.read;
    setFields(next.draft);
    return next.draft;
  };

  const focusInPage = (selector: string) => {
    requestAnimationFrame(() => { document.querySelector<HTMLElement>(`.bt-task-page ${selector}`)?.focus(); });
  };

  const focusStage = () => focusInPage('[data-focus="stage"]');

  /** The form a person sees after Editar or a field: its own field, or its first one that can be changed. */
  const focusForm = (field: EditField | null) => {
    const form = document.querySelector<HTMLElement>('.bt-task-page .bt-task-fields');
    const first = form?.querySelector<HTMLElement>('input:not([disabled]), select:not([disabled]), textarea:not([disabled])') ?? null;
    const own = field ? document.querySelector<HTMLElement>(`.bt-task-page ${FIELD_CONTROL[field]}${task.id}`) : null;
    (own ?? first)?.focus();
  };

  useEffect(() => {
    if (!takeTaskTitleFocus()) return;
    const title = document.querySelector<HTMLElement>('.bt-task-page .ds-page-title');
    if (!title) return;
    if (!title.hasAttribute('tabindex')) title.setAttribute('tabindex', '-1');
    title.focus({ preventScroll: true });
  }, [task.id]);

  useLayoutEffect(() => {
    if (opened.current !== task.id) {
      opened.current = task.id;
      editingField.current = null;
      focusAfterRead.current = null;
      unread.current = null;
      reset(task);
      setMode('read');
      setNote('');
      setSliceText('');
      setAdding(false);
      setChangesOpen(false);
      setError(null);
      setErrorField(null);
      key.current = crypto.randomUUID();
    }
  }, [task.id]);

  useEffect(() => {
    if (mode === 'edit') {
      requestAnimationFrame(() => focusForm(editingField.current));
      return;
    }
    const to = focusAfterRead.current;
    if (!to) return;
    focusAfterRead.current = null;
    if (to === 'edit') focusInPage(`#tp-edit-${task.id}`);
    else focusInPage(`[data-field="${to}"]`);
  }, [mode]);

  useEffect(() => {
    let alive = true;
    void api.task(task.id).then((d) => { if (alive) setDetail(d); }, () => {});
    return () => { alive = false; };
  }, [task.id, task.stage, task.delivery?.at, task.placedAt, task.sliceCount, task.slicesDone, task.text, task.brief, task.criteria, detailEpoch]);

  useEffect(() => { if (changesOpen) changesBox.current?.focus(); }, [changesOpen]);

  const isParent = !!task.isParent;
  const slices = detail?.slices ?? [];
  const parent = detail?.parent ?? null;
  const events = detail?.events ?? [];
  const sliceCount = task.sliceCount ?? 0;
  const slicesDone = task.slicesDone ?? 0;
  const canBecomeFeature = !task.parentId && task.stage === 'backlog' && !task.sessionId;
  const stage = tr(`tasks.stage.${task.stage}` as Key);
  const list: ProjectView[] = projects.value.filter((p) => p.exists && !p.hidden);
  const projectName = projectLabel(task.project);
  const running = task.stage === 'running' || task.stage === 'waiting';
  const failedTurn = task.stage === 'running' && !task.delivery && task.session?.lastTurnOk === false;
  const review = task.stage === 'review';
  const done = task.stage === 'done';
  const discarded = task.stage === 'discarded';
  const canEditFields = task.stage === 'backlog';
  const canSchedule = !done && !discarded;
  const canEdit = canEditFields || canSchedule;
  // A subtask inherits its main task's project; a main task may receive one and pass it on.
  const canEditProject = canEditFields && !task.parentId;
  const assistant = assistantLabel(task.assistant);
  const changesNote = note.trim();
  const refreshDetail = () => setDetailEpoch((n) => n + 1);
  const startError = startErrorText(task, tr);

  const edit = (field?: EditField) => {
    if (busy) return;
    editingField.current = field ?? null;
    reset(task);
    setError(null);
    setErrorField(null);
    setChangesOpen(false);
    setMode('edit');
  };
  const cancel = () => {
    reset(task);
    setError(null);
    setErrorField(null);
    focusAfterRead.current = editingField.current ?? 'edit';
    setMode('read');
  };

  /** What the person changed, with what they read: locked stages only keep «Cuándo»; a subtask keeps its project. */
  const persist = async (): Promise<TaskView> => {
    let draft = fields;
    if (unread.current !== null) {
      // Only the stale field becomes read: another field that changed meanwhile was not seen.
      const field = unread.current;
      const now = await reread(field, field in read.current ? [field as keyof TaskFields] : []);
      if (!now) { staleNotice('tasks.staleUnread', field); throw UNREAD; }
      draft = now.draft;
    }
    const change = editOf(read.current, draft, { project: canEditProject, fields: canEditFields, agent: !isParent });
    return Object.keys(change).length ? api.changeTask(task.id, change) : task;
  };

  /** Reads the task again after a `stale` and moves the panel to it; null, and remembered, when it cannot be read. */
  const reread = async (field: string, keys?: readonly (keyof TaskFields)[]): Promise<{ task: TaskView; draft: TaskFields } | null> => {
    const fresh = await api.task(task.id).catch(() => null);
    unread.current = fresh ? null : field;
    if (!fresh) return null;
    const draft = move(fresh.task, keys);
    onChanged(fresh.task);
    return { task: fresh.task, draft };
  };

  const staleNotice = (key: Key, field: string) => {
    const label = STALE_LABEL[field as keyof typeof STALE_LABEL];
    setError(tr(key, { field: label ? tr(label) : field }));
  };

  /**
   * Another tab or a session changed a field meanwhile: the task is read again and the person's
   * words stay. The side column passes the `keys` it saved, so an open form is left as it is.
   * Null when the error is not a `stale`; else the task read again, or null if it could not be.
   */
  const reloadStale = async (e: unknown, keys?: readonly (keyof TaskFields)[]): Promise<{ fresh: TaskView | null } | null> => {
    if (e === UNREAD) return { fresh: null };
    const b = e instanceof ApiError ? e.body as { error?: string; detail?: string } | null : null;
    if (b?.error !== 'stale') return null;
    const field = b.detail ?? '';
    const moved = await reread(field, keys);
    staleNotice(!moved ? 'tasks.staleUnread' : keys || mode !== 'edit' ? 'tasks.staleField' : 'tasks.staleEdit', field);
    return { fresh: moved?.task ?? null };
  };

  const save = async (): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      const next = await persist();
      onChanged(next);
      reset(next);
      focusAfterRead.current = editingField.current ?? 'edit';
      setMode('read');
      return true;
    } catch (e) {
      if (await reloadStale(e)) return false;
      const code = e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined;
      setErrorField(code === 'empty' || code === 'too-long' ? 'title' : null);
      setError(detailOf(e, tr));
      if (code === 'empty' || code === 'too-long') requestAnimationFrame(() => focusInPage(`#tp-title-${task.id}`));
      return false;
    } finally {
      setBusy(false);
    }
  };

  /**
   * A field of the side column: it saves as it changes, with the same notices as the form. `before`
   * is what the field read, when it is not what the column shows (a field the person writes in).
   * It answers with the task it now reads, if it read one.
   */
  const saveField = async (change: TaskMetaChange | TaskRecover, before?: TaskEditBefore): Promise<TaskView | null> => {
    if (busy) return null;
    const keys = Object.keys(change) as (keyof TaskFields)[];
    setBusy(true);
    setError(null);
    try {
      const next = await api.changeTask(task.id, { ...change, before: before ?? beforeOf(task, change) });
      onChanged(next);
      move(next, keys);
      return next;
    } catch (e) {
      const stale = await reloadStale(e, keys);
      if (!stale) setError(detailOf(e, tr));
      return stale?.fresh ?? null;
    } finally {
      setBusy(false);
    }
  };

  const start = async () => {
    if (busy) return;
    const where = task.parentId ? task.project ?? '' : mode === 'edit' ? fields.project.trim() : task.project ?? '';
    if (!where) {
      setMode('edit');
      setError(tr('tasks.startNeedsProject'));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      if (mode === 'edit') {
        const next = await persist();
        onChanged(next);
      }
      const fromFields = mode === 'edit';
      const next = await api.startTask(task.id, {
        project: where,
        assistant: fromFields ? fields.assistant || null : task.assistant,
        model: fromFields ? fields.model || null : task.model,
        key: key.current,
      });
      onChanged(next);
      reset(next);
      setMode('read');
      focusStage();
    } catch (e) {
      if (!(await reloadStale(e))) setError(detailOf(e, tr));
    } finally {
      setBusy(false);
    }
  };

  const act = async (fn: TaskAction): Promise<boolean> => {
    if (busy) return false;
    setBusy(true);
    setError(null);
    try {
      const next = await fn();
      onChanged(next);
      reset(next);
      setMode('read');
      setChangesOpen(false);
      focusStage();
      return true;
    } catch (e) {
      setError(detailOf(e, tr));
      return false;
    } finally {
      setBusy(false);
    }
  };

  /** The stage field moves with the loop's own actions, never with a stage written by hand. */
  const moveStage = (target: TaskStage) => {
    if (target === task.stage || busy) return;
    if (target === 'running') { void start(); return; }
    if (target === 'review') { void act(() => api.deliverTask(task.id)); return; }
    if (target === 'done') {
      void act(() => task.stage === 'review' ? api.acceptTask(task.id) : api.changeTask(task.id, { done: true }));
      return;
    }
    if (target === 'backlog') {
      void act(() => task.stage === 'done' ? api.changeTask(task.id, { done: false }) : api.reopenTask(task.id));
      return;
    }
    if (target === 'discarded') void act(() => api.discardTask(task.id));
  };

  const sendChanges = async () => {
    if (!changesNote) return;
    if (await act(() => api.changesTask(task.id, changesNote))) setNote('');
  };

  const addSlice = async (e: Event) => {
    e.preventDefault();
    const text = sliceText.trim();
    if (!text || busy) return;
    setBusy(true);
    setError(null);
    try {
      const added = await api.addSlice(task.id, { text });
      setSliceText('');
      setDetail((d) => d && d.task.id === added.parent.id ? { ...d, task: added.parent, slices: [...d.slices, added.slice] } : d);
      onChanged(added.parent);
      reset(added.parent);
      showToast(tr('tasks.sliceAdded'));
    } catch (err) {
      setError(detailOf(err, tr));
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    try { await onRemove(); onClose(); } catch (e) { setError(detailOf(e, tr)); }
  };

  /** «Exportar» / «Exportar a Word»: reads the task fresh (history and subtasks complete) and saves it. */
  const exportTask = async (to: 'md' | 'docx') => {
    if (busy) return;
    setBusy(true);
    try {
      const fresh = await api.task(task.id);
      setDetail(fresh);
      await exportTaskFile(fresh, lang, tr, to);
    } catch {
      showToast(tr('tasks.exportFailed'));
    } finally {
      setBusy(false);
    }
  };

  const readClick = (e: Event, field: EditField) => {
    if (busy) return;
    if ((e.target as Element).closest('a, button')) return;
    edit(field);
  };
  const readProps = (editable: boolean, field: EditField) => (editable
    ? { class: 'bt-task-block is-editable', tabIndex: -1, 'data-field': field, onClick: (e: Event) => readClick(e, field) }
    : { class: 'bt-task-block', 'data-field': field });

  const openParent = (e: MouseEvent) => {
    if (e.metaKey || e.ctrlKey || e.shiftKey || e.altKey || e.button !== 0) return;
    if (!parent) return;
    e.preventDefault();
    onOpenTask?.(parent.id);
  };

  const showHistory = () => {
    const sheet = document.getElementById('tp-history');
    if (!sheet) return;
    sheet.scrollIntoView({ block: 'start' });
    sheet.focus();
  };

  return (
    <Page
      class="bt-task-page"
      width="narrow"
      back={{ label: tr('tasks.title'), href: '#/tasks', onClick: (e) => { if (closeTask()) e.preventDefault(); } }}
      title={task.text}
      subtitle={
        <>
          <span class="bt-task-stage" data-focus="stage" tabIndex={-1} aria-live="polite">
            <StatusBadge tone={stageTone(task.stage)}>{stage}</StatusBadge>
          </span>
          {isParent ? <> · {tr('tasks.featureLive', { done: slicesDone, total: sliceCount })}</> : null}
          {' · '}{projectName || tr('tasks.projectNone')}
          {' · '}{tr('tasks.createdAgo', { when: ago(lang, task.createdAt, now.value) })}
          {parent ? (
            <> · <a class="bt-task-link" href={`#/tasks/${parent.id}`} onClick={openParent}>{tr('tasks.sliceOf', { text: parent.text })}</a></>
          ) : null}
        </>
      }
      aside={{
        label: tr('tasks.taskData'),
        actions: (
          <TaskActions
            task={task}
            busy={busy}
            slices={slices}
            events={events}
            changesOpen={changesOpen}
            note={note}
            changesBox={changesBox}
            onEdit={() => edit()}
            onStart={() => void start()}
            onRemove={() => void remove()}
            onChanges={() => setChangesOpen((x) => !x)}
            onCloseChanges={() => setChangesOpen(false)}
            setNote={setNote}
            onSendChanges={() => void sendChanges()}
            onAct={act}
            onCoordinated={() => refreshDetail()}
            onError={(message) => setError(message)}
            onNeedsProject={() => { edit('project'); setError(tr('tasks.startNeedsProject')); }}
            onExport={(to) => void exportTask(to)}
          />
        ),
        foldLabel: tr('tasks.data'),
        children: (
          <>
            <Sheet title={tr('tasks.data')}>
              <TaskMeta
                task={task}
                projects={list}
                projectName={projectName}
                canEditProject={canEditProject}
                canEditFields={canEditFields}
                canSchedule={canSchedule}
                busy={busy}
                assistant={assistant}
                worktree={taskWorktree}
                onSave={saveField}
                onStage={moveStage}
                onRefresh={refreshDetail}
              />
            </Sheet>
            <Sheet title={tr('tasks.history')} actions={<Button variant="link" size="sm" onClick={showHistory}>{tr('tasks.seeAllHistory')}</Button>}>
              <TaskHistory events={events.slice(0, 3)} />
            </Sheet>
          </>
        ),
      }}
    >
      {startError ? <BannerBar tone="red" role="alert">{startError}</BannerBar> : null}
      {error ? <BannerBar tone="red" role="alert">{error}</BannerBar> : null}

      {mode === 'edit' ? (
        <Sheet title={tr('tasks.edit')}>
          <TaskForm
            task={task}
            fields={fields}
            projects={list}
            busy={busy}
            titleInvalid={errorField === 'title'}
            onChange={(change) => setFields((f) => ({ ...f, ...change }))}
            onSave={() => void save()}
            onCancel={cancel}
            onStart={() => void start()}
          />
        </Sheet>
      ) : (
        <Sheet>
          <section {...readProps(canEditFields && !busy, 'brief')} aria-labelledby={`tp-brief-head-${task.id}`}>
            <div class="bt-task-read-head">
              <h2 id={`tp-brief-head-${task.id}`} class="bt-task-block-title">{tr('tasks.brief')}</h2>
              {canEditFields ? <IconButton icon="pencil" label={tr('tasks.editBrief', { text: task.text })} disabled={busy} onClick={() => edit('brief')} /> : null}
            </div>
            {task.brief?.trim() ? <TaskMarkdown text={task.brief} class="ds-prose" /> : <p class="ds-meta">{tr('tasks.noBrief')}</p>}
          </section>

          <section {...readProps(canEditFields && !busy, 'criteria')} aria-labelledby={`tp-criteria-head-${task.id}`}>
            <div class="bt-task-read-head">
              <h2 id={`tp-criteria-head-${task.id}`} class="bt-task-block-title">{tr('tasks.criteria')}</h2>
              {canEditFields ? <IconButton icon="pencil" label={tr('tasks.editCriteria', { text: task.text })} disabled={busy} onClick={() => edit('criteria')} /> : null}
            </div>
            {task.criteria?.trim() ? <TaskMarkdown text={task.criteria} class="ds-prose" /> : <p class="ds-meta">{tr('tasks.noCriteria')}</p>}
          </section>
        </Sheet>
      )}

      {isParent || canBecomeFeature ? (
        <Sheet title={<>{tr('tasks.slices')} <span class="ds-meta ds-tnum">{slicesDone}/{sliceCount}</span></>}>
          <TaskSlices
            task={task}
            slices={slices}
            canBecomeFeature={canBecomeFeature}
            discarded={discarded}
            adding={adding}
            sliceText={sliceText}
            busy={busy}
            onOpenTask={onOpenTask}
            onAdd={addSlice}
            onAdding={setAdding}
            setSliceText={setSliceText}
          />
        </Sheet>
      ) : null}

      {task.delivery || review ? (
        <Sheet title={tr('tasks.delivery')}>
          <TaskDelivery task={task} />
        </Sheet>
      ) : null}

      <Sheet id="tp-history" title={tr('tasks.history')}>
        <TaskHistory
          events={events}
          edits={{
            task, busy, may: { text: canEdit, brief: canEditFields, criteria: canEditFields },
            onRecover: async (change) => { await saveField(change); refreshDetail(); },
          }}
        />
      </Sheet>
    </Page>
  );
}
