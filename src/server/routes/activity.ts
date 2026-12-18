import { HttpError, sendJson, type Route } from '../http.ts';
import type { ActivityChanges, ActivityView } from '../../shared/activity.ts';

/**
 * The Activity tab: one session and its subagents, read-only. It is a session route like
 * /context: only Battuta's own sessions, with the page's session or the master token. The store does
 * the reading; this route only checks ownership and answers `unchanged` when the revision matches.
 * `?since=<revision>` is how the open tab follows a working session: it answers `unchanged`, only
 * what changed since that revision, or the whole view when the store no longer knows it.
 */
export interface ActivityRouteDeps {
  /** `sessions.owns(id)`, as `/api/sessions/:id/context`. */
  owns: (id: string) => boolean;
  running: (id: string) => boolean;
  view: (id: string, opts: { running: boolean; revision?: string }) => Promise<ActivityView>;
  changes: (id: string, opts: { running: boolean; since: string }) => Promise<ActivityChanges>;
}

export function activityRoutes(d: ActivityRouteDeps): Route[] {
  return [
    {
      method: 'GET', path: '/api/sessions/:id/activity', access: 'session-or-master',
      handler: async ({ res, params, url }) => {
        const id = params.id!;
        if (!d.owns(id)) throw new HttpError(404, 'not-found');
        const since = url.searchParams.get('since');
        if (since !== null) {
          sendJson(res, 200, await d.changes(id, { running: d.running(id), since }));
          return;
        }
        const revision = url.searchParams.get('revision') ?? undefined;
        const model = await d.view(id, { running: d.running(id), ...(revision ? { revision } : {}) });
        if (revision && revision === model.revision) {
          sendJson(res, 200, { unchanged: true, revision: model.revision });
          return;
        }
        sendJson(res, 200, model);
      },
    },
  ];
}
