import type { OpenCommand } from '../../../src/shared/api.ts';
import { OPEN_TO } from '../../../src/shared/open-to.ts';
import { startAuthentication } from '@simplewebauthn/browser';
import { forgetRoutineDraft } from '../routine-draft.ts';
import { forgetAutomateDrafts } from '../automate-kept.ts';
import { SESSION_KEY } from '../boot.ts';
import { battutaClosed } from '../closed-flag.ts';

/** The page session lives in localStorage, which browsers isolate per port (spec 4). */
const KEY = SESSION_KEY;
const read = (): string => { try { return localStorage.getItem(KEY) ?? ''; } catch { return ''; } };
let session = read();

export const hasSession = () => session !== '';
/** The page session, for the terminal's first WebSocket message (never in a URL). */
export const sessionHeader = () => session;
/** A new page session: in memory, and for the next visit when the browser lets it. */
export const keepSession = (value: string): void => { session = value; try { localStorage.setItem(KEY, value); } catch { /* private mode: lasts for this tab */ } };
export function forgetSession(): void {
  session = '';
  try { localStorage.removeItem(KEY); } catch { /* private mode */ }
  // «Nueva rutina»'s draft holds a text and a recipe's values: it goes with the page's session.
  forgetRoutineDraft();
  forgetAutomateDrafts();
}
export class ApiError extends Error {
  readonly status: number;
  /** What the server said, for the few answers that carry more than a reason (a run still going). */
  readonly body: unknown;
  constructor(status: number, message: string, body: unknown = null) {
    super(message);
    this.status = status;
    this.body = body;
  }
}
/** The reason code a failed answer names (`not-found`, `stale`…), or undefined for any other failure. */
export const errorCodeOf = (e: unknown): string | undefined => (e instanceof ApiError ? (e.body as { error?: string } | null)?.error : undefined);
/** Any 401 means the session is gone (expired or token rotated): back to the locked view. */
let onSignedOut: () => void = () => {};
export const setSignedOutHandler = (fn: () => void) => { onSignedOut = fn; };
/** Leaves this page's session on purpose and shows the locked view. */
export function signOut(): void {
  forgetSession();
  onSignedOut();
}
/** The most a browser sends with `keepalive` (all such requests at once; one at a time here). */
const KEEPALIVE_BYTES = 64 * 1024;
/**
 * Battuta was closed: whatever answers on this port now may not be Battuta, so nothing goes
 * out with the session until the page reloads (the closed page looks with whoami, without it).
 */
