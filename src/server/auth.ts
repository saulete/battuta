import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';

export interface AuthConfig {
  /** The master token (spec 4). Only the CLI uses it; it never reaches the page. */
  token: string;
  port: number;
  /** Extra origins (e.g. an authenticated tunnel). Empty by default; see spec 6. */
  allowedOrigins: string[];
  /** The public https address when Battuta is reached from outside (BATTUTA_PUBLIC_URL); also in allowedOrigins. */
  publicOrigin?: string;
  /** Whether `battuta open`'s one-time code still signs anyone in. False when the page only takes passkeys. */
  onePersonSignIn?: boolean;
  /**
   * Page sessions issued before this time (ms) are refused: «Cerrar sesión en todos los
   * dispositivos». Kept beside the token (`system/token.ts`), so it outlives a restart.
   */
  sessionsSince?: number;
  /** The open event streams and terminals, checked again at once when sessions are closed. */
  watch?: SessionWatch;
}

/**
 * What holds a page session open beyond one request (an event stream, a terminal). Each registers
 * a check that ends it if its session no longer holds; closing every session or rotating the token
 * runs them all at once, instead of waiting for each one's next beat.
 */
export class SessionWatch {
  private readonly checks = new Set<() => void>();
  /** Registers a check; the returned function removes it (when the stream or socket closes). */
  add(check: () => void): () => void {
    this.checks.add(check);
    return () => { this.checks.delete(check); };
  }
  recheck(): void {
    for (const check of [...this.checks]) check();
  }
}

/**
 * page: the HTML shell alone. Like public, and it may also be opened by a top-level navigation from
 *   another site (a link in a chat, a QR code read by the camera); see isTopLevelNavigation. Safe only
 *   while the page, on boot, never makes a state-changing request from its address (query or hash)
 *   other than redeeming the one-time code: otherwise such a link is a one-click CSRF (spec 4,
 *   guarded by test/web-boot.test.ts).
 * public: anyone on the allowed Host/Origin (assets, login with a one-time code).
 * master: the CLI, with the master token header.
 * session: the page, with its session header on every request, GET included.
 * session-or-master: either.
 * callback: one fixed GET a browser reaches as a top-level navigation from an account's server (the
 *   OAuth callback). No session: the one-use state in memory says what it is for, and the page reads
 *   nothing of the answer. It never answers another person's state.
 */
export type RouteAccess = 'page' | 'public' | 'master' | 'session' | 'session-or-master' | 'callback';
/** A page request's answer: its sid (and when it was issued) when the session's signature is good, or why it was refused. */
export type AuthResult = { ok: true; sid?: string; issued?: number; via?: 'page' | 'public' | 'master' | 'session' | 'callback' } | { ok: false; status: 401 | 403 | 503; reason: string };

export interface RequestLike {
  method: string;
  headers: Record<string, string | string[] | undefined>;
}

export const TOKEN_HEADER = 'x-battuta-token';
export const SESSION_HEADER = 'x-battuta-session';
export const SESSION_DAYS = 30;
const SESSION_MS = SESSION_DAYS * 24 * 60 * 60 * 1000;

const header = (r: RequestLike, name: string): string | undefined => {
  const v = r.headers[name];
  return Array.isArray(v) ? v[0] : v;
};

export const mac = (token: string, data: string) => createHmac('sha256', token).update(data).digest('base64url');

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/**
 * A page session: `<sid>.<issuedAt>.<HMAC>`, checked without storing anything, so it survives a
 * restart and dies when the token rotates or every session is closed (`sessionsSince`), which keeps
 * the master token and the passkeys. The page keeps it in localStorage, which browsers
 * isolate per port (cookies are not: any server on 127.0.0.1 would receive them).
 */
export function issueSession(token: string, now = Date.now()): { value: string; sid: string } {
  const sid = randomBytes(18).toString('base64url');
  return { sid, value: `${sid}.${now}.${mac(token, `session:${sid}:${now}`)}` };
}

