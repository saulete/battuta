import { MailService, type MailAttachmentIo } from '../core/mail/index.ts';
import { beginMailAttachment, readMailAttachment, removeMailAccount, removeMailAttachment, sweepMailParts } from '../system/attachments.ts';
import { makeT } from '../shared/i18n/t.ts';
import type { ShortQuestions } from '../core/short-question.ts';
import type { Access } from '../core/access.ts';
import type { PermissionRules } from '../core/permissions.ts';
import type { Modules } from '../core/modules.ts';
import type { Principal, Tenancy } from '../core/tenancy.ts';
import type { DataStore } from '../core/data-store.ts';
import type { Secrets } from '../system/secrets.ts';
import type { Paths } from '../system/paths.ts';
import type { EventHub } from '../server/events.ts';
import type { AuthConfig } from '../server/auth.ts';
import type { AppOptions } from '../wiring.ts';
import type { resolveListen } from '../server/listen.ts';
import type { Lang } from '../shared/i18n/t.ts';

export interface MailDeps {
  opts: AppOptions;
  paths: Paths;
  secrets: Secrets;
  principal: Principal;
  dataStore: DataStore | null;
  modules: Modules;
  access: Access;
  rules: PermissionRules;
  tenancy: Tenancy;
  hub: EventHub;
  listen: ReturnType<typeof resolveListen>;
  auth: AuthConfig;
  getShortQuestions: () => ShortQuestions | undefined;
  getQuestions: () => ShortQuestions | undefined;
  getLang: () => Lang;
  /** The system's own notification, as sessions and routines use it. */
  notifyPerson: (title: string, body: string) => void;
  /** Whether the system's notifications are on for the person (Ajustes › Notificaciones). */
  nativeOn: () => boolean;
  /** The routines, made after the mail service: read when a routine sends. */
  routines: () => { view(): { routines: Array<{ id: string; name: string; kind: string; flow?: { name: string; version: string } }> } } | null;
  /** A container or several people: «redes privadas», read at each mail connection. Absent on a person's own computer. */
  privateNetworks?: () => boolean;
}

export async function createMail(d: MailDeps) {
  // The files of a message: the system's folder under this Battuta's home, received in pieces and
  // named by a uuid that only the registry row can explain.
  const files: MailAttachmentIo = {
    begin: (account, maxBytes) => beginMailAttachment(d.paths.battutaHome, account, maxBytes),
    read: (account, id) => readMailAttachment(d.paths.battutaHome, account, id),
    remove: (account, id) => removeMailAttachment(d.paths.battutaHome, account, id),
    removeAccount: (account) => removeMailAccount(d.paths.battutaHome, account),
    sweepParts: (before) => sweepMailParts(d.paths.battutaHome, before),
  };
  // The mail module starts with its accounts: without accounts it opens nothing. A broken or newer
  // mail.json leaves a state for its screen and never keeps Battuta from starting.
  // `onMoveCommitted` of the mail service runs when the undo window of a manual move closes: the
  // service moves a Spam thread to the account's spam folder and the hook also carries the author.
  const mail = new MailService({
    home: d.paths.battutaHome, secrets: d.secrets, principalId: d.principal.id, principalName: d.principal.name, store: d.dataStore,
    attachments: files,
    shortQuestions: () => d.getShortQuestions(), publish: (type, data) => d.hub.publish(type, data), moduleOn: () => d.opts.mailOn ?? d.modules.on('mail'), log: (line) => console.error(line),
    access: d.access, audit: (e) => d.tenancy.audit.record(e),
    // A routine's «puede enviar» is bound to the version of the flow it runs (spec 6).
    routineSteps: (id) => {
      const r = d.routines()?.view().routines.find((x) => x.id === id);
      return r?.kind === 'flow' && r.flow ? `${r.flow.name}@${r.flow.version}` : null;
    },
    questions: () => d.getQuestions(),
    // The notice of new mail: the tabs word and show their own; with none listening, the system's.
    native: (title: string, body: string) => { if (d.nativeOn()) d.notifyPerson(title, body); },
    hasTabs: () => d.hub.subscribers > 0,
    noticeText: (key, vars) => makeT(d.getLang())(key, vars),
    publishDraft: (type, data) => { d.hub.publish(type, data); },
    ...(d.opts.mailResolveMx ? { resolveMx: d.opts.mailResolveMx } : {}),
    ...(d.opts.mailCheckGapMs !== undefined ? { checkGapMs: d.opts.mailCheckGapMs } : {}),
    // The one account callback, as Microsoft must see it: `localhost` on a desktop (Microsoft ignores
    // the port of a localhost callback), the public address on a server.
    redirectUrl: () => `${d.listen.publicOrigin ?? `http://localhost:${d.auth.port}`}/api/connectors/callback`,
    isServer: () => !!d.listen.publicOrigin,
    ...(d.privateNetworks ? { reach: { allowPrivate: d.privateNetworks } } : {}),
    ...(d.opts.mailOAuthAuthority ? { oauthAuthority: d.opts.mailOAuthAuthority } : {}),
    ...(d.opts.mailPresets ? { presets: d.opts.mailPresets } : {}),
  });
  await mail.start().catch((e: unknown) => console.error('mail:', e));
  /** A mailbox's name for Ajustes › Permisos; its id when the mail module is off or the account is gone. */
  const mailboxName = (id: string): string | undefined => {
    try { return mail.accounts.account(id)?.name; } catch { return undefined; }
  };
  /** A routine's name for its row in Ajustes › Permisos. */
  const routineName = (a: { kind: string; id: string }): string | undefined => (a.kind === 'flow' ? d.routines()?.view().routines.find((r) => r.id === a.id)?.name : undefined);
  const allRules = () => [...d.rules.list(), ...d.access.rows((s) => s.kind === 'mailbox' ? mailboxName(s.id) : undefined, routineName)];
  return { mail, mailboxName, allRules };
}
