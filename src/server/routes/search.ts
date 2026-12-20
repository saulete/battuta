import { z } from 'zod';
import { HttpError, sendJson, sendEmpty, type Route } from '../http.ts';
import type { UsageRange, TokenPoint, UsageFilter } from '../../shared/usage.ts';
import type { DocHit, DocsStatusView, SearchResponse } from '../../shared/api.ts';

export interface SearchRouteDeps {
  /** `indexing`: the index has not ended a whole pass yet, so the oldest may be missing. */
  search: (q: string, limit: number) => Promise<SearchResponse>;
  /** Files and branches of a known project whose name contains `q` (⌘K). */
  find: (projectId: string, q: string) => Promise<{ files: string[]; branches: string[] } | null>;
  usage: (range: UsageRange, filter: UsageFilter) => Promise<unknown>;
  /** One session's last turns, with their four counts, for the columns. */
  sessionUsage: (sessionId: string, limit: number) => Promise<{ turns: TokenPoint[] }>;
  remote: (sessionId: string, on: boolean) => Promise<string | null>;
  context: (sessionId: string) => Promise<{ used: number; max: number; percent: number } | null>;
  cloud: {
    view: () => unknown;
    /** `auto`: the page's own, which waits after a failure (core/cloud.ts). */
    refresh: (o?: { auto?: boolean }) => Promise<void>;
    run: (id: string) => Promise<void>;
    setEnabled: (id: string, enabled: boolean) => Promise<void>;
    runs: (id: string) => Promise<unknown>;
  };
  /** Documental: the documents with every word, and Estado's line. */
  documents?: { search: (q: string, limit: number) => Promise<DocHit[]>; status: () => DocsStatusView };
}

const Q = z.string().max(500);
/** At most 500 characters; under two letters answers nothing, as the conversations' search. */
const DocQuery = z.object({ q: z.string().max(500), limit: z.coerce.number().int().min(1).max(200).catch(50) });

function documentRoutes(d: NonNullable<SearchRouteDeps['documents']>): Route[] {
  return [
    {
      method: 'GET', path: '/api/search/documents', access: 'session',
      handler: async ({ res, url }) => {
        const p = DocQuery.safeParse({ q: url.searchParams.get('q') ?? '', limit: url.searchParams.get('limit') ?? undefined });
        if (!p.success) throw new HttpError(400, 'invalid');
        sendJson(res, 200, p.data.q.trim().length < 2 ? [] : await d.search(p.data.q, p.data.limit));
      },
    },
    { method: 'GET', path: '/api/search/documents/status', access: 'session', handler: ({ res }) => sendJson(res, 200, d.status()) },
  ];
}

/** Buscar, ⌘K, Uso, Remote Control and the cloud routines. */
export function searchRoutes(d: SearchRouteDeps): Route[] {
  /** Runs a cloud action; a failure answers 502 with its reason (the page shows it). */
  const cloud = async (res: Parameters<typeof sendJson>[0], fn: () => Promise<void>, ok: () => void) => {
    try { await fn(); } catch (e) {
      if (e instanceof Error && e.message === 'not-found') throw new HttpError(404, 'not-found');
      // Claude Code turned off: nothing asked of claude.ai, said as such.
      if (e instanceof Error && e.message === 'assistant-unavailable') throw new HttpError(409, 'assistant-unavailable');
      // The page's own refresh after a failure waits: nothing asked, and nothing to show.
      if (e instanceof Error && e.message === 'backoff') throw new HttpError(429, 'backoff');
      sendJson(res, 502, { error: 'cloud-failed', detail: e instanceof Error ? e.message : String(e) });
      return;
    }
    ok();
  };
  return [
    // Documental: inside the projects' documents. Its module gates both (shared/modules.ts).
    ...(d.documents ? documentRoutes(d.documents) : []),
    {
      method: 'GET', path: '/api/search', access: 'session',
      handler: async ({ res, url }) => {
        const q = Q.parse(url.searchParams.get('q') ?? '');
        const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 50));
        sendJson(res, 200, q.trim().length < 2 ? { hits: [], indexing: false } satisfies SearchResponse : await d.search(q, limit));
      },
    },
    {
      method: 'GET', path: '/api/projects/:pid/find', access: 'session',
      handler: async ({ res, params, url }) => {
        const r = await d.find(params.pid!, Q.parse(url.searchParams.get('q') ?? ''));
        if (!r) throw new HttpError(404, 'not-found');
        sendJson(res, 200, r);
      },
    },
    {
      method: 'GET', path: '/api/usage', access: 'session',
      handler: async ({ res, url }) => {
        const opt = (name: string, max: number) => z.string().min(1).max(max).optional().catch(undefined).parse(url.searchParams.get(name) ?? undefined);
        sendJson(res, 200, await d.usage(
          z.enum(['today', 'week', 'month']).catch('today').parse(url.searchParams.get('range')),
          // One project's turns (its folder, as the page knows it), one assistant's, one provider's.
          { project: opt('project', 4096), assistant: opt('assistant', 40), provider: opt('provider', 100) },
        ));
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/remote', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(z.object({ on: z.boolean() }));
        sendJson(res, 200, { url: await d.remote(params.id!, b.on) });
      },
    },
    { method: 'GET', path: '/api/sessions/:id/context', access: 'session-or-master', handler: async ({ res, params }) => sendJson(res, 200, { context: await d.context(params.id!) }) },
    {
      method: 'GET', path: '/api/sessions/:id/usage', access: 'session-or-master',
      handler: async ({ res, params, url }) => sendJson(res, 200, await d.sessionUsage(
        params.id!,
        Math.min(60, Math.max(1, Number(url.searchParams.get('limit')) || 30)),
      )),
    },
    { method: 'GET', path: '/api/cloud-routines', access: 'session', handler: ({ res }) => sendJson(res, 200, d.cloud.view()) },
    {
      method: 'POST', path: '/api/cloud-routines/refresh', access: 'session',
      handler: async ({ res, body }) => { const b = await body(z.object({ auto: z.boolean().optional() }).passthrough()); await cloud(res, () => d.cloud.refresh({ auto: b.auto === true }), () => sendJson(res, 200, d.cloud.view())); },
    },
    {
      method: 'POST', path: '/api/cloud-routines/:id/run', access: 'session',
      handler: async ({ res, params, body }) => { await body(z.object({}).passthrough()); await cloud(res, () => d.cloud.run(params.id!), () => sendEmpty(res, 204)); },
    },
    {
      method: 'GET', path: '/api/cloud-routines/:id/runs', access: 'session',
      handler: async ({ res, params }) => { let runs: unknown = []; await cloud(res, async () => { runs = await d.cloud.runs(params.id!); }, () => sendJson(res, 200, runs)); },
    },
    {
      method: 'POST', path: '/api/cloud-routines/:id/enabled', access: 'session',
      handler: async ({ res, params, body }) => { const b = await body(z.object({ enabled: z.boolean() })); await cloud(res, () => d.cloud.setEnabled(params.id!, b.enabled), () => sendEmpty(res, 204)); },
    },
  ];
}
