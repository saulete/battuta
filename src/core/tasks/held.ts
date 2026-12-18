import { resolve } from 'node:path';
import type { BattutaTool } from '../../engine/engine.ts';
import { TaskError, type TaskService } from './service.ts';

/**
 * Tareas for a session its project holds to limits (spec 6, «Los límites de un proyecto»): what it writes
 * into a task, proposes about one, starts, takes, closes or delivers stays in its own project, so a
 * task never carries the project's text to another one, not even on a card for the person (a card is
 * weaker than a limit). One door for every task tool: the task named, the main task it joins, the
 * project it names and the task the session delivers must all be of its project.
 */

const WRITES = new Set([
  'create_task', 'update_task', 'start_task', 'take_task', 'complete_task', 'reopen_task', 'discard_task', 'deliver_task',
  'propose_task', 'propose_task_update', 'propose_task_removal',
]);
/** A task with no project starts and is taken in the session's own project: it does not leave it. */
const TAKES_OWN = new Set(['start_task', 'take_task']);

export const HELD_TASK = 'This session works in a project with limits: the tasks it writes, proposes, starts or closes stay in its own project.';

export interface HeldTaskDeps {
  /** Whether the session's project holds it to limits now. */
  held: () => Promise<boolean>;
  /** The session's project; null when it is gone. */
  own: () => string | null;
  tasks: () => TaskService | null;
  sessionId: string;
  person: string;
  /** A project id or path of this person, as its path; null when it is not one of theirs. */
  resolveProject?: (ref: string) => Promise<string | null>;
}

/** A place that could not be told: never the session's own project, so the call is refused. */
const UNKNOWN_PLACE = '\u0000unknown';

/** Where a call would write: each task's project it touches (null: none, a personal task). */
async function targets(d: HeldTaskDeps, name: string, args: Record<string, unknown>): Promise<(string | null)[]> {
  const tasks = d.tasks();
  if (!tasks) return [];
  const actor = { kind: 'session' as const, id: d.sessionId, for: d.person };
  // A task it cannot see is no target (the tool says so itself); any other failure is a place it
  // cannot tell, which refuses.
  const projectOf = async (id: string): Promise<string | null | undefined> => {
    try { return (await tasks.detail(id, actor, { reconcile: false })).task.project ?? null; } catch (e) {
      return e instanceof TaskError && e.code === 'not-found' ? undefined : UNKNOWN_PLACE;
    }
  };
  const out: (string | null)[] = [];
  if (typeof args.taskId === 'string') {
    const p = await projectOf(args.taskId);
    // A task it cannot see: the tool says so itself.
    if (p !== undefined && !(p === null && TAKES_OWN.has(name))) out.push(p);
  }
  if (typeof args.parentId === 'string') {
    const p = await projectOf(args.parentId);
    if (p !== undefined) out.push(p);
  }
  if (args.project === null) out.push(null);
  else if (typeof args.project === 'string' && args.project.trim()) out.push((await d.resolveProject?.(args.project.trim())) ?? null);
  if (name === 'deliver_task') {
    const t = await tasks.bySession(d.sessionId, actor).catch(() => UNKNOWN_PLACE);
    if (typeof t === 'string') out.push(UNKNOWN_PLACE);
    else if (t) out.push(t.project ?? null);
  }
  return out;
}

/** The task tools of one session, held to its project when its project holds it to limits. */
export function holdTaskTools(tools: readonly BattutaTool[], d: HeldTaskDeps): BattutaTool[] {
  return tools.map((tool) => (!WRITES.has(tool.name) ? tool : {
    ...tool,
    run: async (args, signal, meta) => {
      if (!(await d.held())) return tool.run(args, signal, meta);
      const own = d.own();
      if (!own) return { text: HELD_TASK, isError: true as const };
      const where = await targets(d, tool.name, args);
      if (where.some((p) => !p || resolve(p) !== resolve(own))) return { text: HELD_TASK, isError: true as const };
      return tool.run(args, signal, meta);
    },
  }));
}
