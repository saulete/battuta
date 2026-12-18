import { HttpError, sendJson, type Route } from '../http.ts';
import type { CloudRunPage, CloudRunsSaved } from '../../shared/api.ts';
import { isCloudId } from '../../core/cloud.ts';

export interface CloudRunRouteDeps {
  /** A routine's runs as last read, or null if they never were. Reads Battuta's file only. */
  savedRuns: (id: string) => CloudRunsSaved | null;
  /** One saved run, or why there is none. Reads Battuta's file only. */
  savedRun: (id: string, runId: string) => CloudRunPage | 'not-cached' | 'not-found';
}

/**
 * The screen of a cloud run (spec 6): served only from the runs list_runs gave last time, so
 * opening it (also from a link, spec 4) never starts a service session. Reading them again is
 * `GET /api/cloud-routines/:id/runs`, on the user's click. Rutinas' module gates both (shared/modules.ts).
 */
export function cloudRunRoutes(d: CloudRunRouteDeps): Route[] {
  const ids = (...vs: (string | undefined)[]) => { if (!vs.every(isCloudId)) throw new HttpError(400, 'invalid'); };
  return [
    {
      method: 'GET', path: '/api/cloud-routines/:id/saved-runs', access: 'session',
      handler: ({ res, params }) => {
        ids(params.id);
        const saved = d.savedRuns(params.id!);
        if (!saved) throw new HttpError(404, 'not-cached');
        sendJson(res, 200, saved);
      },
    },
    {
      method: 'GET', path: '/api/cloud-routines/:id/runs/:runId', access: 'session',
      handler: ({ res, params }) => {
        ids(params.id, params.runId);
        const r = d.savedRun(params.id!, params.runId!);
        if (typeof r === 'string') throw new HttpError(404, r);
        sendJson(res, 200, r);
      },
    },
  ];
}
