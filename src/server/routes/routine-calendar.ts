import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Ctx, type Route } from '../http.ts';
import { CALENDAR_MAX_RANGE_MS } from '../../core/routine-calendar.ts';
import { routineIcs } from '../../core/routine-ics.ts';
import type { Routine } from '../../core/routines.ts';
import type { CalendarSubscriptionView, CalendarUnit, CalendarView } from '../../shared/api.ts';
import type { CalendarTokenStore } from '../../system/calendar-token.ts';

/** Milliseconds since 1970, as the page sends them: whole and within what a Date holds. */
const Instant = z.coerce.number().int().min(0).max(8.64e15);
const RangeSchema = z.object({ from: Instant, to: Instant, unit: z.enum(['hour', 'day']).default('hour') }).refine((r) => r.to > r.from && r.to - r.from <= CALENDAR_MAX_RANGE_MS, 'bad-range');

/** Where the read-only feed lives: the token is the rest of the path, with an optional `.ics`. */
const ICS_PREFIX = '/api/routines/calendar/ics';

export interface CalendarRouteDeps {
  view: (from: number, to: number, unit: CalendarUnit) => CalendarView;
  /** The read-only link's store. */
  tokens: CalendarTokenStore;
  /** The local routines as they are now, for the feed: only what it may show (name and schedule). */
  routines: () => Pick<Routine, 'id' | 'name' | 'schedule' | 'paused'>[];
  now: () => number;
  /** The public https origin when Battuta is reached from outside; the address to paste is then absolute. */
  publicOrigin?: string;
  /** Whether the request comes from this core's own person: the link (its live token) is theirs alone. */
  owns?: (req: Ctx['req']) => Promise<boolean>;
}

/**
 * The address to paste: `publicOrigin` on a server behind HTTPS, else `http://` and the `Host` the
 * request brought, already checked against the allowed ones.
 */
function subscriptionUrl(d: CalendarRouteDeps, req: Ctx['req'], token: string): string {
  const host = req.headers.host;
  const base = d.publicOrigin ?? `http://${Array.isArray(host) ? host[0] : host}`;
  return `${base}${ICS_PREFIX}/${token}.ics`;
}

/**
 * Rutinas en un calendario (spec 6): read only, a range of at most six weeks, by hour
 * or by day. The subscription: the same calendar as a read-only `.ics` for a calendar
 * app, with a token of its own, never the page's session.
 */
export function calendarRoutes(d: CalendarRouteDeps): Route[] {
  // The subscription is the person's own (its address carries a live token): another person gets a
  // 404, as on every route of Rutinas (defence in depth behind the HTTP door).
  const own = async (req: Ctx['req']) => { if (d.owns && !(await d.owns(req))) throw new HttpError(404, 'not-found'); };
  return [
    {
      method: 'GET', path: '/api/routines/calendar', access: 'session',
      handler: async ({ req, res, url }) => {
        await own(req);
        const q = RangeSchema.safeParse({ from: url.searchParams.get('from') ?? undefined, to: url.searchParams.get('to') ?? undefined, unit: url.searchParams.get('unit') ?? undefined });
        if (!q.success) throw new HttpError(400, 'bad-range');
        sendJson(res, 200, d.view(q.data.from, q.data.to, q.data.unit) satisfies CalendarView);
      },
    },
    {
      // The link's state for the page's dialog: whether there is one, and its address when this run
      // still knows it (only its hash is kept on disk).
      method: 'GET', path: '/api/routines/calendar/subscription', access: 'session',
      handler: async ({ req, res }) => {
        await own(req);
        const v = await d.tokens.view();
        const out: CalendarSubscriptionView = v
          ? { url: v.token === null ? null : subscriptionUrl(d, req, v.token), createdAt: v.createdAt }
          : { url: null, createdAt: null };
        sendJson(res, 200, out satisfies CalendarSubscriptionView);
      },
    },
    {
      // Creates the link, or replaces it: the old address stops working the moment this answers.
      method: 'POST', path: '/api/routines/calendar/subscription', access: 'session',
      handler: async ({ req, res }) => {
        await own(req);
        const { token, createdAt } = await d.tokens.issue(d.now());
        sendJson(res, 200, { url: subscriptionUrl(d, req, token), createdAt });
      },
    },
    {
      method: 'POST', path: '/api/routines/calendar/subscription/revoke', access: 'session',
      handler: async ({ req, res }) => { await own(req); await d.tokens.revoke(); sendEmpty(res, 204); },
    },
    {
      // The feed itself: public because a calendar client sends no session, with its own token in the
      // path. Host, Origin and fetch metadata are still checked (a calendar sends neither of the
      // last two). A bad or missing token is a 404, never a 401: nothing hints whether one exists.
      method: 'GET', path: ICS_PREFIX, prefix: true, access: 'public',
      handler: async ({ res, url }) => {
        let rest: string;
        try { rest = decodeURIComponent(url.pathname.slice(ICS_PREFIX.length)).replace(/^\//, ''); } catch { throw new HttpError(404, 'not-found'); }
        const token = rest.endsWith('.ics') ? rest.slice(0, -4) : rest;
        if (!/^[A-Za-z0-9_-]{1,120}$/.test(token) || !(await d.tokens.verify(token))) throw new HttpError(404, 'not-found');
        const body = routineIcs({ now: d.now(), routines: d.routines() });
        res.writeHead(200, { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
        res.end(body);
      },
    },
  ];
}
