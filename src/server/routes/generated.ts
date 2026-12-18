import { HttpError, sendJson, type Route } from '../http.ts';
import type { SessionSummary } from '../../shared/api.ts';
import type { TimedEvent } from '../../engine/transcript.ts';

export interface GeneratedRouteDeps {
  session: (id: string) => SessionSummary | null;
  /** The tool times from its transcript, for the first read (before Battuta watched it). */
  earlier: (id: string) => Promise<TimedEvent[]>;
  list: (id: string, cwd: string, earlier: () => Promise<TimedEvent[]>) => Promise<unknown>;
}

/** The generated files of a session, from its chat and, the first time, from its transcript. */
export function generatedRoutes(d: GeneratedRouteDeps): Route[] {
  return [{
    method: 'GET', path: '/api/sessions/:id/generated', access: 'session',
    handler: async ({ res, params }) => {
      const s = d.session(params.id!);
      if (!s) throw new HttpError(404, 'not-found');
      sendJson(res, 200, await d.list(s.id, s.cwd, () => d.earlier(s.id)));
    },
  }];
}
