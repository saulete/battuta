import type { Actor, Decision } from '../access.ts';

/** The person of a data folder, as the actor every own action uses. */
export const personActor = (person: { id: string }): Actor => ({ kind: 'person', id: person.id });

/**
 * A task's permissions (spec 6), one pure rule and no grants:
 *
 * - the person may do everything with their task;
 * - a session works for one person and never sees another person's task;
 * - a session may create and read the person's tasks; the project it names is checked by the
 *   service, which knows the person's projects;
 * - a session may start a task nobody works on, in the project of the task or, if it has none, in
 *   the session's own (the service checks it is one of the person's, never a system folder), and
 *   edit, complete, discard or reopen a task nobody works on in its project or one it created; on
 *   the task it works on now it may also deliver;
 * - a coordinator whose team is on and to which the task's session answers (the team's registry
 *   says so) may change, complete, discard or reopen it; that is a computed fact of the session,
 *   never `originSessionId`, which stays who created the task;
 * - it takes a task nobody works on when it is in the session's project, or when it has none and
 *   the session's project is a known one (then it takes it); another project runs its own session;
 * - accepting and asking for changes stay the person's (the delivery review is the person's), and
 *   removing for good is only the person's;
 * - proposing a creation, a change or a removal keeps its own, narrower rule;
 * - an actor of another person gets `no`, before anything else.
 *
 * Kept pure so the API, the facade and a session's tool ask the same question and answer the same.
 */
export type TaskAction =
  | 'see' | 'add' | 'change' | 'remove' | 'start' | 'take' | 'deliver' | 'changes' | 'accept'
  | 'complete' | 'discard' | 'reopen' | 'propose' | 'add-slice';

/** The task as the rule reads it: who works on it, where it came from, and its project. */
export interface TaskForAccess {
  sessionId: string | null;
  originSessionId?: string | null;
  project?: string | null;
}

/**
 * The person's id, the actor, the task it is about, where the session works, the action, and whether
 * the task's session is a daughter of the actor in the team's registry. A session reads the person's
 * tasks; a personal task with no project is still the person's.
 */
export function may(o: {
  personId: string; actor: Actor; task: TaskForAccess | null; action: TaskAction;
  sessionProject?: string | null;
  /**
   * The task's session answers to this actor while its team is on (computed by the service): it
   * counts as the actor's for change, complete, discard and reopen, never as `originSessionId`
   * (who created the task stays).
   */
  daughterOf?: boolean;
}): Decision {
  const { actor } = o;
  if (actor.kind === 'person') return actor.id === o.personId ? 'yes' : 'no';
  // Anything that works for this person; anything for somebody else is never this person's.
  if (actor.for !== o.personId) return 'no';
  if (actor.kind !== 'session') return 'no';
  // Creating and reading are the person's own store; the service checks the project it names.
  if (o.action === 'add' || o.action === 'see') return 'yes';
  if (!o.task) return 'no';
  const current = o.task.sessionId === actor.id;
  const delegated = !!o.daughterOf
    && (o.action === 'change' || o.action === 'complete' || o.action === 'discard' || o.action === 'reopen');
  const mine = current || o.task.originSessionId === actor.id || delegated;
  const sameProject = !!o.task.project && !!o.sessionProject && o.task.project === o.sessionProject;
  // Adding a slice asks about the main task: a container without a session that is the session's,
  // in its project, or a personal one without a project. It never lets the session edit that main.
  if (o.action === 'add-slice') {
    // The main task is only the destination: a container without a session, of the session's
    // project, its own, or personal without a project.
    return !o.task.sessionId && (!o.task.project || sameProject || o.task.originSessionId === actor.id) ? 'yes' : 'no';
  }
  if (o.action === 'propose') {
    return mine || sameProject ? 'yes' : 'no';
  }
  if (o.action === 'take') {
    return (!o.task.sessionId || o.task.sessionId === actor.id) && (sameProject || !o.task.project) ? 'yes' : 'no';
  }
  if (o.action === 'start') {
    return !o.task.sessionId || mine ? 'yes' : 'no';
  }
  if (o.action === 'change' || o.action === 'complete' || o.action === 'discard' || o.action === 'reopen') {
    return mine || (!o.task.sessionId && sameProject) ? 'yes' : 'no';
  }
  if (o.action === 'deliver') return current ? 'yes' : 'no';
  // Accepting, asking for changes and removing for good are the person's.
  return 'no';
}
