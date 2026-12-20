import { randomUUID } from 'node:crypto';
import type { SessionManager } from '../core/sessions.ts';
import { existingTaskWorktree } from '../core/task-worktree.ts';
import type { DataStore } from '../core/data-store.ts';
import type { SessionSummary } from '../shared/api.ts';
import type { AssistantId } from '../shared/assistants.ts';
import type { PermissionMode } from '../shared/events.ts';
import type { BattutaTool } from '../engine/engine.ts';
import type { TaskTexts, TaskMergeOutcome, TaskTeam, TaskLimits } from '../core/tasks/index.ts';
import type { Team } from '../core/team/index.ts';
import type { WorktreeView } from '../core/worktrees.ts';
import { taskServiceFor, deliverTaskFor, freeTaskToolsFor, proposeTaskFor, proposeTaskRemovalFor, proposeTaskUpdateFor, cleanTaskBlock, TaskStore, TaskProposals, holdTaskTools } from '../core/tasks/index.ts';
import type { FirstStepsAdd, FirstStepsAddSlice } from '../core/first-steps/index.ts';
import { TASK_BRIEF_MAX } from '../shared/tasks.ts';
import { taskRoutes } from './routes/tasks.ts';
import type { Route } from './http.ts';
import type { Exporter } from '../system/export/exporter.ts';

/**
 * The tasks' way to the team: the same switch, brakes and «Responde a» a coordinator uses for any
 * daughter. No second list of children and no second door.
 */
export function taskTeamFor(team: () => Team | null): TaskTeam {
  return {
    enabled: (parentSessionId) => team()?.enabled(parentSessionId) ?? false,
    enable: async (sessionId) => {
      const t = team();
      if (!t) throw Object.assign(new Error('team-off'), { code: 'team-off' });
      await t.setEnabled(sessionId, true);
    },
    create: async (o) => {
      const t = team();
      if (!t) throw Object.assign(new Error('team-off'), { code: 'team-off' });
      return t.create({
        parentId: o.parentId, cwd: o.cwd, prompt: o.text, name: o.name,
        ...(o.assistant ? { assistant: o.assistant as AssistantId } : {}),
        ...(o.model ? { model: o.model } : {}),
        // The coordinator's own mode unless one is asked; team/create keeps it within the coordinator's.
        ...(o.permissionMode ? { permissionMode: o.permissionMode } : {}), inheritMode: true,
        ...(o.worktree ? { site: { kind: 'worktree' as const, name: o.worktree }, reuseWorktree: o.reuseWorktree === true } : {}),
        beforeFirstTurn: o.beforeFirstTurn,
      });
    },
  };
}

