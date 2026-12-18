import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { Worktrees } from '../../core/worktrees.ts';
import { tailLines } from '../../system/store.ts';
import type { PushJobs } from '../../core/push-jobs.ts';
import { mergeWorktreeRoute } from '../worktree-merge.ts';
import type { RepoTrustSource } from '../../system/repo-runners.ts';

const PathSchema = z.object({ repo: z.string().min(1).max(4096), path: z.string().min(1).max(4096) });
const ModeSchema = z.object({ mode: z.enum(['test', 'real']) });
/** A step of «Juntar con main» asked of a session: its commit, bringing main in, a PR, or main's commit. */
export const ASK_KINDS = ['commit', 'update', 'pr', 'commit-main'] as const;
export type AskKind = (typeof ASK_KINDS)[number];
const AskSchema = PathSchema.extend({ kind: z.enum(ASK_KINDS) });

export interface WorktreeRouteDeps {
  worktrees: Worktrees;
  /** The project path for an id (only known projects; a path from the page is never trusted alone). */
  repoOf: (projectId: string) => Promise<string | null>;
  isKnownRepo: (path: string) => Promise<boolean>;
  askMerge: (repo: string, path: string) => Promise<string>;
  /** Asks the session that can do the step (the worktree's, or main's for its commit); returns its id. */
  askStep: (repo: string, path: string, kind: AskKind) => Promise<string>;
  cleanup: { log: string; getMode: () => 'test' | 'real'; setMode: (m: 'test' | 'real') => Promise<void> };
  refreshParked: () => Promise<void>;
  /** A merge refused for want of an author (`no-identity`): Estado checks the author again. */
  authorMissing?: () => void;
  /** «Subir»'s jobs, the panel's own (push-jobs.ts), and the person's answers about repositories. */
  pushes: PushJobs;
  repoTrust?: RepoTrustSource;
}

/** Worktrees of a project and their actions (spec 6), and Ajustes › Limpieza. */
export function worktreeRoutes(d: WorktreeRouteDeps): Route[] {
  const viewOf = async (b: { repo: string; path: string }) => {
    if (!(await d.isKnownRepo(b.repo))) throw new HttpError(404, 'not-found');
    const w = await d.worktrees.exactly(b.repo, b.path);
    if (!w) throw new HttpError(404, 'not-found');
    return w;
  };
  const checked = async (b: { repo: string; path: string }) => { await viewOf(b); return b; };
  /** One of Battuta's (or not known): another tool's worktree is never Battuta's to merge, ask about or remove. */
  const ours = async (b: { repo: string; path: string }) => {
    const w = await viewOf(b);
    if (w.owner === 'foreign') throw new HttpError(409, 'foreign');
    return w;
  };
  return [
    {
      method: 'GET', path: '/api/projects/:pid/worktrees', access: 'session',
      handler: async ({ res, params }) => {
        const repo = await d.repoOf(params.pid!);
        if (!repo) throw new HttpError(404, 'not-found');
        sendJson(res, 200, await d.worktrees.forProject(repo));
      },
    },
    {
      // The worktree a session works in, alone (its git pill and panel): null for main or a folder in none.
      method: 'GET', path: '/api/projects/:pid/worktree', access: 'session',
      handler: async ({ res, params, url }) => {
        const repo = await d.repoOf(params.pid!);
        if (!repo) throw new HttpError(404, 'not-found');
        const folder = url.searchParams.get('path') ?? '';
        if (!folder || folder.length > 4096) throw new HttpError(400, 'bad-path');
        sendJson(res, 200, await d.worktrees.forWorktree(repo, folder));
      },
    },
    {
      method: 'POST', path: '/api/worktrees/merge', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(PathSchema);
        const out = await mergeWorktreeRoute({
          worktrees: d.worktrees, isKnownRepo: d.isKnownRepo, refreshParked: d.refreshParked,
          ...(d.authorMissing ? { authorMissing: d.authorMissing } : {}),
        }, b);
        sendJson(res, out.status, out.body);
      },
    },
    {
      method: 'POST', path: '/api/worktrees/push', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(PathSchema);
        if (!(await d.isKnownRepo(b.repo))) throw new HttpError(404, 'not-found');
        // «Subir» after «Juntar con main»: only when main can be pushed (it follows a remote branch, is
        // ahead of it and does not only take pull requests), and then the panel's own push (push-jobs.ts):
        // with its hooks in a trusted repository, in the background when it has a pre-push hook.
        if (!(await d.worktrees.pushable(b.repo))) { sendJson(res, 409, { error: 'git', detail: 'not-pushable' }); return; }
        const a = await d.pushes.push(b.repo, d.repoTrust);
        sendJson(res, a.status, a.status === 200 ? { ok: true } : a.body);
      },
    },
    {
      // How a «Subir» going on in the background ended (the same job the panel shows).
      method: 'GET', path: '/api/worktrees/push-status', access: 'session',
      handler: async ({ res, url }) => {
        const repo = url.searchParams.get('repo') ?? '';
        if (!(await d.isKnownRepo(repo))) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { push: await d.pushes.view(repo) });
      },
    },
    {
      method: 'POST', path: '/api/worktrees/ask', access: 'session',
      handler: async ({ res, body }) => {
        const raw = await body(AskSchema);
        await ours(raw);
        sendJson(res, 200, { sessionId: await d.askStep(raw.repo, raw.path, raw.kind) });
      },
    },
    {
      method: 'POST', path: '/api/worktrees/ask-merge', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(PathSchema);
        await ours(b);
        sendJson(res, 200, { sessionId: await d.askMerge(b.repo, b.path) });
      },
    },
    {
      method: 'POST', path: '/api/worktrees/trash', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(PathSchema);
        const w = await ours(b);
        await d.worktrees.trash(b.repo, b.path, w.branch);
        await d.refreshParked();
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/worktrees/untrash', access: 'session',
      handler: async ({ res, body }) => {
        const b = await checked(await body(PathSchema));
        await d.worktrees.untrash(b.path);
        await d.refreshParked();
        sendEmpty(res, 204);
      },
    },
    { method: 'GET', path: '/api/cleanup', access: 'session', handler: async ({ res }) => sendJson(res, 200, { mode: d.cleanup.getMode(), log: await tailLines(d.cleanup.log, 200) }) },
    { method: 'POST', path: '/api/cleanup/mode', access: 'session', handler: async ({ res, body }) => { await d.cleanup.setMode((await body(ModeSchema)).mode); sendEmpty(res, 204); } },
  ];
}

