import { useEffect, useRef, useState } from 'preact/hooks';
import type { VNode } from 'preact';
import type { Key } from '../../../../src/shared/i18n/t.ts';
import { TASK_GROUPS, TASK_STAGES, type TaskEditBefore, type TaskGroup, type TaskStage, type TaskView } from '../../../../src/shared/tasks.ts';
import type { ProjectView } from '../../../../src/shared/api.ts';
import type { WorktreeView } from '../../api.ts';
import { ASSISTANT_NAMES } from '../../../../src/shared/assistants.ts';
import { Field, Input, Select } from '../../design/primitives.tsx';
import { sessionHref, t } from '../../store.ts';
import { mergeTask } from '../../task-merge.ts';
import { MergeAction } from '../../components/MergeAction.tsx';

/** A field of the side column that saves as it changes. */
export type TaskMetaChange = Partial<{
  project: string | null;
  assistant: string | null;
  group: TaskGroup;
  model: string | null;
}>;

/** Where the stage field may take a task, with the action each move already has in the loop. */
const stageTargets = (task: TaskView): ReadonlySet<TaskStage> => {
  const stage = task.stage;
  const targets = new Set<TaskStage>([stage]);
  const add = (...stages: TaskStage[]) => stages.forEach((x) => targets.add(x));
  if (stage === 'backlog') {
    if (!task.isParent) add('running');
    add('done', 'discarded');
  }
  if (stage === 'running') {
    const failedTurn = !task.delivery && task.session?.lastTurnOk === false;
    if (!failedTurn) add('review');
    add('done', 'discarded');
  }
  if (stage === 'waiting') add('done', 'discarded');
  if (stage === 'review') add('done', 'backlog', 'discarded');
  if (stage === 'done') add('backlog', 'discarded');
  if (stage === 'discarded') add('backlog');
  return targets;
};

/**
 * The data of a task, in its side column: the project, stage, agent and «Cuándo» as the scheme's
 * fields, and the session, its place, the merge state and where it came from. The fields save on
 * change; a locked stage keeps its values and says why.
 */
