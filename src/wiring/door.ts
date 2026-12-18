import type { IncomingMessage } from 'node:http';
import { EventHub } from '../server/events.ts';
import { resolveListen } from '../server/listen.ts';
import { OpenCodes, SessionWatch, isSameMachine, issueSession, type AuthConfig } from '../server/auth.ts';
import { LocalSignIn, localSignInEnabled } from '../server/local-sign-in.ts';
import { dialogAvailable, dialogTexts, showConfirmDialog } from '../system/confirm-dialog.ts';
import { Passkeys } from '../core/passkeys.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import type { AppOptions } from '../wiring.ts';
import type { Extension } from '../core/extension.ts';
import type { Settings } from '../core/prefs.ts';
import type { OtherInstancesView } from '../shared/api.ts';

export interface DoorDeps {
  opts: AppOptions;
  env: Record<string, string | undefined>;
  container: boolean;
  extension: Extension | null;
  settings: Settings;
  token: string;
  /** Page sessions issued before this time are refused (0: none). */
  sessionsSince: number;
  fakeEngine: boolean;
  getLang: () => Lang;
  serverHome: string;
}

export interface Door {
  hub: EventHub;
  listen: ReturnType<typeof resolveListen>;
  auth: AuthConfig;
  codes: OpenCodes;
  othersSeen: { current: { until: number; view: Promise<OtherInstancesView> } | null };
  canClose: (req: IncomingMessage) => boolean;
  localDialogAvailable: () => boolean;
  localSignIn: LocalSignIn | null;
  passkeys: Passkeys | null;
}

export function createDoor(d: DoorDeps): Door {
  const hub = new EventHub();
  const listen = resolveListen(d.env, d.settings.port);
  const auth: AuthConfig = {
    token: d.token,
    port: d.opts.port ?? listen.port,
    allowedOrigins: listen.publicOrigin ? [...d.settings.allowedOrigins, listen.publicOrigin] : d.settings.allowedOrigins,
    ...(listen.publicOrigin ? { publicOrigin: listen.publicOrigin } : {}),
    // An extension owns the sign-in: `battuta open` only if it says so.
    onePersonSignIn: d.extension?.auth ? d.extension.auth.onePersonSignIn === true : true,
    ...(d.sessionsSince ? { sessionsSince: d.sessionsSince } : {}),
    watch: new SessionWatch(),
  };
  const codes = new OpenCodes();
  /** What Estado said of other Battutas on this computer, kept 30 s. */
  const othersSeen: Door['othersSeen'] = { current: null };
  /**
   * «Cerrar Battuta», one rule for the button and both routes: the browser is on this machine
   * (the check of «Mostrar en el Finder»), and never in a container, with a public address or with an
   * extension. Closed from a phone, nobody would be at the computer to open it again.
   */
  const canClose = (req: IncomingMessage): boolean => !d.container && !listen.publicOrigin && !d.extension && !d.opts.tenancy
    && isSameMachine({ method: req.method ?? 'POST', headers: req.headers, remoteAddress: req.socket.remoteAddress }, auth);
  // «Entrar en este equipo» (spec 4): the system's question, only on a desktop of one person.
  const localDialogAvailable = d.opts.localSignIn ? () => d.opts.localSignIn!.available : () => dialogAvailable({ platform: process.platform, env: d.env });
  const localSignIn = localSignInEnabled({ container: d.container, publicOrigin: listen.publicOrigin, extension: !!d.extension || !!d.opts.tenancy, onePersonSignIn: auth.onePersonSignIn }) && (d.opts.localSignIn || !d.fakeEngine)
    ? new LocalSignIn({
      issue: () => issueSession(auth.token).value,
      dialog: d.opts.localSignIn?.dialog ?? (async (digits, signal) => {
        const texts = dialogTexts(makeT(d.getLang()), digits, process.platform);
        return texts ? showConfirmDialog(texts, { signal, env: d.env }) : 'unavailable';
      }),
    })
    : null;
  // Passkeys only exist when Battuta is reached at a public https address (spec 4, server phase),
  // and an extension with `auth` turns the local ones off: the sign-in is the module's.
  const passkeys = listen.publicOrigin && !d.extension?.auth ? new Passkeys({ home: d.serverHome, publicOrigin: listen.publicOrigin }) : null;
  return { hub, listen, auth, codes, othersSeen, canClose, localDialogAvailable, localSignIn, passkeys };
}
