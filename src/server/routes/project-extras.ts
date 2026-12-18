import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import type { Projects } from '../../core/projects.ts';
import type { ExternalSessions } from '../../core/external.ts';
import type { Worktrees } from '../../core/worktrees.ts';
import { type SessionManager, SessionError } from '../../core/sessions.ts';
import type { Trash } from '../../core/trash.ts';
import type { ExternalView } from '../../shared/api.ts';
import { folderSize } from '../../system/fsinfo.ts';
import type { BatchRemoved, SkipReason } from './external.ts';

export interface ProjectExtrasDeps {
  projects: Pick<Projects, 'find'>;
  external: Pick<ExternalSessions, 'automaticOf' | 'live' | 'one' | 'invalidate'>;
  worktrees: Pick<Worktrees, 'forProject'>;
  /** Sizes on disk already measured, by folder, with when (kept 5 minutes). */
  sizeCache: Map<string, { at: number; v: { bytes: number; complete: boolean } }>;
  sessions: Pick<SessionManager, 'owns' | 'view' | 'close' | 'remove'>;
  trash: Pick<Trash, 'list'>;
  /** The outside sessions' removal, with the rules of «Borrar…». */
  outside: { removeMany: (views: ExternalView[]) => Promise<BatchRemoved> };
  /** Where a clone goes when the person chose no folder. */
  cloneDir: () => string;
  /** Reads the outside sessions alive now; `lastShown` is what the page was last told (JSON). */
  pollLive: () => Promise<void>;
  lastShown: () => string;
}

/** A project's automatic sessions and sizes on disk, the clone's folder and the outside sessions alive (spec 6). */
export function projectExtrasRoutes(d: ProjectExtrasDeps): Route[] {
  const { projects, external, worktrees, sizeCache, sessions, trash, outside } = d;
  return [
    {
      // «Automáticas · N» and the old ones (more than 30 days, not running) that «Borrar» offers (spec 6).
      method: 'GET', path: '/api/projects/:pid/automatic', access: 'session',
      handler: async ({ res, params }) => {
        const p = await projects.find(params.pid!);
        if (!p) throw new HttpError(404, 'not-found');
        const all = await external.automaticOf(p.path);
        const old = all.filter((x) => !x.alive && x.lastActivity < Date.now() - 30 * 864e5);
        sendJson(res, 200, { total: all.length, bytes: all.reduce((n, x) => n + x.size, 0), old: old.map((x) => x.id), oldBytes: old.reduce((n, x) => n + x.size, 0) });
      },
    },
    {
      // Sizes on disk (spec 6, «worktrees con su tamaño»): the main checkout without its worktrees,
      // and each worktree. Slow folders give a lower bound (complete: false); cached 5 minutes.
      method: 'GET', path: '/api/projects/:pid/sizes', access: 'session',
      handler: async ({ res, params }) => {
        const p = await projects.find(params.pid!);
        if (!p) throw new HttpError(404, 'not-found');
        const wts = (await worktrees.forProject(p.path).catch(() => [])).map((w) => w.path);
        const size = async (path: string, skip: string[] = []) => {
          const hit = sizeCache.get(path);
          if (hit && Date.now() - hit.at < 5 * 60_000) return hit.v;
          const v = await folderSize(path, { skip, deadlineMs: 3000 });
          sizeCache.set(path, { at: Date.now(), v });
          return v;
        };
        const main = await size(p.path, wts);
        const each: Record<string, { bytes: number; complete: boolean }> = {};
        for (const w of wts) each[w] = await size(w);
        sendJson(res, 200, { main, worktrees: each });
      },
    },
    {
      // «Automáticas»: delete in bulk (spec 6), to Battuta's trash for 7 days. Only what does not
      // run: the outside ones with the rules of «Borrar…», one pair of readings for
      // all. `skipped` counts what was left, by why, for the page to say.
      method: 'POST', path: '/api/projects/:pid/automatic/remove', access: 'session',
      handler: async ({ res, params, body }) => {
        const p = await projects.find(params.pid!);
        if (!p) throw new HttpError(404, 'not-found');
        const { ids } = await body(z.object({ ids: z.array(z.string().regex(/^[A-Za-z0-9-]{1,80}$/)).min(1).max(500) }));
        const trashed: string[] = [];
        const skipped: Partial<Record<SkipReason, number>> = {};
        const skip = (why: SkipReason, n = 1) => { skipped[why] = (skipped[why] ?? 0) + n; };
        const theirs: ExternalView[] = [];
        // The registry read once only to tell which are automatic and of this project.
        const live = await external.live().catch(() => undefined);
        for (const id of ids) {
          if (sessions.owns(id)) {
            const v = sessions.view(id)!.summary;
            if (v.origin !== 'routine' || v.projectPath !== p.path) continue;
            if (v.state === 'running' || v.state === 'requires_action' || v.state === 'starting' || v.state === 'orphan' || v.alsoOutside) { skip('live'); continue; }
            try {
              if (v.status === 'open') await sessions.close(id);
              await sessions.remove(id);
              const e = trash.list().find((x) => x.sessionId === id);
              if (e) trashed.push(e.id);
            } catch (e) {
              skip(e instanceof SessionError ? (e.code === 'unknown' ? 'unknown' : e.code === 'still-running' ? 'live' : e.code === 'not-found' ? 'gone' : e.code === 'trash-unsaved' ? 'unsaved' : 'failed') : 'failed');
            }
            continue;
          }
          const x = await external.one(id, live).catch(() => null);
          if (x?.automatic && x.projectPath === p.path) theirs.push(x);
        }
        const r = await outside.removeMany(theirs);
        trashed.push(...r.trashed);
        for (const [why, n] of Object.entries(r.skipped)) skip(why as SkipReason, n);
        external.invalidate();
        sendJson(res, 200, { trashed, skipped });
      },
    },
    { method: 'GET', path: '/api/clone/defaults', access: 'session', handler: ({ res }) => sendJson(res, 200, { dir: d.cloneDir() }) },
    { method: 'GET', path: '/api/external-live', access: 'session', handler: async ({ res }) => { await d.pollLive(); sendJson(res, 200, JSON.parse(d.lastShown() || '[]')); } },
  ];
}
