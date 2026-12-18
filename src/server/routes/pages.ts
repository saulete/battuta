import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';

/**
 * «Páginas» (spec 6). `/page-frame` is the closed box a page is drawn in: the engine and Battuta's
 * styles, the same for everyone and with nobody's data, so it is public like the page's own assets
 * (behind the same Host, Origin and fetch-metadata checks). Its policy, sent with it, sandboxes it
 * even when it is opened alone, and only Battuta's own page may frame it. A page's data never comes
 * from here: Battuta's page reads the deliverable it already may read and hands it to the box.
 *
 * `page-refresh` brings an opened panel's data up to date, as a new version of its deliverable;
 * `pages/refresh-named`, for the computer's terminal only (`battuta page-refresh <panel>`), a page named
 * by its title, file or id; `pages/source-secret`, a key typed on a web source's card, kept for its
 * origin (or for programs) in the secret store and never said back.
 */

export interface PageRouteDeps {
  /** The box, built from the engine's files; null when they are not built (a checkout before `build:web`). */
  frame: () => Promise<{ html: string; csp: string } | null>;
  /** The page's state after reading its sources again, and the sources that could not be read (by id, with why). */
  refresh: (id: string, o: { force?: boolean }) => Promise<{ state: string; problems?: Record<string, { error: string }> } | null>;
  /** This core's person (defence in depth behind the HTTP door), as the other deliverables' routes: another gets 404. */
  owns?: (req: IncomingMessage) => Promise<boolean>;
  /** `battuta page-refresh <panel>` from a terminal: the page named, brought up to date now, and what to print. */
  refreshNamed?: (q: string) => Promise<{ ok: boolean; text: string }>;
  /** A key typed on a web source's card, kept for its origin; `env`: the secret store only reads variables. */
  keepSecret?: (name: string, origin: string, value: string) => Promise<'kept' | 'env'>;
}

const SecretSchema = z.object({
  name: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/),
  // A web origin, or `script`: the keys of the programs the person approves.
  origin: z.string().max(400).refine((o) => { if (o === 'script') return true; try { return new URL(o).origin === o; } catch { return false; } }),
  value: z.string().min(1).max(8000),
});

/** `force`: «Poner al día ahora», every source that calls out asked whatever its age. */
const RefreshSchema = z.object({ id: z.string().min(1).max(80), force: z.boolean().optional() });

export function pageRoutes(d: PageRouteDeps): Route[] {
  return [
    {
      method: 'GET', path: '/page-frame', access: 'public',
      handler: async ({ res }) => {
        const f = await d.frame();
        if (!f) throw new HttpError(503, 'page-engine-missing');
        res.writeHead(200, {
          'content-type': 'text/html; charset=utf-8',
          'content-security-policy': f.csp,
          'x-content-type-options': 'nosniff',
          'referrer-policy': 'no-referrer',
          'cross-origin-resource-policy': 'same-origin',
          'cache-control': 'no-cache',
        });
        res.end(f.html);
      },
    },
    {
      method: 'POST', path: '/api/deliverables/page-refresh', access: 'session',
      handler: async ({ req, res, body }) => {
        if (d.owns && !(await d.owns(req))) throw new HttpError(404, 'not-found');
        const b = await body(RefreshSchema);
        const r = await d.refresh(b.id, { force: b.force === true });
        if (!r) throw new HttpError(404, 'not-found');
        // Only why each source failed: what it answered stays with the session that reads it.
        const problems = r.problems ? Object.fromEntries(Object.entries(r.problems).map(([id, p]) => [id, { error: p.error }])) : undefined;
        sendJson(res, 200, { state: r.state, ...(problems ? { problems } : {}) });
      },
    },
    ...(d.keepSecret ? [{
      method: 'POST' as const, path: '/api/pages/source-secret', access: 'session' as const,
      handler: async ({ req, res, body }: Parameters<Route['handler']>[0]) => {
        if (d.owns && !(await d.owns(req))) throw new HttpError(404, 'not-found');
        const b = await body(SecretSchema);
        // Never said back: kept, or that the store only reads variables.
        if ((await d.keepSecret!(b.name, b.origin, b.value)) === 'env') throw new HttpError(409, 'secrets-env');
        res.writeHead(204).end();
      },
    }] : []),
    ...(d.refreshNamed ? [{
      method: 'POST' as const, path: '/api/pages/refresh-named', access: 'master' as const,
      handler: async ({ res, body }: Parameters<Route['handler']>[0]) => {
        const b = await body(z.object({ q: z.string().max(400) }));
        sendJson(res, 200, await d.refreshNamed!(b.q));
      },
    }] : []),
  ];
}
