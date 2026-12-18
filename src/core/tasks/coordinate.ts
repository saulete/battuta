import type { Actor } from '../access.ts';
import { coordinatePrompt, type TaskTexts } from './prompt.ts';
import { TaskRunnerError, type TaskRunner, type TaskTeam } from './runner.ts';
import { TaskError, type TaskStore } from './store.ts';
import type { TaskCoordinateView, TaskView } from '../../shared/tasks.ts';
import type { PermissionMode } from '../../shared/events.ts';

/** What «Coordinar» takes of the task service: its store, its sessions, the team and its lock. */
export interface TaskCoordinateDeps {
  store: TaskStore;
  runner: TaskRunner;
  team: TaskTeam | null;
  tr: TaskTexts;
  /** The person's default permission mode, the one a new session from the page starts with. */
  defaultMode: () => PermissionMode;
  personActor: () => Actor;
  checkedExistingProject: (project: string | null | undefined) => string | null;
  locked: <T>(id: string, fn: () => Promise<T>) => Promise<T>;
  assert: (id: string, actor: Actor, action: 'change') => Promise<TaskView>;
}

/**
 * «Coordinar» a main task: one session for the person, in the task's project and with its team on,
 * whose first message hands the pending slices to daughters. A second call while that session is
 * open answers the same one: the last `coordinated` event and the runner decide it, inside the
 * task's lock. The main task keeps its stage and its `sessionId`; only its history changes.
 */
export async function coordinateTask(
  d: TaskCoordinateDeps, id: string, actor: Actor,
): Promise<TaskCoordinateView> {
  if (actor.kind !== 'person') throw new TaskError('forbidden');
  return d.locked(id, async () => {
    await d.assert(id, actor, 'change');
    const detail = await d.store.detail(id, d.personActor());
    if (!detail) throw new TaskError('not-found');
    const task = detail.task;
    // The last coordinator, if the runner still has it open: the same session, never a second one.
    const last = detail.events.find((e) => e.action === 'coordinated');
    const running = last?.note ? d.runner.session(last.note) : null;
    if (running && running.status === 'open') return { sessionId: running.id, createdSession: false };
    const slices = detail.slices.filter((s) => s.stage !== 'discarded');
    if (!slices.length) throw new TaskError('not-container');
    if (task.stage === 'done' || task.stage === 'discarded') throw new TaskError('not-startable');
    const project = d.checkedExistingProject(task.project);
    if (!project) throw new TaskError('project-required');
    if (!d.team) throw new TaskError('start-failed', 'team-off');
    const text = coordinatePrompt(task, slices, d.tr);
    const name = d.tr('tasks.session.coordinateName', { text: task.text });
    let made: string | null = null;
    const beforeFirstTurn = async (sessionId: string): Promise<void> => {
      made = sessionId;
      // The link first: if anything fails before the switch, the abandoned session never has its
      // team on. The switch is the same per-session one the page uses; the click is the consent.
      await d.store.note(id, 'coordinated', actor, sessionId);
      await d.team!.enable(sessionId);
    };
    try {
      // The session applies the rule of every launch: «Saltarse los permisos» not allowed in Ajustes
      // starts it in Manual, and its chat says so.
      await d.runner.start({ cwd: project, text, name, assistant: task.assistant, model: task.model, permissionMode: d.defaultMode(), beforeFirstTurn });
    } catch (e) {
      if (made) await d.runner.abandon(made).catch(() => {});
      const code = e instanceof TaskRunnerError ? e.code : 'error';
      throw new TaskError('start-failed', code);
    }
    if (!made) throw new TaskError('start-failed', 'no-session');
    return { sessionId: made, createdSession: true };
  });
}
