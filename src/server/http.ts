import { createServer, type IncomingMessage, type ServerResponse, type Server } from 'node:http';
import type { ZodType } from 'zod';
import { z } from 'zod';
import { checkRequest, issueSession, whoamiProof, pageProof, sessionSig, readSession, SESSION_HEADER, type AuthConfig, type RouteAccess, type OpenCodes } from './auth.ts';
import { appHtml, cspFor } from './html.ts';
import { webManifest, MANIFEST_PATH, ICONS } from './manifest.ts';
import { appIconPng } from './app-icon.ts';
import { RESET, SseWriter, type EventHub } from './events.ts';
import type { StaticReader } from '../system/static.ts';
import type { Lang } from '../shared/i18n/t.ts';

const LoginSchema = z.object({ code: z.string().min(1).max(200) });

export class HttpError extends Error {
  readonly status: number;
  /** More for the page next to `error` (a folder's settings to trust). */
  readonly extra?: Record<string, unknown>;
  constructor(status: number, message: string, extra?: Record<string, unknown>) {
    super(message);
    this.status = status;
    if (extra) this.extra = extra;
  }
}

/**
 * What acts on the whole server (its settings, programs, restart and updates) is whoever administers
 * it (contract 7); anyone else gets 403 `admin-only` before anything is read or kept.
 */
export async function mustAdminister(administers: () => Promise<boolean>): Promise<void> {
  if (!(await administers())) throw new HttpError(403, 'admin-only');
}

/** At most this many fields, each path at most this long: an invalid body never answers with a
 *  catalogue of what the sender wrote, and a long id from the body cannot grow it without limit. */
const FIELDS_MAX = 50;
const FIELD_PATH_MAX = 200;

/**
 * The fields of an invalid body, as the page reads them: only the schema's path and zod's code,
 * never the value. `unrecognized_keys` is left out because its path is the object and its message
 * carries the keys the sender wrote; the page goes to its general line for it.
 */
