import type { SessionManager } from '../sessions.ts';
import { SessionError } from '../sessions.ts';
import type { DataStore } from '../data-store.ts';
import { TaskRunnerError, TaskService, TaskStore, type TaskLimits, type TaskRunner } from './service.ts';
import type { TaskMergePorts } from './merge.ts';
import type { TaskTeam } from './runner.ts';
import type { PermissionMode } from '../../shared/events.ts';
import { deliverTaskTool, proposeTaskRemovalTool, proposeTaskTool, proposeTaskUpdateTool } from './tool.ts';
import {
  completeTaskTool, createTaskTool, discardTaskTool, getTaskTool, listTasksTool, reopenTaskTool, startTaskTool,
  takeTaskTool, updateTaskTool, type FreeTaskDeps,
} from './tool-free.ts';
import type { TaskProposals } from './proposals.ts';
import type { BattutaTool } from '../../engine/engine.ts';
import type { TaskTexts } from './service.ts';

/** The sessions behind a task, wired to the real manager; a fake one in the tests. */
export function taskRunnerFor(o: {
  sessions: () => SessionManager | null;
  folderExists: (path: string) => Promise<boolean>;
  /** Whether a folder is a git checkout, for a subtask's own worktree. */
  isRepo?: (path: string) => Promise<boolean>;
  /** Whether Battuta can make a worktree now: git, with the Worktrees and Control de versiones modules on. */
  worktreeReady?: (path: string) => Promise<boolean>;
  /** A Battuta worktree of this task with no open session inside, to reuse it (folder and name). */
  existingWorktree?: (projectPath: string, name: string) => Promise<{ cwd: string; name: string } | null>;
}): TaskRunner {
  return {
    start: async (x) => {
      const s = o.sessions();
      if (!s) throw new TaskRunnerError('stopping');
      try {
        return await s.create({
          cwd: x.cwd, text: x.text, name: x.name, permissionMode: x.permissionMode ?? 'default',
          ...(x.assistant ? { assistant: x.assistant as 'claude-code' | 'opencode' } : {}),
          ...(x.model ? { model: x.model } : {}),
          ...(x.worktree ? { worktree: x.worktree } : {}),
          ...(x.existingWorktree ? { existingWorktree: x.existingWorktree } : {}),
          beforeFirstTurn: x.beforeFirstTurn,
        });
      } catch (e) {
        throw new TaskRunnerError(e instanceof SessionError ? e.code : 'unknown', e instanceof Error ? e.message : undefined);
      }
    },
    abandon: async (id) => {
      const s = o.sessions();
      if (!s) return;
      try { await s.close(id); } catch { await s.dropWaiting(id).catch(() => {}); }
    },
    close: async (id) => {
      const s = o.sessions();
      if (!s) return;
      try { await s.close(id); } catch (e) { if (!(await s.dropWaiting(id).catch(() => false))) throw e; }
    },
    send: async (id, text, mode) => {
      const s = o.sessions();
      if (!s) throw new TaskRunnerError('not-found');
      try { await s.send(id, text, mode); } catch (e) {
        throw new TaskRunnerError(e instanceof SessionError ? e.code : 'unknown', e instanceof Error ? e.message : undefined);
      }
    },
    session: (id) => {
      const v = o.sessions()?.view(id)?.summary;
      return v ? {
        id: v.id, state: v.state, status: v.status, lastTurnOk: v.lastTurnOk, cwd: v.cwd,
        projectPath: v.projectPath, worktree: v.worktree ?? null, assistant: v.assistant,
        asks: v.asks.length, startError: v.startError ?? null, parentId: v.parentId ?? null,
      } : null;
    },
    folderExists: o.folderExists,
    ...(o.isRepo ? { isRepo: o.isRepo } : {}),
    ...(o.worktreeReady ? { worktreeReady: o.worktreeReady } : {}),
    ...(o.existingWorktree ? { existingWorktree: o.existingWorktree } : {}),
  };
}

