import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import {
  TaskService, TaskStore, TaskRunnerError, type TaskLimits, type TaskRunner, type TaskSessionInfo,
} from '../src/core/tasks/service.ts';
import { tempDir } from './helpers.ts';

export const ANA = { id: 'ana', name: 'Ana' };

/** A session manager that never starts a process: what the facade says to it is kept here. */
export class FakeRunner implements TaskRunner {
  readonly sessions = new Map<string, TaskSessionInfo>();
  /** What each start asked; `permissionMode` is what the manager gets: Manual unless said. */
  readonly starts: { text: string; cwd: string; assistant: string | null; model: string | null; worktree?: string; permissionMode: string }[] = [];
  readonly sends: { id: string; text: string; mode: string }[] = [];
  readonly abandoned: string[] = [];
  readonly closed: string[] = [];
  failStart: string | null = null;
  failSend: string | null = null;
  gone = new Set<string>();
  noFolder = false;
  /** The folders that are git checkouts: a subtask of a task makes a worktree there. */
  readonly repos = new Set<string>();
  /** Whether the Worktrees and Control de versiones modules allow making one (Oficina: off). */
  worktreesReady = true;
  private n = 0;

  async start(o: { cwd: string; text: string; name: string; assistant: string | null; model: string | null; worktree?: string; permissionMode?: string; beforeFirstTurn: (id: string) => Promise<void> }): Promise<string> {
    if (this.failStart) throw new TaskRunnerError(this.failStart);
    const id = `s${++this.n}`;
    this.starts.push({ text: o.text, cwd: o.cwd, assistant: o.assistant, model: o.model, ...(o.worktree ? { worktree: o.worktree } : {}), permissionMode: o.permissionMode ?? 'default' });
    // Linked before the first turn, as the manager does.
    await o.beforeFirstTurn(id);
    this.sessions.set(id, { id, state: 'starting', status: 'open', lastTurnOk: null, cwd: o.cwd, projectPath: o.cwd, assistant: o.assistant ?? 'claude-code', asks: 0, startError: null });
    return id;
  }
  async abandon(id: string): Promise<void> { this.abandoned.push(id); this.sessions.delete(id); }
  async close(id: string): Promise<void> { this.closed.push(id); const s = this.sessions.get(id); if (s) { s.status = 'closed'; s.state = 'closed'; } }
  async send(id: string, text: string, mode: 'now' | 'after'): Promise<void> {
    if (this.failSend) throw new TaskRunnerError(this.failSend);
    const s = this.sessions.get(id);
    if (!s) throw new TaskRunnerError('not-found');
    this.sends.push({ id, text, mode });
    s.status = 'open'; s.state = 'running';
  }
  session(id: string): TaskSessionInfo | null { return this.gone.has(id) ? null : this.sessions.get(id) ?? null; }
  async folderExists(): Promise<boolean> { return !this.noFolder; }
  async isRepo(path: string): Promise<boolean> { return this.repos.has(path); }
  async worktreeReady(path: string): Promise<boolean> { return this.worktreesReady && this.repos.has(path); }
}

export async function loopStore(limits?: TaskLimits, projectAllowed?: (ref: string) => Promise<string | null>) {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 0 });
  const store = new TaskStore({ store: guardDataStore(raw, ANA), person: ANA });
  const runner = new FakeRunner();
  const svc = new TaskService({ store, runner, person: ANA, ...(limits ? { limits } : {}), projectAllowed: projectAllowed ?? (async (ref) => ref) });
  return { dir, raw, store, runner, svc, close: async () => { await raw.close(); await cleanup(); } };
}