export const invalidFields = (issues: readonly { path: readonly PropertyKey[]; code: string }[]): { path: string; code: string }[] => {
  const out: { path: string; code: string }[] = [];
  const seen = new Set<string>();
  for (const issue of issues) {
    if (issue.code === 'unrecognized_keys') continue;
    const path = issue.path.map(String).join('.').slice(0, FIELD_PATH_MAX);
    const key = `${path}\u0000${issue.code}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ path, code: issue.code });
    if (out.length >= FIELDS_MAX) break;
  }
  return out;
};

export interface Ctx {
  req: IncomingMessage;
  res: ServerResponse;
  url: URL;
  /** Values of `:name` segments in the route path. */
  params: Record<string, string>;
  /** The page session's id, when the request carried one: a sign-in is bound to the page that started it. */
  sid?: string;
  /** When that page session was issued (ms): what a «you signed in recently» check reads. */
  sessionIssued?: number;
  /** Reads and validates the JSON body (POST only), up to `limit` bytes (1 MB unless said). */
  body<S>(schema: ZodType<S>, limit?: number): Promise<S>;
  /** A file sent as application/octet-stream, up to `limit` bytes (attachments). */
  raw(limit: number): Promise<Buffer>;
}

type Handler = (ctx: Ctx) => Promise<void> | void;
/** A `:name` segment unless the route says otherwise: no dots, so it is never a file name of its own. */
const PARAM = /^[A-Za-z0-9_-]{1,80}$/;
export interface Route {
  method: 'GET' | 'POST';
  path: string;
  prefix?: boolean;
  access: RouteAccess;
  /** What a `:name` segment may be (the route's own, since some names have dots); PARAM by default. */
  param?: RegExp;
  handler: Handler;
}

/** A request that reached a route, for the audit: what was asked, never its content. */
export interface SeenRequest {
  req: IncomingMessage;
  method: string;
  path: string;
  access: RouteAccess;
  /** The request proved who it was (a page session or the master token); a public route never does. */
  signedIn: boolean;
  /** How it proved it: the page's session or the master token; nothing when it did not. */
  via?: 'page' | 'public' | 'master' | 'session' | 'callback';
}

export interface HttpDeps {
  auth: AuthConfig;
  hub: EventHub;
  assets: StaticReader;
  codes: OpenCodes;
  /** The page's language and theme; the request lets a server follow the browser. */
  i18n: (req?: IncomingMessage) => { lang: Lang; theme: string };
  /** The core's feature routes: behind the one-person door (`owns`). */
  routes: Route[];
  /**
   * The extension's routes, after the core's (a core route always wins). They are told apart by
   * being here, never by a mark on the route: the extension decides who may use them.
   */
  extensionRoutes?: Route[];
  /**
   * The one-person door: whether the request's person is this core's. Asked before any
   * signed-in core route runs (before the module gate and the handler) unless the master token signed
   * it; false is the same 404 as a path with nothing behind it. Absent: one person, always true.
   */
  owns?: (req: IncomingMessage) => Promise<boolean>;
  /**
   * The audit of every request that reached a route, after auth,
   * with the route found. Throwing refuses the request with 503 (a tenancy that must not act
   * without the record); the app's own sink never throws (it is capped and fails open).
   */
  onRequest?: (r: SeenRequest) => void | Promise<void>;
  /** How often the event stream beats (25 s); tests shorten it. */
  beatMs?: number;
}

const MAX_BODY = 1024 * 1024;

const baseHeaders = {
  'x-content-type-options': 'nosniff',
  'referrer-policy': 'no-referrer',
  'cross-origin-opener-policy': 'same-origin',
  'cross-origin-resource-policy': 'same-origin',
};

/** Powerful features the page never uses, off for it and for anything it frames. */
const PERMISSIONS_POLICY = 'camera=(), microphone=(), geolocation=(), payment=(), usb=(), serial=(), hid=(), bluetooth=()';
/** A year; not `includeSubDomains`, since the public name may share its domain with other sites. */
const HSTS = 'max-age=31536000';

export function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { ...baseHeaders, 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(data));
}

export function sendEmpty(res: ServerResponse, status: number): void {
  res.writeHead(status, { ...baseHeaders, 'cache-control': 'no-store' });
  res.end();
}

/**
 * A body sent as application/octet-stream, piece by piece, refused past `limit` bytes (413): for a
 * handler that writes a file to disk without holding it in memory. Refused (415) for any other type.
 */
export function octetStream(req: IncomingMessage, limit: number): AsyncIterable<Buffer> {
  const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (ct !== 'application/octet-stream') throw new HttpError(415, 'octet-stream-only');
  return (async function* () {
    let size = 0;
    for await (const c of req as AsyncIterable<Buffer>) {
      size += c.length;
      if (size > limit) throw new HttpError(413, 'too-large');
      yield c;
    }
  })();
}

async function readBody(req: IncomingMessage, limit = MAX_BODY): Promise<string> {
  const ct = (req.headers['content-type'] ?? '').split(';')[0]!.trim();
  if (ct !== 'application/json') throw new HttpError(415, 'json-only');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const c of req as AsyncIterable<Buffer>) {
    size += c.length;
    if (size > limit) throw new HttpError(413, 'too-large');
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** Built-in routes: the page, assets, sign-in and the event stream. Feature routes come from deps. */
function coreRoutes(deps: HttpDeps): Route[] {
  return [
    {
      // The only route a link from another site may open (spec 4), so it can never be framed:
      // frame-ancestors in the CSP, and X-Frame-Options for browsers that predate it. On boot the
      // page must never act on its address with a state-changing request (one-click CSRF).
      method: 'GET', path: '/', access: 'page',
      handler: async ({ req, res }) => {
        const { lang, theme } = deps.i18n(req);
        const version = deps.assets.version ? await deps.assets.version() : '';
        res.writeHead(200, { ...baseHeaders, 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store', 'content-security-policy': cspFor(deps.auth.port, deps.auth.publicOrigin), 'x-frame-options': 'DENY' });
        res.end(appHtml({ lang, theme, version }));
      },
    },
    {
      method: 'GET', path: '/assets/', prefix: true, access: 'public',
      handler: async ({ res, url }) => {
        let rel: string;
        try { rel = decodeURIComponent(url.pathname.slice('/assets/'.length)); } catch { throw new HttpError(404, 'not-found'); }
        const file = await deps.assets(rel);
        if (!file) throw new HttpError(404, 'not-found');
        res.writeHead(200, { ...baseHeaders, 'content-type': file.type, 'cache-control': 'no-cache' });
        res.end(file.body);
      },
    },
    {
      // What makes Battuta installable as an application (spec 4): public like the assets, behind
      // the same Host, Origin and fetch-metadata checks, and with nothing of anyone in it. Never kept
      // by the browser's cache (no-store): it is fetched again when it is needed.
      method: 'GET', path: MANIFEST_PATH, access: 'public',
      handler: ({ req, res }) => {
        res.writeHead(200, { ...baseHeaders, 'content-type': 'application/manifest+json; charset=utf-8', 'cache-control': 'no-store' });
        res.end(JSON.stringify(webManifest(deps.i18n(req))));
      },
    },
    ...Object.entries(ICONS).map(([path, icon]): Route => ({
      method: 'GET', path, access: 'public',
      handler: ({ res }) => {
        res.writeHead(200, { ...baseHeaders, 'content-type': 'image/png', 'cache-control': 'no-store' });
        res.end(appIconPng(icon.size, icon.shape));
      },
    })),
    {
      // The CLI proves the listener is this Battuta before sending it anything secret.
      method: 'GET', path: '/api/whoami', access: 'public',
      handler: ({ res, url }) => {
        const nonce = url.searchParams.get('nonce') ?? '';
        if (nonce.length < 16 || nonce.length > 128) throw new HttpError(400, 'bad-nonce');
        // A closed page waiting for Battuta to come back asks with its session's id and time.
        const sid = url.searchParams.get('sid') ?? '';
        const issued = url.searchParams.get('issued') ?? '';
        const sig = sid && issued ? sessionSig(deps.auth.token, sid, issued) : '';
        const page = sig && readSession(deps.auth, `${sid}.${issued}.${sig}`) ? pageProof(sig, nonce) : undefined;
        sendJson(res, 200, { app: 'battuta', proof: whoamiProof(deps.auth.token, nonce), ...(page ? { page } : {}) });
      },
    },
    {
      method: 'POST', path: '/api/open-code', access: 'master',
      handler: ({ res }) => sendJson(res, 200, { code: deps.codes.issue() }),
    },
    {
      method: 'POST', path: '/api/login', access: 'public',
      handler: async ({ res, body }) => {
        const { code } = await body(LoginSchema);
        // The one-time code of `battuta open` is off when this server does not offer it (spec 4).
        if (deps.auth.onePersonSignIn === false) throw new HttpError(403, 'people-sign-in');
        if (!deps.codes.redeem(code)) throw new HttpError(401, 'bad-code');
        sendJson(res, 200, { session: issueSession(deps.auth.token).value });
      },
    },
    {
      method: 'GET', path: '/api/events', access: 'session',
      handler: ({ req, res, url }) => {
        res.writeHead(200, { ...baseHeaders, 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        // A slow tab gets 'reset' instead of an unbounded backlog (SseWriter).
        const out = new SseWriter(res);
        const boot = url.searchParams.get('boot');
        const last = url.searchParams.get('last');
        if (last !== null) {
          const missed = boot === deps.hub.bootId ? deps.hub.since(Number(last)) : null;
          // A replay past the writer's limit (4 MB) turns into a reset on purpose: safe, the page
          // reads the whole state again (it does so on every reconnection anyway).
          if (missed === null) out.send(RESET);
          else for (const e of missed) out.event(e);
        }
        out.send(`event: hello\ndata: ${JSON.stringify({ seq: deps.hub.lastSeq, boot: deps.hub.bootId })}\n\n`);
        const off = deps.hub.subscribe((e) => out.event(e));
        // A session that died since (every device signed out, the token rotated) ends its stream: at
        // once through the watch, or at the next beat. The page reconnects, is refused and goes back
        // to signing in.
        const session = req.headers[SESSION_HEADER];
        const alive = (): boolean => {
          if (readSession(deps.auth, Array.isArray(session) ? session[0] : session)) return true;
          res.end();
          return false;
        };
        const unwatch = deps.auth.watch?.add(() => { alive(); });
        const beat = setInterval(() => { if (alive()) out.beat(); }, deps.beatMs ?? 25_000);
        req.on('close', () => { off(); clearInterval(beat); unwatch?.(); });
      },
    },
  ];
}

/** Exact path, prefix, or segments with `:name` placeholders. */
function matchPath(r: Route, pathname: string): Record<string, string> | null {
  if (r.prefix) return pathname.startsWith(r.path) ? {} : null;
  if (!r.path.includes(':')) return pathname === r.path ? {} : null;
  const want = r.path.split('/');
  const got = pathname.split('/');
  if (want.length !== got.length) return null;
  const params: Record<string, string> = {};
  for (let i = 0; i < want.length; i++) {
    const w = want[i]!;
    const g = got[i]!;
    if (w.startsWith(':')) {
      const re = r.param ?? PARAM;
      re.lastIndex = 0;
      if (!re.test(g)) return null;
      params[w.slice(1)] = g;
    } else if (w !== g) return null;
  }
  return params;
}

/** What a route is to whoever lists them (tests): never its handler. */
export interface RouteInfo { method: Route['method']; path: string; prefix: boolean; access: RouteAccess }

/** The core's own routes, built-in and feature ones, without the extension's. */
export function coreRouteList(deps: HttpDeps): RouteInfo[] {
  return [...coreRoutes(deps), ...deps.routes].map((r) => ({ method: r.method, path: r.path, prefix: !!r.prefix, access: r.access }));
}

/** The answer to a path with nothing behind it; another person gets exactly the same. */
const notFound = (res: ServerResponse) => sendJson(res, 404, { error: 'not-found' });

export function createHttpServer(deps: HttpDeps): Server {
  const core = [...coreRoutes(deps), ...deps.routes];
  const ours = new Set<Route>(core);
  const routes = [...core, ...(deps.extensionRoutes ?? [])];
  /** Whether this signed-in request may not reach the core's API: its person is not the core's. */
  const foreign = async (req: IncomingMessage): Promise<boolean> => {
    if (!deps.owns) return false;
    try { return !(await deps.owns(req)); } catch { return true; }
  };
  return createServer(async (req, res) => {
    // On every answer, refusals too. HSTS only with a public https address: a browser ignores it over
    // plain http, and 127.0.0.1 is never served over https.
    res.setHeader('permissions-policy', PERMISSIONS_POLICY);
    if (deps.auth.publicOrigin?.startsWith('https:')) res.setHeader('strict-transport-security', HSTS);
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const pathMatches = routes.map((r) => ({ r, params: matchPath(r, url.pathname) })).filter((m) => m.params !== null);
    const found = pathMatches.find((m) => m.r.method === req.method || (m.r.method === 'GET' && req.method === 'HEAD'));
    const route = found?.r;
    const params = found?.params ?? {};
    const access: RouteAccess = route?.access ?? 'session';
    const auth = await checkRequest({ method: req.method ?? 'GET', headers: req.headers }, deps.auth, access);
    // Every route that matched, signed in or refused, leaves its line; a path with nothing behind it
    // (404, 405) does not. Public and page requests carry no person. The account callback is the
    // exception: it leaves its line inside the handler, with the person the state names and before
    // the exchange; an extension's callback still goes through here.
    if (route && !(access === 'callback' && ours.has(route))) {
      try {
        await deps.onRequest?.({ req, method: req.method ?? 'GET', path: route.path, access, signedIn: auth.ok && access !== 'public' && access !== 'page', ...(auth.ok && auth.via ? { via: auth.via } : {}) });
      } catch {
        return sendJson(res, 503, { error: 'audit' });
      }
    }
    if (!auth.ok) return sendJson(res, auth.status, { error: auth.reason });
    // The one-person door: a core route that asks for a session, signed by a page session,
    // answers only the core's person; to anyone else it is a path with nothing behind it. Only the
    // set of the core's routes decides it, never something on the route. A wrong method on a core
    // path is not a hint either: another person gets the same 404.
    const signedCore = !!route && ours.has(route) && (access === 'session' || access === 'session-or-master') && auth.via !== 'master';
    if ((signedCore || (!route && pathMatches.some((m) => ours.has(m.r)))) && await foreign(req)) return notFound(res);
    if (!route) return pathMatches.length ? sendJson(res, 405, { error: 'method-not-allowed' }) : notFound(res);
    try {
      await route.handler({
        req, res, url, params, ...(auth.sid ? { sid: auth.sid } : {}), ...(auth.issued !== undefined ? { sessionIssued: auth.issued } : {}),
        raw: async (limit) => {
          const chunks: Buffer[] = [];
          for await (const c of octetStream(req, limit)) chunks.push(c);
          return Buffer.concat(chunks);
        },
        body: async (schema, limit) => {
          let raw: unknown;
          try { raw = JSON.parse(await readBody(req, limit)); } catch (e) { if (e instanceof HttpError) throw e; throw new HttpError(400, 'bad-json'); }
          const parsed = schema.safeParse(raw);
          if (!parsed.success) throw new HttpError(400, 'invalid', { fields: invalidFields(parsed.error.issues) });
          return parsed.data;
        },
      });
    } catch (e) {
      if (res.headersSent) { res.end(); return; }
      if (e instanceof HttpError) return sendJson(res, e.status, { ...e.extra, error: e.message });
      console.error(e);
      sendJson(res, 500, { error: 'internal' });
    }
  });
}
