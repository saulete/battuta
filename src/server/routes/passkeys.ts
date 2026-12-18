import { z } from 'zod';
import type { AuthenticationResponseJSON, RegistrationResponseJSON } from '@simplewebauthn/server';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import { issueSession } from '../auth.ts';
import type { Passkeys, PasskeyError } from '../../core/passkeys.ts';
import type { IncomingMessage } from 'node:http';
import type { OpenCommand } from '../../shared/api.ts';

/** The browser's answer, checked in depth by the WebAuthn library; here only its shape and size. */
const Answer = z.object({
  id: z.string().min(1).max(1024),
  rawId: z.string().min(1).max(1024),
  type: z.literal('public-key'),
  response: z.record(z.string(), z.unknown()),
  clientExtensionResults: z.record(z.string(), z.unknown()).default({}),
  authenticatorAttachment: z.string().max(40).optional(),
}).passthrough();
const RegisterSchema = z.object({ response: Answer, name: z.string().trim().min(1).max(100) });
const LoginSchema = z.object({ response: Answer });
const RemoveSchema = z.object({ id: z.string().min(1).max(1024) });

const STATUS: Record<PasskeyError, number> = { 'not-verified': 401, 'unknown-credential': 401, 'too-many': 429, full: 409 };

/** Adding or removing a passkey asks for a page session issued this recently. */
export const RECENT_SIGN_IN_MS = 10 * 60_000;

/**
 * A passkey outlives the page session that added it (and a rotated token), so a session left open
 * on a borrowed or stolen device must not be enough to add one or take the owner's away: only one
 * issued in the last minutes. Not 401, which the page reads as «signed out».
 */
const recentSignIn = (issued: number | undefined): void => {
  if (issued === undefined || Date.now() - issued > RECENT_SIGN_IN_MS) throw new HttpError(403, 'sign-in-again');
};

/**
 * Passkeys (spec 4, server phase): only when Battuta has a public https address. Registering needs
 * a recent page session; signing in is public and gives the same session as the one-time code.
 */
export function passkeyRoutes(d: {
  passkeys: Passkeys | null; token: () => string; userName: string;
  /** Where a sign-in attempt comes from, for its limits. */
  source: (req: IncomingMessage) => string;
  /** Whether this core closes its own page sessions («Cerrar sesión en todos los dispositivos»). */
  signOutAll: boolean;
  /** The sign-in page says «open it from its icon» instead of the terminal command. */
  app?: boolean;
  /** The full `open --print` command for the sign-in page: null unless the request comes from this machine. */
  openCommand?: (req: IncomingMessage) => Promise<OpenCommand | null>;
}): Route[] {
  const pk = () => {
    if (!d.passkeys) throw new HttpError(404, 'not-found');
    return d.passkeys;
  };
  return [
    {
      method: 'GET', path: '/api/passkeys/available', access: 'public',
      handler: async ({ req, res }) => sendJson(res, 200, {
        enabled: !!d.passkeys, registered: d.passkeys ? await d.passkeys.count() : 0, app: !!d.app,
        openCommand: d.openCommand ? await d.openCommand(req) : null, signOutAll: d.signOutAll,
      }),
    },
    { method: 'GET', path: '/api/passkeys', access: 'session', handler: async ({ res }) => sendJson(res, 200, await pk().list()) },
    {
      method: 'POST', path: '/api/passkeys/register/options', access: 'session',
      handler: async ({ res, sessionIssued }) => {
        const passkeys = pk();
        recentSignIn(sessionIssued);
        sendJson(res, 200, await passkeys.registrationOptions(d.userName));
      },
    },
    {
      method: 'POST', path: '/api/passkeys/register/verify', access: 'session',
      handler: async ({ res, body, sessionIssued }) => {
        const passkeys = pk();
        recentSignIn(sessionIssued);
        const { response, name } = await body(RegisterSchema);
        const r = await passkeys.register(response as unknown as RegistrationResponseJSON, name);
        // Not 401: the page reads 401 as «the session is gone» and would sign out.
        if (typeof r === 'string') throw new HttpError(r === 'full' ? 409 : 400, r);
        sendJson(res, 201, r);
      },
    },
    {
      method: 'POST', path: '/api/passkeys/remove', access: 'session',
      handler: async ({ res, body, sessionIssued }) => {
        const passkeys = pk();
        recentSignIn(sessionIssued);
        if (!(await passkeys.remove((await body(RemoveSchema)).id))) throw new HttpError(404, 'not-found');
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/passkeys/login/options', access: 'public',
      handler: async ({ req, res }) => {
        const o = await pk().loginOptions(d.source(req));
        if (o === 'too-many') throw new HttpError(429, 'too-many');
        sendJson(res, 200, o);
      },
    },
    {
      method: 'POST', path: '/api/passkeys/login/verify', access: 'public',
      handler: async ({ req, res, body }) => {
        const r = await pk().login((await body(LoginSchema)).response as unknown as AuthenticationResponseJSON, d.source(req));
        if (r !== true) throw new HttpError(STATUS[r], r);
        sendJson(res, 200, { session: issueSession(d.token()).value });
      },
    },
  ];
}
