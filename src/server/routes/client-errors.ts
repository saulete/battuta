import { createHash } from 'node:crypto';
import { z } from 'zod';
import { HttpError, sendEmpty, type Route } from '../http.ts';
import { scrubClientReport, CLIENT_ERROR_MESSAGE_MAX, CLIENT_ERROR_STACK_MAX } from '../../shared/client-error.ts';

/** How many reports one signed-in page may send in a window; past it, 429 and nothing is written. */
export const CLIENT_ERRORS_PER_WINDOW = 20;
export const CLIENT_ERRORS_WINDOW_MS = 10 * 60_000;
/** How many pages are remembered for the limit at once (the oldest go first). */
const KEPT = 500;

const Body = z.object({
  // A little room over the caps: the page cuts first, the server cuts again.
  message: z.string().max(CLIENT_ERROR_MESSAGE_MAX * 4),
  stack: z.string().max(CLIENT_ERROR_STACK_MAX * 2).optional(),
  screen: z.string().max(40),
  page: z.string().max(64).nullable().optional(),
  source: z.enum(['boundary', 'error', 'rejection']),
  at: z.number(),
}).strict();

export interface ClientErrorDeps {
  /** Where the line goes (the server's log). */
  log?: (line: string) => void;
  now?: () => number;
}

/**
 * A page error, reported by the page (spec 4): one line in the server's log, scrubbed and cut again
 * here, never kept anywhere else. Limited per signed-in page so a page in a loop cannot fill the log.
 */
export function clientErrorRoutes(d: ClientErrorDeps = {}): Route[] {
  const log = d.log ?? ((line: string) => console.error(line));
  const now = d.now ?? Date.now;
  const seen = new Map<string, number[]>();
  return [{
    method: 'POST', path: '/api/client-errors', access: 'session',
    handler: async ({ req, res, body }) => {
      const b = await body(Body, 16 * 1024);
      // The page's session, only as a key for the limit (its hash: the value itself is never kept).
      const raw = req.headers['x-battuta-session'];
      const key = createHash('sha256').update(typeof raw === 'string' ? raw : 'token').digest('hex').slice(0, 16);
      const t = now();
      const recent = (seen.get(key) ?? []).filter((x) => t - x < CLIENT_ERRORS_WINDOW_MS);
      if (recent.length >= CLIENT_ERRORS_PER_WINDOW) { seen.set(key, recent); throw new HttpError(429, 'too-many'); }
      seen.delete(key);
      seen.set(key, [...recent, t]);
      if (seen.size > KEPT) seen.delete(seen.keys().next().value!);
      const r = scrubClientReport(b);
      // One line: what broke, where, and from which page build; the stack, scrubbed, as one string.
      log(`page error: ${JSON.stringify(r)}`);
      sendEmpty(res, 204);
    },
  }];
}