/** A page session's id and when it was issued, if its signature is good and it is still alive. */
export function readSession(cfg: Pick<AuthConfig, 'token' | 'sessionsSince'>, value: string | undefined, now = Date.now()): { sid: string; issued: number } | null {
  if (!value) return null;
  const parts = value.split('.');
  if (parts.length !== 3) return null;
  const [sid, issuedRaw, sig] = parts as [string, string, string];
  const issued = Number(issuedRaw);
  if (!sid || !Number.isFinite(issued) || now - issued > SESSION_MS || issued > now + 60_000) return null;
  if (issued < (cfg.sessionsSince ?? 0)) return null;
  return safeEqual(sig, mac(cfg.token, `session:${sid}:${issued}`)) ? { sid, issued } : null;
}

export function verifySession(token: string, value: string | undefined, now = Date.now()): string | null {
  return readSession({ token }, value, now)?.sid ?? null;
}

/**
 * A page session as the request carries it: its signature first (as on the Mac), and with several
 * people its record too. `ticket-expired` keeps the session: only the ticket has to be renewed.
 */
export type SessionCheck = { ok: true; sid: string; issued: number } | { ok: false; reason: 'no-session' };

export async function checkSession(cfg: Pick<AuthConfig, 'token' | 'sessionsSince'>, value: string | undefined, now = Date.now()): Promise<SessionCheck> {
  const s = readSession(cfg, value, now);
  return s ? { ok: true, ...s } : { ok: false, reason: 'no-session' };
}

/** Proof that a listener really is this Battuta, without revealing the token (CLI checks it first). */
export const whoamiProof = (token: string, nonce: string) => mac(token, `whoami:${nonce}`);
/**
 * The same proof for the page, which never holds the token: keyed by its session's signature,
 * a secret only this Battuta and that page share. The page sends only the session's id and time.
 */
export const pageProof = (sessionSig: string, nonce: string) => mac(sessionSig, `whoami-page:${nonce}`);
export const sessionSig = (token: string, sid: string, issued: string) => mac(token, `session:${sid}:${issued}`);
/** The request carries the master token (the CLI): what only `battuta` in a terminal may do. */
export const carriesMaster = (r: RequestLike, cfg: Pick<AuthConfig, 'token'>): boolean => {
  const m = header(r, TOKEN_HEADER);
  return !!m && safeEqual(m, cfg.token);
};

function allowedHosts(cfg: AuthConfig): Set<string> {
  const hosts = new Set([`127.0.0.1:${cfg.port}`]);
  for (const o of cfg.allowedOrigins) {
    try { hosts.add(new URL(o).host); } catch { /* ignore bad entries */ }
  }
  return hosts;
}

function allowedOriginSet(cfg: AuthConfig): Set<string> {
  return new Set([`http://127.0.0.1:${cfg.port}`, ...cfg.allowedOrigins]);
}

/**
 * Fetch Metadata's resource isolation policy (spec 4): the one cross-site request let in is a
 * plain top-level navigation, the user opening a link. A browser that sends Sec-Fetch-Site sends
 * Mode and Dest too, so a missing one is refused. Frames, subresources, fetches, sockets, HEAD and
 * posted forms stay out, and so does any Origin header (GET navigations do not send one).
 */
function isTopLevelNavigation(r: RequestLike): boolean {
  return r.method === 'GET'
    && header(r, 'sec-fetch-mode') === 'navigate'
    && header(r, 'sec-fetch-dest') === 'document'
    && header(r, 'origin') === undefined;
}

/**
 * Every request passes here (spec 4): Host against DNS rebinding, Origin and fetch metadata
 * against other sites, then the master token or the page session, sent in a header that another
 * site cannot set without a CORS preflight (which Battuta never grants). Only the page shell takes a
 * cross-site navigation; it holds no secret, and everything it then asks for is same-origin.
 */