export function TaskMeta({ task, projects, projectName, canEditProject, canEditFields, canSchedule, busy, assistant, worktree, onSave, onStage, onRefresh }: {
  task: TaskView;
  projects: readonly ProjectView[];
  projectName: string;
  canEditProject: boolean;
  canEditFields: boolean;
  canSchedule: boolean;
  busy: boolean;
  assistant: string;
  worktree: WorktreeView | null | undefined;
  onSave: (change: TaskMetaChange, before?: TaskEditBefore) => Promise<TaskView | null>;
  onStage: (stage: TaskStage) => void;
  onRefresh: () => void;
}): VNode {
  const tr = t.value;
  const [model, setModel] = useState(task.model ?? '');
  /**
   * The model the field read: the `before` of its save. A new model of the task replaces the field
   * and what it read only where the person has not written (`rebase`'s rule), so a change from
   * another tab is answered `stale`, never overwritten; a save or a `stale` reads it again.
   */
  const read = useRef(task.model ?? '');
  const readOf = useRef(task.id);
  useEffect(() => {
    const fresh = task.model ?? '';
    const wrote = readOf.current === task.id && model !== read.current;
    readOf.current = task.id;
    if (wrote) return;
    read.current = fresh;
    setModel(fresh);
  }, [task.id, task.model]);
  const knownProject = !task.project || projects.some((p) => p.path === task.project);
  return (
    <div class="bt-task-meta">
      <Field label={tr('tasks.project')} hint={task.parentId ? tr('tasks.projectInherited') : undefined}>
        <Select
          data-field="project"
          value={task.project ?? ''}
          disabled={!canEditProject || busy}
          onChange={(e) => onSave({ project: (e.target as HTMLSelectElement).value || null })}
        >
          <option value="">{tr('tasks.projectNone')}</option>
          {!knownProject ? <option value={task.project!}>{projectName}</option> : null}
          {projects.map((p) => <option key={p.id} value={p.path}>{p.name}</option>)}
        </Select>
      </Field>

      <Field label={tr('tasks.stageColumn')}>
        <Select
          data-field="stage"
          value={task.stage}
          disabled={busy}
          onChange={(e) => onStage((e.target as HTMLSelectElement).value as TaskStage)}
        >
          {TASK_STAGES.map((stage) => (
            <option key={stage} value={stage} disabled={!stageTargets(task).has(stage)}>
              {tr(`tasks.stage.${stage}` as Key)}
            </option>
          ))}
        </Select>
      </Field>

      <Field label={tr('tasks.when')}>
        <Select
          data-field="when"
          value={task.group}
          disabled={!canSchedule || busy}
          onChange={(e) => onSave({ group: (e.target as HTMLSelectElement).value as TaskGroup })}
        >
          {TASK_GROUPS.map((group) => <option key={group} value={group}>{tr(`tasks.group.${group}` as Key)}</option>)}
        </Select>
      </Field>

      {!task.isParent ? (
        <Field label={tr('tasks.assistant')}>
          <Select
            data-field="assistant"
            value={task.assistant ?? ''}
            disabled={!canEditFields || busy}
            onChange={(e) => onSave({ assistant: (e.target as HTMLSelectElement).value || null })}
          >
            <option value="">{tr('tasks.modelPlaceholder')}</option>
            <option value="claude-code">{ASSISTANT_NAMES['claude-code']}</option>
            <option value="opencode">{ASSISTANT_NAMES.opencode}</option>
          </Select>
        </Field>
      ) : null}

      {!task.isParent ? (
        <Field label={tr('tasks.model')}>
          <Input
            data-field="model"
            value={model}
            disabled={!canEditFields || busy}
            onInput={(e) => setModel((e.target as HTMLInputElement).value)}
            onBlur={() => {
              const next = model.trim();
              setModel(next);
              if (next === read.current) return;
              void onSave({ model: next || null }, { model: read.current || null }).then((now) => { if (now) read.current = now.model ?? ''; });
            }}
            onKeyDown={(e) => {
              if (e.key !== 'Enter') return;
              e.preventDefault();
              (e.target as HTMLInputElement).blur();
            }}
          />
        </Field>
      ) : null}

      <dl class="bt-task-read-meta">
        <div class="bt-task-data-row">
          <dt class="bt-task-label">{tr('tasks.sessionLabel')}</dt>
          <dd class="bt-task-static">
            {task.session ? (
              <a class="bt-task-link" href={sessionHref(task.session.id)}>{tr('tasks.openSession')}</a>
            ) : task.sessionId ? <span class="ds-meta">{tr('tasks.sessionMissing')}</span> : <span class="ds-meta">{tr('tasks.noSession')}</span>}
          </dd>
        </div>

        {task.session ? (
          <div class="bt-task-data-row">
            <dt class="bt-task-label" id={`tp-site-${task.id}`}>{tr('tasks.siteLabel')}</dt>
            <dd class="bt-task-static" aria-labelledby={`tp-site-${task.id}`}>
              {task.session.worktree ? tr('tasks.siteWorktree', { name: task.session.worktree }) : tr('tasks.siteProject')}
            </dd>
          </div>
        ) : null}

        {worktree ? (
          <div class="bt-task-data-row">
            <dt class="bt-task-label" id={`tp-merge-${task.id}`}>{tr('tasks.mergeWithMain')}</dt>
            <dd class="bt-task-static" aria-labelledby={`tp-merge-${task.id}`}>
              <span class="ds-meta">{worktree.merged ? tr('tasks.mergedWithMain') : tr('tasks.notMergedWithMain')}</span>
              <MergeAction w={worktree} merge={() => mergeTask(task.id)} onChange={onRefresh} />
            </dd>
          </div>
        ) : null}

        {task.originSessionId && task.originSessionId !== task.sessionId ? (
          <div class="bt-task-data-row">
            <dt class="bt-task-label">{tr('tasks.sourceSession')}</dt>
            <dd class="bt-task-static">
              <a class="bt-task-link" href={sessionHref(task.originSessionId)}>{tr('tasks.openSession')}</a>
            </dd>
          </div>
        ) : null}
      </dl>
    </div>
  );
}
