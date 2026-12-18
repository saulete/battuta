import type { TaskSessionView } from '../../shared/tasks.ts';
import type { PermissionMode } from '../../shared/events.ts';

/** The session of a task as the loop reads it; null when it is no longer known. */
export interface TaskSessionInfo extends TaskSessionView {
  /** The session it answers to («Responde a»), when it is a daughter: the team's registry. */
  parentId?: string | null;
}

/** The session states after which a task no longer waits for a new turn. */
export const SESSION_ENDED = new Set(['idle', 'dormant', 'closed']);

/** The brakes a slice or a daughter respects besides its own: the team's and the assistant's. */
export interface TaskLimits {
  /** Open daughters of the person's coordinators (team.openChildren, the cap). */
  openChildren: () => number;
  /** How many of those hold a session now. */
  activeChildren: () => number;
}

/** What a task asks of the team when it starts a daughter: its own door, brakes and «Responde a». */
export interface TaskTeamCreate {
  parentId: string;
  /** Where it works: the task's project, already checked against the person's. */
  cwd: string;
  text: string;
  name: string;
  assistant: string | null;
  model: string | null;
  /** A new worktree of its own, when the project is a git checkout. */
  worktree?: string;
  /** Reuse the worktree of that name if it is still there (a task reopened and started again). */
  reuseWorktree?: boolean;
  /** The mode the caller asked for; without it, the coordinator's own. The team's bypass rule applies either way. */
  permissionMode?: PermissionMode;
  beforeFirstTurn: (id: string) => Promise<void>;
}

/** The team as the tasks see it: one way to create a daughter, never a second list of children. */
export interface TaskTeam {
  enabled: (parentSessionId: string) => boolean;
  /** Turns this session's team on: the same switch the page uses, for a coordinator started here. */
  enable: (sessionId: string) => Promise<void>;
  create: (o: TaskTeamCreate) => Promise<{ id: string; notice?: string }>;
}

/** What a task's start failed with: the named error of the session manager. */
export class TaskRunnerError extends Error {
  readonly code: string;
  constructor(code: string, message?: string) {
    super(message ?? code);
    this.name = 'TaskRunnerError';
    this.code = code;
  }
}

/**
 * The sessions behind a task, as the tasks' facade sees them. The wiring brings the real manager,
 * the tests a fake one: the facade never opens a process of its own.
 */
export interface TaskRunner {
  /**
   * Starts a session. `beforeFirstTurn` runs inside it, before the first message goes out. Without
   * `permissionMode`, in Manual («default»).
   */
  start(o: { cwd: string; text: string; name: string; assistant: string | null; model: string | null; worktree?: string; existingWorktree?: string; permissionMode?: PermissionMode; beforeFirstTurn: (id: string) => Promise<void> }): Promise<string>;
  /** A worktree Battuta made for this task that no open session is inside; null when it is not there. */
  existingWorktree?: (projectPath: string, name: string) => Promise<{ cwd: string; name: string } | null>;
  /** Stops or closes a session a failed start had just made, so a retry leaves no orphan. */
  abandon(id: string): Promise<void>;
  /** Closes a session the person is done with: accept, discard, reopen or unmark. */
  close(id: string): Promise<void>;
  /** A message to a session; it reopens a closed or archived one with the same id. */
  send(id: string, text: string, mode: 'now' | 'after'): Promise<void>;
  session(id: string): TaskSessionInfo | null;
  folderExists(path: string): Promise<boolean>;
  /** Whether this folder is a git checkout: a daughter works in a Battuta worktree there. */
  isRepo?: (path: string) => Promise<boolean>;
  /** Whether Battuta can make a worktree here now: git, with the Worktrees and Control de versiones modules on. */
  worktreeReady?: (path: string) => Promise<boolean>;
}