export async function checkRequest(r: RequestLike, cfg: AuthConfig, access: RouteAccess, now = Date.now()): Promise<AuthResult> {
  const refused = checkBasics(r, cfg, access);
  if (refused) return refused;
  if (access === 'page' || access === 'public' || access === 'callback') return { ok: true, via: access };

  const master = header(r, TOKEN_HEADER);
  const isMaster = !!master && safeEqual(master, cfg.token);
  if (access === 'master') return isMaster ? { ok: true, via: 'master' } : { ok: false, status: 401, reason: 'bad-token' };
  if (access === 'session-or-master' && isMaster) return { ok: true, via: 'master' };
  const s = await checkSession(cfg, header(r, SESSION_HEADER), now);
  return s.ok ? { ok: true, sid: s.sid, issued: s.issued, via: 'session' } : { ok: false, status: 401, reason: s.reason };
}

/**
 * The same checks, up to the session: Host, Origin and fetch metadata. Synchronous, for the
 * WebSocket's upgrade, which is taken before any session is proven (the first message carries it).
 */
export function checkPublicRequest(r: RequestLike, cfg: AuthConfig): AuthResult {
  return checkBasics(r, cfg, 'public') ?? { ok: true };
}

function checkBasics(r: RequestLike, cfg: AuthConfig, access: RouteAccess): { ok: false; status: 401 | 403 | 503; reason: string } | null {
  const host = header(r, 'host') ?? '';
  // The account callback also answers at `localhost:<port>`: Microsoft only lets a desktop register
  // a callback without its port under that name. No outside DNS answers for `localhost`, so this
  // does not open the rebinding the Host check stops; and only the callback, which holds no session.
  const callbackHost = access === 'callback' && !cfg.publicOrigin && host === `localhost:${cfg.port}`;
  if (!allowedHosts(cfg).has(host) && !callbackHost) return { ok: false, status: 403, reason: 'bad-host' };
  const origin = header(r, 'origin');
  if (origin !== undefined && !allowedOriginSet(cfg).has(origin)) return { ok: false, status: 403, reason: 'bad-origin' };
  if (header(r, 'sec-fetch-site') === 'cross-site' && !((access === 'page' || access === 'callback') && isTopLevelNavigation(r))) {
    return { ok: false, status: 403, reason: 'cross-site' };
  }
  return null;
}

/** One-time sign-in codes for `battuta open`: 60 s, single use, so the token never goes in a URL. */
export class OpenCodes {
  private codes = new Map<string, number>();
  issue(now = Date.now()): string {
    for (const [c, exp] of this.codes) if (exp < now) this.codes.delete(c);
    const code = randomBytes(18).toString('base64url');
    this.codes.set(code, now + 60_000);
    return code;
  }
  redeem(code: unknown, now = Date.now()): boolean {
    if (typeof code !== 'string') return false;
    const exp = this.codes.get(code);
    this.codes.delete(code);
    return exp !== undefined && exp >= now;
  }
}

const LOOPBACK = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

/**
 * Whether the browser is on this machine (spec 9, point 7): the socket comes from loopback and
 * the request names Battuta itself, not an allowed tunnel origin. Local-only extras («Abrir» with
 * the system's app) switch off by themselves otherwise. A plain port forward (ssh -L to the same
 * port) cannot be told apart; it only opens a document on this machine's screen.
 */
export function isSameMachine(r: RequestLike & { remoteAddress?: string | undefined }, cfg: AuthConfig): boolean {
  if (!r.remoteAddress || !LOOPBACK.has(r.remoteAddress)) return false;
  if (header(r, 'host') !== `127.0.0.1:${cfg.port}`) return false;
  // A proxy that rewrites Host still says it forwarded the request.
  if (Object.keys(r.headers).some((k) => k === 'forwarded' || k.startsWith('x-forwarded-') || k === 'x-real-ip')) return false;
  const site = header(r, 'sec-fetch-site');
  if (site !== undefined && site !== 'same-origin' && site !== 'none') return false;
  const origin = header(r, 'origin');
  return origin === undefined || origin === `http://127.0.0.1:${cfg.port}`;
}
