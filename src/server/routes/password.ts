import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import { issueSession } from '../auth.ts';
import type { PasswordLogin } from '../../core/password.ts';

const LoginSchema = z.object({ password: z.string().min(1).max(1024) }).strict();

/**
 * The installation's password (spec 4, server phase): one secret, no user name. The lock screen
 * asks whether one is set and, if it is, offers the form; signing in gives the same page session as
 * the one-time code and a passkey. Five wrong attempts in ten minutes from one address, or thirty
 * from all of them together, answer 429 (`core/sign-in-limit.ts`); a wrong password
 * is 401, never a word about which part was wrong. Neither the password nor its hash is logged.
 */
export function passwordRoutes(d: { password: PasswordLogin | null; token: () => string; source: (req: IncomingMessage) => string }): Route[] {
  return [
    {
      method: 'GET', path: '/api/password/available', access: 'public',
      handler: async ({ res }) => sendJson(res, 200, { configured: d.password ? await d.password.configured() : false }),
    },
    {
      method: 'POST', path: '/api/login/password', access: 'public',
      handler: async ({ req, res, body }) => {
        if (!d.password) throw new HttpError(404, 'not-configured');
        const { password } = await body(LoginSchema);
        const answer = await d.password.check(password, d.source(req));
        if (answer === 'not-configured') throw new HttpError(404, 'not-configured');
        if (answer === 'too-many') throw new HttpError(429, 'too-many');
        if (answer === 'wrong') throw new HttpError(401, 'wrong-password');
        sendJson(res, 200, { session: issueSession(d.token()).value });
      },
    },
  ];
}
