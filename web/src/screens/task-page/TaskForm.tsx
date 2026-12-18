import type { VNode } from 'preact';
import type { ProjectView } from '../../../../src/shared/api.ts';
import { TASK_GROUPS, TASK_TEXT_MAX, type TaskGroup, type TaskView } from '../../../../src/shared/tasks.ts';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { ASSISTANT_NAMES } from '../../../../src/shared/assistants.ts';
import { Button, Field, Input, Select, TextArea } from '../../design/primitives.tsx';
import { t } from '../../store.ts';

/** The fields a person writes in a task's panel; «Cuándo» is one of them. */
export interface TaskFields {
  text: string;
  project: string;
  assistant: string;
  model: string;
  brief: string;
  criteria: string;
  group: TaskGroup;
}

/**
 * The fields of a task, only while it is being edited or started (spec 6). The project, agent,
 * brief and criteria are changed in Backlog; «Cuándo» stays open in every open stage. A subtask
 * inherits its main task's project and is not asked for one.
 */
export function TaskForm({ task, fields, projects, busy, titleInvalid, onChange, onSave, onCancel, onStart }: {
  task: TaskView;
  fields: TaskFields;
  projects: readonly ProjectView[];
  busy: boolean;
  titleInvalid?: boolean;
  onChange: (change: Partial<TaskFields>) => void;
  onSave: () => void;
  onCancel: () => void;
  onStart: () => void;
}): VNode {
  const tr = t.value;
  const isParent = !!task.isParent;
  const inherited = !!task.parentId;
  const locked = task.stage !== 'backlog';
  const canChooseProject = !inherited && !locked;
  const canStart = !isParent && task.stage === 'backlog';
  const projectName = projects.find((p) => p.path === task.project)?.name ?? task.project ?? '';
  return (
    <div class="bt-task-fields">
      <Field id={`tp-title-${task.id}`} label={tr('tasks.taskTitle')} hint={tr('tasks.titleHint')}>
        <Input type="text" value={fields.text} maxLength={TASK_TEXT_MAX} aria-invalid={titleInvalid ? 'true' : undefined} aria-describedby={titleInvalid ? `tp-title-${task.id}-help tp-error-${task.id}` : undefined} disabled={busy} onInput={(e) => onChange({ text: (e.target as HTMLInputElement).value })} />
      </Field>
      {canChooseProject ? (
        <>
          <Field id={`tp-project-${task.id}`} label={tr('tasks.project')} hint={tr('tasks.projectHint')}>
            <Select value={fields.project} disabled={busy} onInput={(e) => onChange({ project: (e.target as HTMLSelectElement).value })} onChange={(e) => onChange({ project: (e.target as HTMLSelectElement).value })}>
              <option value="">{tr('tasks.projectNone')}</option>
              {fields.project && !projects.some((p) => p.path === fields.project) ? <option value={fields.project}>{projectName}</option> : null}
              {projects.map((p) => <option key={p.id} value={p.path}>{p.name}</option>)}
            </Select>
          </Field>
        </>
      ) : (
        <>
          <Field label={tr('tasks.project')} labelFor={false}>
            <p class="bt-task-static ds-mono">{projectName || tr('tasks.projectNone')}</p>
          </Field>
          {inherited ? <p class="ds-meta">{tr('tasks.projectInherited')}</p> : null}
        </>
      )}

      {!isParent && !locked ? (
        <>
          <Field id={`tp-assistant-${task.id}`} label={tr('tasks.assistant')}>
            <Select value={fields.assistant} disabled={busy} onInput={(e) => onChange({ assistant: (e.target as HTMLSelectElement).value })} onChange={(e) => onChange({ assistant: (e.target as HTMLSelectElement).value })}>
              <option value="">{tr('tasks.modelPlaceholder')}</option>
              <option value="claude-code">{ASSISTANT_NAMES['claude-code']}</option>
              <option value="opencode">{ASSISTANT_NAMES.opencode}</option>
            </Select>
          </Field>

          <Field id={`tp-model-${task.id}`} label={tr('tasks.model')} hint={tr('tasks.modelHint')}>
            <Input type="text" value={fields.model} placeholder={tr('tasks.modelPlaceholder')} disabled={busy} onInput={(e) => onChange({ model: (e.target as HTMLInputElement).value })} />
          </Field>
        </>
      ) : null}

      {locked ? <p class="ds-meta">{tr('tasks.fieldsLocked')}</p> : (
        <>
          <Field id={`tp-brief-${task.id}`} label={tr('tasks.brief')} hint={tr('tasks.briefHint')}>
            <TextArea rows={5} value={fields.brief} disabled={busy} onInput={(e) => onChange({ brief: (e.target as HTMLTextAreaElement).value })} />
          </Field>

          <Field id={`tp-criteria-${task.id}`} label={tr('tasks.criteria')} hint={tr('tasks.criteriaHint')}>
            <TextArea rows={3} value={fields.criteria} disabled={busy} onInput={(e) => onChange({ criteria: (e.target as HTMLTextAreaElement).value })} />
          </Field>
        </>
      )}

      <Field id={`tp-when-${task.id}`} label={tr('tasks.when')}>
        <Select value={fields.group} disabled={busy} onChange={(e) => onChange({ group: (e.target as HTMLSelectElement).value as TaskGroup })}>
          {TASK_GROUPS.map((group) => <option key={group} value={group}>{tr(`tasks.group.${group}` as Key)}</option>)}
        </Select>
      </Field>

      <div class="bt-task-actions">
        {canStart ? (
          <>
            {!fields.project.trim() ? <p class="ds-meta">{tr('tasks.startNeedsProject')}</p> : null}
            <Button size="sm" variant="primary" disabled={busy || !fields.project.trim()} onClick={onStart}>
              {busy ? tr('tasks.starting') : tr('tasks.start')}
            </Button>
          </>
        ) : null}
        <Button size="sm" variant="secondary" disabled={busy} onClick={onSave}>{tr('tasks.save')}</Button>
        <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>{tr('tasks.cancel')}</Button>
      </div>
    </div>
  );
}