/** This person's tasks over the data store, with the loop wired to the sessions. */
export function taskServiceFor(o: {
  store: DataStore; person: { id: string; name: string };
  sessions: () => SessionManager | null; folderExists: (path: string) => Promise<boolean>;
  filesOf?: (sessionId: string) => Promise<{ id: string | null; sessionId: string | null; path: string; name: string | null; caption: string | null }[]>;
  texts?: TaskTexts;
  limits?: TaskLimits;
  /** A known project of the person, as its path; without it a session does not write a project. */
  projectAllowed?: (ref: string) => Promise<string | null>;
  /** The team's door, for a task started with `parentSession`. */
  team?: TaskTeam;
  /** The person's default permission mode, for «Coordinar». */
  defaultMode?: () => PermissionMode;
  /** A folder of the system: never a task's project, also for the person. */
  isSystemFolder?: (path: string) => boolean;
  /** Whether a folder is a git checkout, for a subtask's own worktree. */
  isRepo?: (path: string) => Promise<boolean>;
  /** Whether Battuta can make a worktree now: git, with the Worktrees and Control de versiones modules on. */
  worktreeReady?: (path: string) => Promise<boolean>;
  /** A Battuta worktree of this task with no open session inside, to reuse it (folder and name). */
  existingWorktree?: (projectPath: string, name: string) => Promise<{ cwd: string; name: string } | null>;
  /** The task's merge: its worktrees and the one merge path; absent when Tareas does not offer it. */
  merge?: TaskMergePorts;
}): TaskService {
  return new TaskService({
    store: new TaskStore({ store: o.store, person: o.person }),
    person: o.person,
    runner: taskRunnerFor({
      sessions: o.sessions, folderExists: o.folderExists,
      ...(o.isRepo ? { isRepo: o.isRepo } : {}), ...(o.worktreeReady ? { worktreeReady: o.worktreeReady } : {}),
      ...(o.existingWorktree ? { existingWorktree: o.existingWorktree } : {}),
    }),
    ...(o.filesOf ? { filesOf: o.filesOf } : {}),
    ...(o.texts ? { texts: o.texts } : {}),
    ...(o.limits ? { limits: o.limits } : {}),
    ...(o.projectAllowed ? { projectAllowed: o.projectAllowed } : {}),
    ...(o.isSystemFolder ? { isSystemFolder: o.isSystemFolder } : {}),
    ...(o.team ? { team: o.team } : {}),
    ...(o.defaultMode ? { defaultMode: o.defaultMode } : {}),
    ...(o.merge ? { merge: o.merge } : {}),
  });
}


/** deliver_task wired to the session's own register of shown files. */
export function deliverTaskFor(o: { tasks: () => TaskService | null; sessionId: string; person: string }): BattutaTool {
  return deliverTaskTool({ tasks: o.tasks, sessionId: o.sessionId, person: o.person });
}

/** The free flow's tools: create, read, take, edit, start, complete, reopen and discard a task. */
export function freeTaskToolsFor(o: FreeTaskDeps): BattutaTool[] {
  return [
    createTaskTool(o), listTasksTool(o), getTaskTool(o), takeTaskTool(o), updateTaskTool(o),
    startTaskTool(o), completeTaskTool(o), reopenTaskTool(o), discardTaskTool(o),
  ];
}

/** propose_task and its siblings, wired to this session's project and agent and to the waiting proposals. */
export function proposeTaskFor(o: {
  tasks: () => TaskService | null; proposals: () => TaskProposals | null; sessionId: string;
  who: () => { projectPath: string; assistant: string } | null;
}): BattutaTool {
  return proposeTaskTool({ tasks: o.tasks, proposals: o.proposals, sessionId: o.sessionId, who: o.who });
}

export function proposeTaskUpdateFor(o: {
  tasks: () => TaskService | null; proposals: () => TaskProposals | null; sessionId: string;
  who: () => { projectPath: string; assistant: string } | null;
}): BattutaTool {
  return proposeTaskUpdateTool({ tasks: o.tasks, proposals: o.proposals, sessionId: o.sessionId, who: o.who });
}

export function proposeTaskRemovalFor(o: {
  tasks: () => TaskService | null; proposals: () => TaskProposals | null; sessionId: string;
  who: () => { projectPath: string; assistant: string } | null;
}): BattutaTool {
  return proposeTaskRemovalTool({ tasks: o.tasks, proposals: o.proposals, sessionId: o.sessionId, who: o.who });
}
