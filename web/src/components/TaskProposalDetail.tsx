import { useEffect, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import {
  TASK_GROUPS, taskProposalProject, taskProposalTitle, taskProposalWhy,
  type TaskGroup, type TaskProposalChange, type TaskProposalField, type TaskProposalView,
} from '../../../src/shared/tasks.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { api, ApiError } from '../api.ts';
import { Button, Sheet, StatusBadge, Field, Input, Select, TextArea } from '../design/primitives.tsx';
import { useSheetFocusClaim } from './sheet-focus.ts';
import { ago } from '../format.ts';
import { openTask, taskProposals } from '../tasks.ts';
import { projectName, projects, sessions } from '../sessions.ts';
import { appState, now, t } from '../store.ts';
import { showToast } from '../toast.ts';
import './task-proposal.css';

const FIELD_KEY: Record<TaskProposalField, Key> = {
  text: 'tasks.proposal.field.text',
  brief: 'tasks.proposal.field.brief',
  criteria: 'tasks.proposal.field.criteria',
  project: 'tasks.proposal.field.project',
  group: 'tasks.proposal.field.group',
};

/** What a `stale` answer names: a changed field, the stage, or the task no longer being removable. */
const STALE_FIELD: Record<string, Key> = {
  ...FIELD_KEY,
  stage: 'tasks.proposal.field.stage',
  remove: 'tasks.proposal.field.remove',
};

/** The proposal that is about to be answered, with the values the person may edit before accepting. */
type Values = Partial<Record<TaskProposalField, string>>;

function initialValues(p: TaskProposalView): Values {
  if (p.mode === 'create') return { text: p.draft.text, brief: p.draft.brief ?? '', criteria: p.draft.criteria ?? '' };
  if (p.mode === 'update') {
    const out: Values = {};
    for (const c of p.changes) out[c.field] = c.after ?? '';
    return out;
  }
  return {};
}

function valueText(field: TaskProposalField, value: string | null | undefined, tr: (key: Key, vars?: Record<string, string | number>) => string): string {
  if (value === null || value === undefined || value === '') return tr('tasks.proposal.empty');
  if (field === 'group') return tr(`tasks.group.${value as TaskGroup}` as Key);
  return value;
}

/**
 * A task a session proposed (spec 6), in Te toca: create it, change one, or take it out. The person
 * accepts it as it is, edits the proposed values first, or discards the proposal. Nothing is written
 * to a task until «Aceptar»: the agent never creates, changes or removes one.
 */
export function TaskProposalDetail({ proposal, onDone }: { proposal: TaskProposalView; onDone?: () => void }): VNode {
  const live = (taskProposals.value ?? []).find((x) => x.id === proposal.id);
  useEffect(() => {
    if (!live) onDone?.();
  }, [!live]);
  return live ? <TaskProposalSheet p={live} onDone={onDone} /> : <></>;
}

function TaskProposalSheet({ p, onDone }: { p: TaskProposalView; onDone?: () => void }): VNode {
  const claimFocus = useSheetFocusClaim();
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const by = sessions.value.find((s) => s.id === p.sessionId)?.name ?? p.sessionId.slice(0, 8);
  const [editing, setEditing] = useState(false);
  const [values, setValues] = useState<Values>(() => initialValues(p));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const cancel = () => {
    setEditing(false);
    setValues(initialValues(p));
    setError(null);
    requestAnimationFrame(() => document.getElementById(`tpp-edit-${p.id}`)?.focus());
  };

  useEffect(() => {
    setEditing(false);
    setValues(initialValues(p));
    setError(null);
    const raf = requestAnimationFrame(() => {
      const accept = document.getElementById(`tpp-accept-${p.id}`) as HTMLButtonElement | null;
      if (!accept || accept.disabled) return;
      claimFocus();
      accept.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [p.id]);

  useEffect(() => {
    if (!editing) return;
    const raf = requestAnimationFrame(() => {
      document.getElementById(`tpp-form-${p.id}`)?.querySelector<HTMLElement>('input, textarea, select')?.focus();
    });
    return () => cancelAnimationFrame(raf);
  }, [editing, p.id]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || e.defaultPrevented) return;
      e.preventDefault();
      e.stopPropagation();
      if (editing) { cancel(); return; }
      onDone?.();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [editing, p.id, onDone]);

  const edit = (field: TaskProposalField, value: string) => setValues((v) => ({ ...v, [field]: value }));
  const closeTask = (task: { id: string } | null) => {
    if (task) openTask(task.id);
    onDone?.();
  };
  const fail = (e: unknown) => {
    if (e instanceof ApiError) {
      const body = e.body as { error?: string; detail?: string } | null;
      if (body?.error === 'stale') {
        const field = body.detail ? STALE_FIELD[body.detail] : undefined;
        setError(field ? tr('tasks.proposal.staleField', { field: tr(field) }) : tr('tasks.proposal.stale'));
        return;
      }
    }
    setError(e instanceof Error ? e.message : '');
  };

  const titleMissing = (p.mode === 'create' || (p.mode === 'update' && p.changes.some((c) => c.field === 'text')))
    && !(values.text ?? '').trim();
  const accept = async () => {
    if (busy || titleMissing) return;
    setBusy(true);
    setError(null);
    try {
      if (p.mode === 'create') {
        if (!(values.text ?? '').trim()) return;
        const result = await api.acceptTaskProposal(p.id, {
          text: (values.text ?? '').trim(), brief: values.brief || null, criteria: values.criteria || null,
        });
        const task = 'removed' in result ? result.task : result;
        showToast(tr('tasks.proposal.accepted', { text: task?.text ?? '' }));
        closeTask(task);
        return;
      }
      if (p.mode === 'update') {
        const body: { text?: string; brief?: string | null; criteria?: string | null; project?: string | null; group?: TaskGroup } = {};
        for (const change of p.changes) {
          const value = values[change.field] ?? '';
          if (change.field === 'group') body.group = value as TaskGroup;
          else if (change.field === 'text') body.text = value;
          else if (change.field === 'brief') body.brief = value || null;
          else if (change.field === 'criteria') body.criteria = value || null;
          else body.project = value || null;
        }
        const result = await api.acceptTaskProposal(p.id, body);
        const task = 'removed' in result ? result.task : result;
        showToast(tr('tasks.proposal.updated', { text: task?.text ?? p.taskText }));
        closeTask(task);
        return;
      }
      const result = await api.acceptTaskProposal(p.id, {});
      const task = 'removed' in result ? result.task : result;
      showToast(p.removal === 'remove' ? tr('tasks.proposal.removed') : tr('tasks.proposal.discardedTask', { text: p.taskText }));
      closeTask(task);
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const discard = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await api.discardTaskProposal(p.id);
      showToast(tr('tasks.proposal.discarded'));
      onDone?.();
    } catch (e) {
      fail(e);
    } finally {
      setBusy(false);
    }
  };

  const kind = tr(p.mode === 'create' ? 'card.kind.proposedTask' : p.mode === 'update' ? 'card.kind.proposedTaskUpdate' : 'card.kind.proposedTaskRemove');
  const title = taskProposalTitle(p);
  const why = taskProposalWhy(p);
  const canEdit = p.mode !== 'remove';
  return (
    <Sheet
      title={title}
      subtitle={`${by} · ${projectName(taskProposalProject(p))} · ${kind} · ${ago(lang, p.createdAt, now.value)}`}
      actions={<StatusBadge tone="amber">{kind}</StatusBadge>}
    >
      {p.mode === 'create' ? (
        <p class="ds-ui">
          {tr(p.parentText ? 'tasks.proposal.turnPhraseParent' : 'tasks.proposal.turnPhrase', { name: by, parent: p.parentText ?? '' })}
        </p>
      ) : p.mode === 'update' ? (
        <p class="ds-ui">{tr('tasks.proposal.updatePhrase', { name: by })}</p>
      ) : (
        <p class="ds-ui">{tr('tasks.proposal.removePhrase', { name: by, mode: tr(p.removal === 'remove' ? 'tasks.proposal.removal.remove' : 'tasks.proposal.removal.discard') })}</p>
      )}
      {why ? <p class="ds-meta">{why}</p> : null}
      {error ? <p class="bt-task-error" role="alert">{error}</p> : null}

      {p.mode === 'create' ? (
        editing ? (
          <div class="bt-task-fields" id={`tpp-form-${p.id}`}>
            <Field id={`tpp-title-${p.id}`} label={tr('tasks.title')}>
              <Input type="text" value={values.text ?? ''} maxLength={500} onInput={(e) => edit('text', (e.target as HTMLInputElement).value)} />
            </Field>
            <Field id={`tpp-brief-${p.id}`} label={tr('tasks.brief')}>
              <TextArea rows={5} value={values.brief ?? ''} onInput={(e) => edit('brief', (e.target as HTMLTextAreaElement).value)} />
            </Field>
            <Field id={`tpp-criteria-${p.id}`} label={tr('tasks.criteria')}>
              <TextArea rows={3} value={values.criteria ?? ''} onInput={(e) => edit('criteria', (e.target as HTMLTextAreaElement).value)} />
            </Field>
          </div>
        ) : (
          <>
            {p.draft.brief ? <pre class="bt-turn-code">{p.draft.brief}</pre> : null}
            {p.draft.criteria ? (
              <p class="ds-meta">
                <span class="bt-task-label">{tr('tasks.criteria')}: </span>
                {p.draft.criteria}
              </p>
            ) : null}
            <p class="ds-meta">{tr('tasks.proposal.editHint')}</p>
          </>
        )
      ) : p.mode === 'update' ? (
        editing ? (
          <div class="bt-task-fields" id={`tpp-form-${p.id}`}>
            {p.changes.map((c) => <ProposalField key={c.field} p={p} change={c} value={values[c.field] ?? ''} onChange={(v) => edit(c.field, v)} />)}
          </div>
        ) : (
          <TaskProposalDiff p={p} />
        )
      ) : (
        <>
          <p class="bt-task-removal-title">{p.taskText}</p>
          <p class="ds-meta">{tr('tasks.proposal.mode')}: <strong>{tr(p.removal === 'remove' ? 'tasks.proposal.removal.remove' : 'tasks.proposal.removal.discard')}</strong></p>
          <p class="ds-meta">{tr(p.removal === 'remove' ? 'tasks.proposal.removeNoteRemove' : 'tasks.proposal.removeNoteDiscard')}</p>
        </>
      )}

      <div class="bt-turn-actions bt-task-proposal-actions">
        {editing ? (
          <>
            <Button variant="primary" size="sm" disabled={busy || titleMissing} onClick={() => void accept()}>
              {tr('tasks.proposal.save')}
            </Button>
            <Button variant="ghost" size="sm" disabled={busy} onClick={cancel}>
              {tr('tasks.proposal.cancel')}
            </Button>
          </>
        ) : (
          <>
            <Button id={`tpp-accept-${p.id}`} variant="primary" size="sm" disabled={busy || titleMissing} onClick={() => void accept()}>
              {tr(p.mode === 'remove' ? 'tasks.proposal.acceptRemoval' : 'tasks.proposal.accept')}
            </Button>
            {canEdit ? (
              <Button id={`tpp-edit-${p.id}`} variant="secondary" size="sm" disabled={busy} onClick={() => setEditing(true)}>
                {tr('tasks.proposal.edit')}
              </Button>
            ) : null}
            <Button variant="ghost" size="sm" disabled={busy} onClick={() => void discard()}>
              {tr('tasks.proposal.discard')}
            </Button>
          </>
        )}
      </div>
    </Sheet>
  );
}

/** One field of an update, as the person edits it: only the fields the proposal named. */
function ProposalField({ p, change, value, onChange }: {
  p: Extract<TaskProposalView, { mode: 'update' }>;
  change: TaskProposalChange;
  value: string;
  onChange: (value: string) => void;
}): VNode {
  const tr = t.value;
  const id = `tpp-${change.field}-${p.id}`;
  if (change.field === 'group') {
    return (
      <>
        <Field id={id} label={tr(FIELD_KEY.group)}>
          <Select value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
            {TASK_GROUPS.map((group) => <option key={group} value={group}>{tr(`tasks.group.${group}` as Key)}</option>)}
          </Select>
        </Field>
      </>
    );
  }
  if (change.field === 'project') {
    const known = projects.value.some((x) => x.path === value);
    return (
      <>
        <Field id={id} label={tr(FIELD_KEY.project)}>
          <Select value={value} onChange={(e) => onChange((e.target as HTMLSelectElement).value)}>
            <option value="">{tr('tasks.projectNone')}</option>
            {projects.value.map((x) => <option key={x.id} value={x.path}>{x.name}</option>)}
            {value && !known ? <option value={value}>{value}</option> : null}
          </Select>
        </Field>
      </>
    );
  }
  if (change.field === 'brief' || change.field === 'criteria') {
    return (
      <>
        <Field id={id} label={tr(FIELD_KEY[change.field])}>
          <TextArea rows={change.field === 'brief' ? 5 : 3} value={value} onInput={(e) => onChange((e.target as HTMLTextAreaElement).value)} />
        </Field>
      </>
    );
  }
  return (
    <>
      <Field id={id} label={tr(FIELD_KEY.text)}>
        <Input type="text" value={value} maxLength={500} onInput={(e) => onChange((e.target as HTMLInputElement).value)} />
      </Field>
    </>
  );
}

/** The before/after of every field an update proposal names, one row per field. */
function TaskProposalDiff({ p }: { p: Extract<TaskProposalView, { mode: 'update' }> }): VNode {
  const tr = t.value;
  return (
    <dl class="bt-task-diff" aria-label={tr('tasks.proposal.diffLabel')}>
      {p.changes.map((c) => (
        <div class="bt-task-diff-row" key={c.field}>
          <dt class="bt-task-label">{tr(FIELD_KEY[c.field])}</dt>
          <dd>
            <div class="bt-task-diff-side">
              <span class="ds-meta">{tr('tasks.proposal.before')}</span>
              <DiffValue field={c.field} value={c.before} />
            </div>
            <div class="bt-task-diff-side">
              <span class="ds-meta">{tr('tasks.proposal.after')}</span>
              <DiffValue field={c.field} value={c.after} />
            </div>
          </dd>
        </div>
      ))}
    </dl>
  );
}

function DiffValue({ field, value }: { field: TaskProposalField; value: string | null }): VNode {
  const tr = t.value;
  const text = valueText(field, value, tr);
  return field === 'brief' || field === 'criteria'
    ? <pre class="bt-task-diff-text">{text}</pre>
    : <span class={field === 'project' ? 'bt-task-diff-text ds-mono' : 'bt-task-diff-text'}>{text}</span>;
}
