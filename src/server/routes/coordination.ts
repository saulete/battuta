import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { CapView } from '../../core/coordinator-cap.ts';

export interface CoordinationRouteDeps {
  /** What the page shows: each coordinator with its messages counted. */
  view: () => Record<string, CapView>;
  /** Whether the session is Battuta's own (404 otherwise). */
  has: (id: string) => boolean;
  /** «Seguir»: its cap starts again and what it held in its queue goes. */
  reset: (id: string) => void;
  releaseHolds: (id: string) => void;
}

/** The coordinator's cap (spec 6): what is counted, and «Seguir». */
export function coordinationRoutes(d: CoordinationRouteDeps): Route[] {
  return [
    { method: 'GET', path: '/api/coordination', access: 'session', handler: ({ res }) => sendJson(res, 200, d.view()) },
    {
      method: 'POST', path: '/api/coordination/:id/continue', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(z.object({}).strict());
        if (!d.has(params.id!)) throw new HttpError(404, 'not-found');
        d.reset(params.id!);
        d.releaseHolds(params.id!);
        sendEmpty(res, 204);
      },
    },
  ];
}
