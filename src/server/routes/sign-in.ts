import type { IncomingMessage } from 'node:http';
import { isIP } from 'node:net';
import { PasswordLogin } from '../../core/password.ts';
import type { Passkeys } from '../../core/passkeys.ts';
import type { OpenCommand } from '../../shared/api.ts';
import { writeSessionsSince } from '../../system/token.ts';
import type { AuthConfig } from '../auth.ts';
import { sendEmpty, HttpError, type Route } from '../http.ts';
import { passkeyRoutes } from './passkeys.ts';
import { passwordRoutes } from './password.ts';

/** An IPv6 address by its /64: one line or one machine holds a whole /64, not one address of it. */
function prefix64(ip: string): string {
  const [head = '', tail = ''] = ip.toLowerCase().split('::');
  const left = head ? head.split(':') : [];
  const right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`;
}

const normal = (ip: string): string => {
  const bare = ip.trim().replace(/^::ffff:(?=\d+\.)/i, '');
  return isIP(bare) === 6 ? prefix64(bare) : bare;
};

/**
 * Where a sign-in attempt comes from, to limit each source on its own (spec 4). The connection's
 * address; with a public address Battuta sits behind the proxy that serves its https, so the last
 * address of `X-Forwarded-For` (the one that proxy added) names the browser, kept beside the proxy's
 * own so a header sent straight to the port cannot pass for one that came through it. Without a
 * public address no forwarded header is read.
 *
 * This trusts the proxy to append the address it saw or to overwrite the header (docs/guide.md,
 * «HTTPS y el proxy»). A proxy that passes the browser's header through unchanged lets it choose
 * its source: it can spend the owner's attempts or take a new address each time, and only the
 * global cap and passkeys remain.
 */
export function signInSource(req: IncomingMessage, behindProxy: boolean): string {
  const peer = normal(req.socket.remoteAddress ?? '');
  if (!behindProxy) return peer;
  const raw = req.headers['x-forwarded-for'];
  const last = (Array.isArray(raw) ? raw.join(',') : raw ?? '').split(',').map((s) => s.trim()).filter(Boolean).at(-1);
  return last && isIP(last.replace(/^::ffff:(?=\d+\.)/i, '')) ? `${peer}|${normal(last)}` : peer;
}

/**
 * Every way into the page: the one-time code (in `http.ts`), the installation's password when one is
 * set, and passkeys where Battuta has a public https address. The password is off when an extension
 * signs people in; its own module keeps the rules and the hash. So is «Cerrar sesión en todos los
 * dispositivos», which ends this core's page sessions: with an extension the sessions are its own.
 */
export function signInRoutes(d: {
  /** The server's own folder (token, passkeys, password): null when an extension signs people in. */
  passwordHome: string | null;
  passkeys: Passkeys | null;
  /** The live configuration: its token signs the sessions, and closing them all moves `sessionsSince`. */
  auth: AuthConfig;
  userName: string;
  app?: boolean;
  openCommand?: (req: IncomingMessage) => Promise<OpenCommand | null>;
}): Route[] {
  const home = d.passwordHome;
  const password = home ? new PasswordLogin({ home }) : null;
  const token = () => d.auth.token;
  const source = (req: IncomingMessage) => signInSource(req, !!d.auth.publicOrigin);
  return [
    ...passkeyRoutes({ passkeys: d.passkeys, token, userName: d.userName, source, signOutAll: !!home, app: d.app, openCommand: d.openCommand }),
    ...passwordRoutes({ password, token, source }),
    {
      // The file first: if it cannot be written, nothing changed. The master token, the password and
      // the passkeys stay; the sessions of the assistants are not page sessions and go on working.
      method: 'POST', path: '/api/sign-out-everywhere', access: 'session',
      handler: async ({ res }) => {
        if (!home) throw new HttpError(404, 'not-found');
        const now = Date.now();
        await writeSessionsSince(home, now);
        d.auth.sessionsSince = now;
        d.auth.watch?.recheck();
        sendEmpty(res, 204);
      },
    },
  ];
}
