import { useState } from 'preact/hooks';
import type { TaskEventView, TaskView } from '../../../src/shared/tasks.ts';
import { ApiError } from '../api.ts';
import { Button } from '../design/primitives.tsx';
import { sessions } from '../sessions.ts';
import { sessionHref, t } from '../store.ts';
import { coordinateTask } from '../task-coordinate.ts';
import { team } from '../team.ts';

/**
 * «Coordinar» a main task, from its panel: one coordinator session, the person's, with its team on.
 * While that session is open the panel says «Ver coordinadora»; the server is the one that decides
 * it and answers the same session, never a second one. If the person stopped its team, that wins:
 * the link stays and the panel says so; it is turned on again from the session's switch.
 */
export function TaskCoordinate({ task, slices, events, busy = false, onCoordinated, onError, onNeedsProject }: {
  task: TaskView;
  slices: readonly TaskView[];
  events: readonly TaskEventView[];
  /** The panel is doing something else: the action waits. */
  busy?: boolean;
  onCoordinated?: (sessionId: string) => void;
  onError?: (message: string) => void;
  /** No project yet: the panel opens the project field with the usual explanation. */
  onNeedsProject?: () => void;
}) {
  const tr = t.value;
  const [working, setWorking] = useState(false);
  const [opened, setOpened] = useState<string | null>(null);
  if (!task.isParent) return null;
  const active = slices.filter((s) => s.stage !== 'discarded');
  if (!active.length || task.stage === 'done' || task.stage === 'discarded') return null;
  const id = opened ?? events.find((e) => e.action === 'coordinated')?.note ?? null;
  if (id && sessions.value.some((s) => s.id === id && s.status === 'open')) {
    return (
      <span class="bt-task-coordinate">
        <a class="bt-task-link" href={sessionHref(id)}>{tr('tasks.viewCoordinator')}</a>
        {team.value.sessions[id]?.enabled === false ? <span class="ds-meta"> · {tr('tasks.coordinatorTeamStopped')}</span> : null}
      </span>
    );
  }
  const run = async () => {
    if (working || busy) return;
    if (!task.project) { onNeedsProject?.(); return; }
    setWorking(true);
    try {
      const out = await coordinateTask(task.id);
      setOpened(out.sessionId);
      onCoordinated?.(out.sessionId);
    } catch (e) {
      const body = e instanceof ApiError ? (e.body as { error?: string; detail?: string } | null) : null;
      const detail = body?.detail ?? body?.error ?? (e instanceof Error ? e.message : '');
      onError?.(body?.error === 'project-required' ? tr('tasks.startNeedsProject') : tr('tasks.startFailed', { detail }));
    } finally {
      setWorking(false);
    }
  };
  return <Button size="sm" variant="secondary" disabled={working || busy} onClick={() => void run()}>{tr('tasks.coordinate')}</Button>;
}