export async function request(path: string, init: RequestInit = {}): Promise<Response> {
  if (battutaClosed.value) throw new ApiError(0, 'closed', null);
  // A browser refuses a `keepalive` body over 64 KB: a longer one goes without it, and may still
  // arrive (another screen, a page kept in memory) rather than surely not at all.
  const tooBig = init.keepalive === true && typeof init.body === 'string' && new TextEncoder().encode(init.body).length > KEEPALIVE_BYTES;
  const res = await fetch(path, { ...init, ...(tooBig ? { keepalive: false } : {}), headers: { ...(init.headers as Record<string, string>), 'x-battuta-session': session } });
  if (res.status === 401) {
    forgetSession();
    onSignedOut();
  }
  if (!res.ok) {
    // Keep the server's short reason (git's last lines, a clone error) for the page to show.
    const body = await res.json().catch(() => null) as { error?: string; detail?: string } | null;
    throw new ApiError(res.status, body?.detail || body?.error || path, body);
  }
  return res;
}
export async function post<T = void>(path: string, body: unknown = {}, keepalive = false): Promise<T> {
  const res = await request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), keepalive });
  if (res.status === 204) return undefined as T;
  // 202 (accepted, it goes on): some answer with the state as it is now (OpenCode's download, an
  // update), others with nothing; the body is read when there is one.
  if (res.status === 202) { const text = await res.text(); return (text ? JSON.parse(text) : undefined) as T; }
  return await res.json() as T;
}
/** Signs in with the one-time code that `battuta open` puts in the address (#c=…), then removes it. */
export async function signInFromAddress(): Promise<'signed-in' | 'bad-code' | 'no-code'> {
  const m = location.hash.match(/^#c=([A-Za-z0-9_-]+)(?:&to=([^&]+))?$/);
  if (!m || (m[2] !== undefined && !OPEN_TO.test(m[2]))) return 'no-code';
  // `&to=<screen>[/<id>[/<tab>]]` (or a cloud run's screen) lands there after signing in (battuta open --to …).
  history.replaceState(null, '', m[2] ? `${location.pathname}${location.search}#/${m[2]}` : `${location.pathname}${location.search}`);
  return (await redeemCode(m[1]!)) === 'signed-in' ? 'signed-in' : 'bad-code';
}

/**
 * Redeems a one-time code for the page session (`POST /api/login`): from the address, or pasted on
 * the lock screen. The code goes only in the request's body; it is kept nowhere. `people`: this
 * Battuta takes no codes (the people layer signs in its own way); `failed`: no answer.
 */
export async function redeemCode(code: string): Promise<'signed-in' | 'bad-code' | 'people' | 'failed'> {
  const res = await fetch('/api/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) }).catch(() => null);
  if (!res) return 'failed';
  // Only `people-sign-in` says this Battuta takes no codes; another 403 (a proxy's address or origin
  // the server does not know) is a failure, not that.
  if (res.status === 403) return (await res.json().catch(() => null) as { error?: string } | null)?.error === 'people-sign-in' ? 'people' : 'failed';
  if (res.status === 400 || res.status === 401) return 'bad-code';
  if (!res.ok) return 'failed';
  keepSession(((await res.json()) as { session: string }).session);
  return 'signed-in';
}

/** Whether the lock screen offers «Entrar en este equipo» (spec 4): this machine, with a dialog. */
export async function localSignInAvailable(): Promise<boolean> {
  const res = await fetch('/api/local-sign-in').catch(() => null);
  if (!res?.ok) return false;
  return ((await res.json().catch(() => null)) as { available?: unknown } | null)?.available === true;
}

export type LocalSignInError = 'denied' | 'timeout' | 'busy' | 'too-many' | 'unavailable' | 'unknown-user' | 'not-local' | 'failed';
const LOCAL_ERRORS = new Set<string>(['denied', 'timeout', 'busy', 'too-many', 'unavailable', 'unknown-user', 'not-local']);
const localError = async (res: Response | null): Promise<LocalSignInError> => {
  const e = res ? ((await res.json().catch(() => null)) as { error?: string } | null)?.error : undefined;
  return e && LOCAL_ERRORS.has(e) ? e as LocalSignInError : 'failed';
};

/** Asks Battuta to show its question on this machine's screen: the digits it shows, and the request's id. */
export async function startLocalSignIn(): Promise<{ id: string; digits: string } | { error: LocalSignInError }> {
  const res = await fetch('/api/local-sign-in', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' }).catch(() => null);
  if (!res?.ok) return { error: await localError(res) };
  return res.json();
}

/**
 * Waits for the question's answer; the session only with its «Permitir». `signal`: the person pressed
 * «Cancelar»; the request is dropped, which closes the question, and a late answer is not taken.
 */
export async function waitLocalSignIn(id: string, signal: AbortSignal): Promise<'signed-in' | 'cancelled' | LocalSignInError> {
  const cancelled = new Promise<'cancelled'>((done) => signal.addEventListener('abort', () => done('cancelled'), { once: true }));
  const asked = fetch('/api/local-sign-in/wait', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ id }), signal }).catch(() => null);
  const res = await Promise.race([asked, cancelled]);
  if (res === 'cancelled' || signal.aborted) return 'cancelled';
  if (!res?.ok) return localError(res);
  const got = (await res.json().catch(() => null)) as { session?: unknown } | null;
  if (signal.aborted || typeof got?.session !== 'string') return signal.aborted ? 'cancelled' : 'failed';
  keepSession(got.session);
  return 'signed-in';
}

/** Whether this Battuta takes passkeys (only at a public https address) and how many there are. */
/** Also whether this is the packaged app (`app`): its sign-in page says «open it from its icon». */
/** And, only on this machine, the full `open --print` command (spec 4). */
/** And whether this Battuta closes its own page sessions («Cerrar sesión en todos los dispositivos»). */
export async function passkeyAvailable(): Promise<{ enabled: boolean; registered: number; app?: boolean; openCommand?: OpenCommand | null; signOutAll?: boolean }> {
  const res = await fetch('/api/passkeys/available').catch(() => null);
  return res?.ok ? res.json() : { enabled: false, registered: 0 };
}

/** Signs in with a passkey (Touch ID, Face ID…): the same page session as the one-time code. */
export async function signInWithPasskey(): Promise<'signed-in' | 'cancelled' | 'failed' | 'too-many'> {
  const post = (path: string, body: unknown) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const o = await post('/api/passkeys/login/options', {});
  if (o.status === 429) return 'too-many';
  if (!o.ok) return 'failed';
  let response;
  try { response = await startAuthentication({ optionsJSON: await o.json() }); } catch { return 'cancelled'; }
  const v = await post('/api/passkeys/login/verify', { response });
  if (v.status === 429) return 'too-many';
  if (!v.ok) return 'failed';
  keepSession(((await v.json()) as { session: string }).session);
  return 'signed-in';
}
