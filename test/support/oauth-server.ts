import { createHash, randomBytes } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';

/**
 * A local authority that imitates Microsoft's sign-in for the tests: `/{tenant}/oauth2/v2.0/authorize`
 * answers at once with a code (or with the refusal the test asks for), and `/token` exchanges it with
 * PKCE, refreshes and rotates. The access tokens it gave are what the IMAP and SMTP test servers let in.
 */
export interface OAuthServerOptions {
  clientId: string;
  /** The application's secret the token endpoint requires (a server's «Web» application). */
  clientSecret?: string;
  /** How the authorization answers: a code, or the refusal of an organisation that needs its admin. */
  consent?: 'auto' | 'admin';
  /** Seconds an access token lasts. */
  expiresIn?: number;
  /** A new refresh token on each refresh, as Microsoft may do. */
  rotate?: boolean;
  /** How the next refreshes fail: a busy server (429), or the application refused (`invalid_client`). */
  failRefresh?: 'busy' | 'client';
}

export interface OAuthServer {
  origin: string;
  /** Whether this access token was given and is still good. */
  valid(token: string): boolean;
  /** Every token request, without its secrets: the grant and the scope. */
  requests: { grant: string; scope: string; tenant: string; secret: boolean }[];
  /** Ends every refresh token (as when the person revokes the application). */
  revoke(): void;
  /** Ends every access token now (they expired at the server). */
  expireAccess(): void;
  close(): Promise<void>;
}

export async function startOAuthServer(o: OAuthServerOptions): Promise<OAuthServer> {
  const codes = new Map<string, { challenge: string; redirect: string; scope: string }>();
  const refreshes = new Set<string>();
  const access = new Set<string>();
  const requests: OAuthServer['requests'] = [];
  const server: Server = createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://127.0.0.1');
    const m = /^\/([^/]+)\/oauth2\/v2\.0\/(authorize|token)$/.exec(url.pathname);
    if (!m) { res.writeHead(404).end(); return; }
    const tenant = decodeURIComponent(m[1]!);
    if (m[2] === 'authorize' && req.method === 'GET') {
      const q = url.searchParams;
      const redirect = q.get('redirect_uri') ?? '';
      const back = new URL(redirect);
      back.searchParams.set('state', q.get('state') ?? '');
      if (q.get('client_id') !== o.clientId) {
        back.searchParams.set('error', 'unauthorized_client');
        back.searchParams.set('error_description', 'AADSTS700016: Application not found in the directory.');
      } else if (o.consent === 'admin') {
        back.searchParams.set('error', 'access_denied');
        back.searchParams.set('error_description', 'AADSTS90094: The grant requires admin permission.');
      } else if (q.get('code_challenge_method') !== 'S256' || !q.get('code_challenge')) {
        back.searchParams.set('error', 'invalid_request');
      } else {
        const code = randomBytes(16).toString('hex');
        codes.set(code, { challenge: q.get('code_challenge')!, redirect, scope: q.get('scope') ?? '' });
        back.searchParams.set('code', code);
      }
      res.writeHead(302, { location: back.toString() }).end();
      return;
    }
    if (m[2] === 'token' && req.method === 'POST') {
      let body = '';
      req.on('data', (c: Buffer) => { body += c.toString('utf8'); });
      req.on('end', () => {
        const p = new URLSearchParams(body);
        const grant = p.get('grant_type') ?? '';
        requests.push({ grant, scope: p.get('scope') ?? '', tenant, secret: p.has('client_secret') });
        const fail = (status: number, error: string, description = '') => {
          res.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify({ error, error_description: description }));
        };
        if (p.get('client_id') !== o.clientId) return fail(400, 'invalid_client', 'AADSTS700016: Application not found.');
        if (o.clientSecret !== undefined && p.get('client_secret') !== o.clientSecret) return fail(401, 'invalid_client', 'AADSTS7000215: Invalid client secret provided.');
        const give = (refresh: string) => {
          const token = randomBytes(24).toString('base64url');
          access.add(token);
          res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({
            token_type: 'Bearer', access_token: token, refresh_token: refresh, expires_in: o.expiresIn ?? 3600, scope: p.get('scope') ?? '',
          }));
        };
        if (grant === 'authorization_code') {
          const code = codes.get(p.get('code') ?? '');
          codes.delete(p.get('code') ?? '');
          if (!code) return fail(400, 'invalid_grant', 'AADSTS70008: The code has expired.');
          const verifier = p.get('code_verifier') ?? '';
          if (createHash('sha256').update(verifier).digest('base64url') !== code.challenge) return fail(400, 'invalid_grant', 'AADSTS501481: The code verifier does not match.');
          if (p.get('redirect_uri') !== code.redirect) return fail(400, 'invalid_grant', 'AADSTS50011: The redirect URI does not match.');
          const refresh = randomBytes(32).toString('base64url');
          refreshes.add(refresh);
          return give(refresh);
        }
        if (grant === 'refresh_token') {
          if (o.failRefresh === 'busy') return fail(429, 'temporarily_unavailable', 'AADSTS50196: too many requests.');
          if (o.failRefresh === 'client') return fail(401, 'invalid_client', 'AADSTS7000222: The provided client secret keys are expired.');
          const old = p.get('refresh_token') ?? '';
          if (!refreshes.has(old)) return fail(400, 'invalid_grant', 'AADSTS700082: The refresh token has expired.');
          let next = old;
          if (o.rotate) { refreshes.delete(old); next = randomBytes(32).toString('base64url'); refreshes.add(next); }
          return give(next);
        }
        return fail(400, 'unsupported_grant_type');
      });
      return;
    }
    res.writeHead(405).end();
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = (server.address() as AddressInfo).port;
  return {
    origin: `http://127.0.0.1:${port}`,
    valid: (token) => access.has(token),
    requests,
    revoke: () => refreshes.clear(),
    expireAccess: () => access.clear(),
    close: () => new Promise<void>((resolve) => { server.closeAllConnections(); server.close(() => resolve()); }),
  };
}
