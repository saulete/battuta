import { safeRemoteAddress } from '../../shared/address.ts';

/** The fetch an account's requests go through: the platform's, or a test's. */
export type OAuthFetch = (url: string | URL, init?: RequestInit) => Promise<Response>;

const REDIRECTS = new Set([301, 302, 303, 307, 308]);

/** A metadata document is small: an answer to a GET larger than this is refused, not read whole. */
const MAX_METADATA = 256 * 1024;

/** The answer to a GET, read up to `MAX_METADATA` bytes; a larger one is a failure of that request. */
async function capped(res: Response): Promise<Response> {
  const said = Number(res.headers.get('content-length') ?? '');
  if (Number.isFinite(said) && said > MAX_METADATA) {
    await res.body?.cancel().catch(() => {});
    throw new Error('connector: an account document is too large');
  }
  if (!res.body || res.status === 204 || res.status === 304) return res;
  const reader = res.body.getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_METADATA) {
      await reader.cancel().catch(() => {});
      throw new Error('connector: an account document is too large');
    }
    parts.push(value);
  }
  return new Response(Buffer.concat(parts), { status: res.status, statusText: res.statusText, headers: res.headers });
}

export interface SafeOAuthFetchOptions {
  allowPrivate?: boolean | (() => boolean);
  allowLocal?: boolean;
  /** The error a network failure becomes (a connector's SDK wants its own class). */
  networkError?: () => Error;
  /** A thrown error that is already a network failure, passed on as it is. */
  isNetworkError?: (e: unknown) => boolean;
}

/**
 * The fetch of an account's OAuth requests, for connectors and for mail. Every address (metadata,
 * authorization server, token and registration endpoints, and each redirect target) passes the same
 * literal check as a connector: https, or http only on this machine, and never a private range unless
 * the person allowed it. A redirect is followed only within the request's origin. The base a
 * connector passes is its checked HTTP (`src/system/safe-net/`), which resolves and checks every
 * address at the socket; this wrapper keeps that door and adds the literal check on each hop.
 */
export function safeOAuthFetch(base: OAuthFetch, o: SafeOAuthFetchOptions = {}): OAuthFetch {
  const allowed = (): boolean => (typeof o.allowPrivate === 'function' ? o.allowPrivate() : o.allowPrivate === true);
  const networkError = o.networkError ?? (() => new Error('oauth: the account server cannot be reached'));
  const check = (url: URL): void => {
    try { safeRemoteAddress(url.toString(), { sensitive: true, allowPrivate: allowed(), ...(o.allowLocal !== undefined ? { allowLocal: o.allowLocal } : {}) }); }
    catch { throw new Error('connector: an account request went to an unsafe address'); }
  };
  return async (url, init) => {
    let current = new URL(String(url));
    check(current);
    const origin = current.origin;
    let request: RequestInit = { ...init, redirect: 'manual' };
    for (let hop = 0; hop <= 5; hop++) {
      let res: Response;
      try { res = await base(current, request); } catch (e) {
        if (o.isNetworkError?.(e)) throw e;
        throw networkError();
      }
      if (!REDIRECTS.has(res.status)) return (request.method ?? 'GET').toUpperCase() === 'GET' ? capped(res) : res;
      const location = res.headers.get('location');
      await res.body?.cancel().catch(() => {});
      if (!location) throw new Error('connector: an account request redirected nowhere');
      let next: URL;
      try { next = new URL(location, current); } catch { throw new Error('connector: an account request redirected to an unsafe address'); }
      if (next.origin !== origin) throw new Error('connector: an account request redirected to another origin');
      check(next);
      // 303 always turns into a GET; 301 and 302 do so for a request with a body, as fetch does.
      if (res.status === 303 || ((res.status === 301 || res.status === 302) && !['GET', 'HEAD'].includes((request.method ?? 'GET').toUpperCase()))) {
        const headers = new Headers(request.headers);
        headers.delete('content-type');
        headers.delete('content-length');
        request = { ...request, method: 'GET', headers };
        delete (request as { body?: unknown }).body;
      }
      current = next;
    }
    throw new Error('connector: too many redirects');
  };
}
