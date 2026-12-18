import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import type { InactiveArchive } from '../../core/session-archive/index.ts';
import { INACTIVE_DAYS_CHOICES } from '../../shared/session-archive.ts';

/** What the page asks for: the wait, the coordinators whose daughters, or the ids it was shown. */
const QuerySchema = z.object({
  // Only the waits the dialog offers: zero days would turn the rule into «everything».
  days: z.literal(INACTIVE_DAYS_CHOICES),
  parents: z.array(z.string().uuid()).max(1000).optional(),
  ids: z.array(z.string().uuid()).max(10_000).optional(),
  projectPath: z.string().min(1).max(4096).optional(),
});
const UndoSchema = z.object({ ids: z.array(z.string().uuid()).max(10_000) });

/**
 * The batch archive of inactive sessions (issue 282): the plan before confirming, the archive, and
 * Deshacer. They go through the session archive that already exists; only this person's sessions
 * are listed by this core, so one person never archives another's.
 */
export function sessionArchiveRoutes(archive: InactiveArchive): Route[] {
  const failed = (e: unknown): never => {
    console.error('inactive archive:', e);
    throw new HttpError(500, 'archive-failed');
  };
  return [
    {
      method: 'POST', path: '/api/sessions/inactive/plan', access: 'session',
      handler: async (c) => sendJson(c.res, 200, await archive.plan(await c.body(QuerySchema)).catch(failed)),
    },
    {
      method: 'POST', path: '/api/sessions/inactive/archive', access: 'session',
      handler: async (c) => sendJson(c.res, 200, await archive.archive(await c.body(QuerySchema)).catch(failed)),
    },
    {
      method: 'POST', path: '/api/sessions/inactive/undo', access: 'session',
      handler: async (c) => sendJson(c.res, 200, await archive.undo((await c.body(UndoSchema)).ids).catch(failed)),
    },
  ];
}