/** Everything Tareas gives the rest of Battuta: its service, its proposals, its routes, its tools and its session events. */
export function taskWiring(o: {
  store: DataStore | null; person: { id: string; name: string };
  sessions: () => SessionManager | null; folderExists: (path: string) => Promise<boolean>;
  publish: (type: string, data: unknown) => void;
  texts: TaskTexts;
  shown: () => readonly { id: string; path: string; sessionId: string; caption: string; removed?: unknown }[];
  /** The team's brakes a slice or a daughter counts on (team.openChildren and its active daughters). */
  limits?: TaskLimits;
  /** Writes the waiting proposals to disk; absent in a wiring without one (a test). */
  persistProposals?: () => Promise<void>;
  /** A known project of this person, as its path; absent in a wiring without one (a test). */
  resolveProject?: (ref: string) => Promise<string | null>;
  /** A folder of the system, never a project a session writes a task into. */
  isSystemFolder?: (path: string) => boolean;
  /** Whether a project holds its sessions to limits (spec 6, «Los límites de un proyecto»): their tasks stay in it. */
  heldProject?: (projectPath: string) => Promise<boolean>;
  /** The team, when its store is loaded: a task with `parentSession` asks it for a daughter. */
  team?: () => Team | null;
  /** This person's default permission mode (Ajustes), for «Coordinar». */
  defaultMode?: () => PermissionMode;
  /** Whether a folder is a git checkout: a subtask works in a Battuta worktree there. */
  isRepo?: (path: string) => Promise<boolean>;
  /** Whether Battuta can make a worktree now: git, with the Worktrees and Control de versiones modules on. */
  worktreeReady?: (path: string) => Promise<boolean>;
  /** The project's worktrees, to reuse the one of a task when it is still free. */
  worktrees?: (projectPath: string) => Promise<WorktreeView[]>;
  /** The one merge path, shared with POST /api/worktrees/merge. */
  mergeWorktree?: (repo: string, path: string) => Promise<TaskMergeOutcome>;
  /** The existing Word/Excel converter, for «Exportar a Word»; read lazily, after the assistants are wired. */
  exporter?: () => Exporter | null;
}): {
  /** The two doors «Primeros pasos» uses, never the whole service. */
  add: FirstStepsAdd | null;
  addSlice: FirstStepsAddSlice | null;
  routes: () => Route[];
  tools: (sessionId: string) => BattutaTool[];
  proposals: TaskProposals;
  published: (s: SessionSummary) => void;
  removed: (id: string) => void;
  /** Waits for the writes the session events started (a stop closes the store after them). */
  flush: () => Promise<void>;
} {
  const filesOf = async (sessionId: string) => o.shown()
    .filter((r) => r.sessionId === sessionId && !r.removed)
    .slice(0, 50)
    .map((r) => ({ id: r.id, sessionId: r.sessionId, path: r.path, name: null, caption: r.caption }));
  // The service, not only the tool, refuses a project that is not the person's or is a system
  // folder: another door that calls it directly cannot skip the check.
  const projectAllowed = async (ref: string) => {
    // Without both checks there is no way to say a folder is one of the person's and not the
    // system's: fail closed.
    if (!o.resolveProject || !o.isSystemFolder) return null;
    const path = await o.resolveProject(ref);
    return path && !o.isSystemFolder(path) ? path : null;
  };
  /** A worktree Battuta made for this task, if it still exists and no open session is inside. */
  const existingWorktree = o.worktrees
    ? (projectPath: string, name: string) => existingTaskWorktree(o.worktrees, () => o.sessions()?.list() ?? [], projectPath, name)
    : undefined;
  const service = o.store ? taskServiceFor({
    store: o.store, person: o.person, sessions: o.sessions, folderExists: o.folderExists, filesOf, texts: o.texts,
    ...(o.limits ? { limits: o.limits } : {}),
    projectAllowed,
    ...(o.isSystemFolder ? { isSystemFolder: o.isSystemFolder } : {}),
    ...(o.team ? { team: taskTeamFor(o.team) } : {}),
    ...(o.defaultMode ? { defaultMode: o.defaultMode } : {}),
    ...(o.isRepo ? { isRepo: o.isRepo } : {}),
    ...(o.worktreeReady ? { worktreeReady: o.worktreeReady } : {}),
    ...(existingWorktree ? { existingWorktree } : {}),
    ...(o.worktrees || o.mergeWorktree
      ? { merge: { worktrees: o.worktrees ?? null, mergeWorktree: o.mergeWorktree ?? null } }
      : {}),
  }) : null;
  /**
   * The first steps get a store of their own so their placedAt follows the creation order, one
   * millisecond apart: Tareas lists the newest first and the guide creates them backwards.
   */
  let stepAt = 0;
  const stepNow = () => {
    if (!stepAt) stepAt = Date.now();
    return stepAt++;
  };
  const stepStore = o.store ? new TaskStore({ store: o.store, person: o.person, now: stepNow }) : null;
  const stepBrief = (text: string) => cleanTaskBlock(text).slice(0, TASK_BRIEF_MAX);
  const add: FirstStepsAdd | null = stepStore ? async (text, x) => stepStore.add(text, {
    ...(x.id ? { id: x.id } : {}), project: x.project, brief: stepBrief(x.brief),
  }) : null;
  const addSlice: FirstStepsAddSlice | null = stepStore ? async (parentId, text, x) => stepStore.add(text, {
    ...(x.id ? { id: x.id } : {}), parentId, project: x.project, brief: stepBrief(x.brief),
  }) : null;
  const proposals = new TaskProposals({ newId: randomUUID, ...(o.persistProposals ? { persist: o.persistProposals } : {}) });
  proposals.onChange(() => o.publish('task-proposals', proposals.list()));
  const changed = () => o.publish('tasks', {});
  /** The writes a session event started, by the session's `published` or `removed`. */
  const writing = new Set<Promise<unknown>>();
  const track = (p: Promise<unknown>): void => {
    writing.add(p);
    void p.then(() => writing.delete(p), () => writing.delete(p));
  };
  return {
    add,
    addSlice,
    routes: () => taskRoutes({ tasks: () => service, proposals: () => proposals, changed, ...(o.exporter ? { exporter: o.exporter } : {}) }),
    tools: (sessionId) => {
      const wrap = (tool: BattutaTool): BattutaTool => ({
        ...tool,
        run: async (args, signal, meta) => {
          try { return await tool.run(args, signal, meta); } finally { changed(); }
        },
      });
      const session = o.sessions()?.view(sessionId)?.summary;
      const who = session ? { projectPath: session.projectPath, assistant: session.assistant } : null;
      const tools = [wrap(deliverTaskFor({ tasks: () => service, sessionId, person: o.person.id }))];
      // A routine's run is not a session of the person's: it neither creates tasks nor proposes one.
      if (session?.origin !== 'routine') {
        tools.push(...freeTaskToolsFor({
          tasks: () => service, sessionId, person: o.person.id, who: () => who,
          ...(o.resolveProject ? { resolveProject: o.resolveProject } : {}),
          ...(o.isSystemFolder ? { isSystemFolder: o.isSystemFolder } : {}),
        }).map(wrap));
        const deps = { tasks: () => service, proposals: () => proposals, sessionId, who: () => who };
        tools.push(
          wrap(proposeTaskFor(deps)),
          wrap(proposeTaskUpdateFor(deps)),
          wrap(proposeTaskRemovalFor(deps)),
        );
      }
      if (!o.heldProject || !who) return tools;
      const heldProject = o.heldProject;
      return holdTaskTools(tools, {
        held: () => heldProject(who.projectPath), own: () => who.projectPath, tasks: () => service, sessionId, person: o.person.id,
        ...(o.resolveProject ? { resolveProject: o.resolveProject } : {}),
      });
    },
    proposals,
    published: (s) => {
      if (!service?.knowsSession(s.id)) return;
      track(service.onSession({
        id: s.id, state: s.state, status: s.status, lastTurnOk: s.lastTurnOk, cwd: s.cwd,
        projectPath: s.projectPath, assistant: s.assistant, asks: s.asks.length, startError: s.startError ?? null,
      }).then((c) => { if (c) changed(); }, (e: unknown) => console.error('task session:', e)));
    },
    removed: (id) => {
      proposals.dropForSession(id);
      if (!service) return;
      track(service.onSessionRemoved(id).then((c) => { if (c) changed(); }, (e: unknown) => console.error('task session removed:', e)));
    },
    flush: async () => { while (writing.size) await Promise.allSettled([...writing]); },
  };
}
