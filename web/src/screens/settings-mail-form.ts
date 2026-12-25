import type { MailAccountDraftView, MailAccountSettings, MailCheckView, MailServerView, MailSettingsView } from '../../../src/shared/mail.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { MAIL_REASONS, troubled } from '../mail-reasons.ts';
import { withAccount } from './settings-mail-providers.ts';
import { isAccountOption } from './settings-options.ts';

/**
 * The account form of Ajustes › Correo: its draft, what it still needs, and the shape the API
 * sends. It is its own piece so `SettingsMail.tsx` stays a page of cards.
 */
/** A couple of weeks before the application's secret expires, the account says so. */
export const SECRET_NOTICE_MS = 14 * 24 * 3600_000;

/** What the rules card edits. */
export interface RulesDraft {
  auto: boolean;
  spam: boolean;
  auth: boolean;
  blocked: boolean;
  self: boolean;
  serviceToModel: boolean;
  written: boolean;
  blockedText: string;
  correctionsText: string;
}

/** The numbers of the settings cards that are out of range, each with its message. */
export interface SettingsErrors { tokens?: Key; limits?: Key; perSender?: Key; burst?: Key; replyTokens?: Key }

export interface AccountDraft {
  id: string | null;
  name: string;
  address: string;
  user: string;
  provider: string;
  password: string;
  imapHost: string;
  imapPort: string;
  imapTls: MailServerView['tls'];
  smtpHost: string;
  smtpPort: string;
  smtpTls: MailServerView['tls'];
  authservId: string;
  aliases: string;
  keepImported: string;
  advanced: boolean;
  /** The person chose the provider: the MX suggestion no longer picks it for them. */
  providerTouched: boolean;
  /** Sign in with the account: the application's id, its organisation, and on a server its secret. */
  clientId: string;
  tenant: string;
  clientSecret: string;
  /** `YYYY-MM-DD`, when the secret expires (the person reads it at Microsoft). */
  secretExpires: string;
}

export const asciiDomain = (value: string): string => {
  try { return new URL(`http://${value.trim().replace(/^\.+|\.+$/g, '')}`).hostname; } catch { return ''; }
};
export const lines = (text: string): string[] => [...new Set(text.split(/[\n,]+/).map((x) => x.trim()).filter(Boolean))];
export const number = (text: string, fallback: number): number => {
  const n = Number(text);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : fallback;
};
export const int = (text: string, min: number, max: number): number | null => {
  const n = Number(text);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};
const server = (host: string, port: string, tls: MailServerView['tls'], implicitPort: number, otherPort: number): MailServerView | undefined =>
  host.trim() ? { host: host.trim(), port: number(port, tls === 'implicit' ? implicitPort : otherPort), tls } : undefined;
export const serverLine = (a: MailAccountSettings): string => {
  const pop = a.pop ? `POP ${a.pop.host}` : null;
  const imap = a.imap ? `IMAP ${a.imap.host}` : null;
  return pop ?? imap ?? a.provider;
};
const statusKey = (a: MailAccountSettings): 'settingsMail.passwordPresent' | 'settingsMail.passwordMissing' | 'settingsMail.passwordLocked' =>
  a.password === 'present' ? 'settingsMail.passwordPresent' : a.password === 'locked' ? 'settingsMail.passwordLocked' : 'settingsMail.passwordMissing';
/** The account's chip: the sync's real reason first, then the password, then how it is going. */
export const chipOf = (a: MailAccountSettings): { key: Key; ok: boolean } => {
  const s = a.status;
  if (s?.reason && troubled(s)) return { key: MAIL_REASONS[s.reason].chip, ok: false };
  if (s && troubled(s)) return { key: s.state === 'waiting' ? 'settingsMail.statusWaiting' : 'settingsMail.statusError', ok: false };
  if (a.password !== 'present') return { key: statusKey(a), ok: false };
  if (s?.state === 'idle') return { key: 'settingsMail.statusOk', ok: true };
  if (s?.state === 'syncing') return { key: 'settingsMail.statusSyncing', ok: true };
  return { key: 'settingsMail.passwordPresent', ok: true };
};
export const checkOk = (r: MailCheckView): boolean => r.receive.ok && (!r.send || r.send.ok);

/**
 * What the form still needs before it can be saved, by field and with its label: the name, the
 * address, the user; the password (or, with Microsoft, the application's id, and its secret on a
 * server); and with «Otro», the servers. Empty: ready.
 */
export function missingFields(form: AccountDraft, o: { readOnly: boolean; server: boolean; hasSecret: boolean }): { field: string; label: Key }[] {
  const out: { field: string; label: Key }[] = [];
  const add = (field: string, label: Key): void => { out.push({ field, label }); };
  if (!form.name.trim()) add('name', 'settingsMail.name');
  if (!/^[^\s@]+@[^\s@]+$/.test(form.address.trim())) add('address', 'settingsMail.address');
  if (!form.user.trim()) add('user', 'settingsMail.user');
  if (withAccount(form.provider)) {
    if (!/^[A-Za-z0-9-]{8,100}$/.test(form.clientId.trim())) add('clientId', 'settingsMail.ms.clientId');
    if (o.server && !form.clientSecret && !o.hasSecret) add('clientSecret', 'settingsMail.ms.secret');
    return out;
  }
  if (!form.id && !o.readOnly && !form.password) add('password', 'settingsMail.password');
  const custom = form.provider === 'custom';
  if (custom && !form.imapHost.trim()) add('imapHost', 'settingsMail.imapHost');
  if (custom && !form.smtpHost.trim()) add('smtpHost', 'settingsMail.smtpHost');
  return out;
}

/** Whether an account's form can be saved here: with keys from variables only, just the ones that need no password now. */
export const canEdit = (a: MailAccountSettings, readOnly: boolean): boolean => !readOnly || a.password === 'present' || !!a.oauth;

/**
 * The form the address asks for: «Añadir cuenta» of Correo without accounts, and an account's own option
 * from the search, on the only account there is (with several, the person says which).
 */
export function askedForm(query: URLSearchParams, view: MailSettingsView): AccountDraft | null {
  if (view.state !== 'on') return null;
  const option = isAccountOption(query.get('option'));
  const [only, another] = view.accounts;
  if (option && only) return !another && !only.pop && canEdit(only, view.secretsReadOnly) ? editAccount(only) : null;
  return (option || query.has('add')) && !view.secretsReadOnly ? emptyAccount() : null;
}

/** Whether something was written in the form; opening its fold is not. */
export function touchedForm(form: AccountDraft | null, view: MailSettingsView | null): boolean {
  if (!form || !view) return false;
  const account = view.accounts.find((a) => a.id === form.id);
  const was = account ? editAccount(account) : emptyAccount();
  return (Object.keys(was) as (keyof AccountDraft)[]).some((k) => k !== 'advanced' && k !== 'providerTouched' && k !== 'id' && form[k] !== was[k]);
}

export function emptyAccount(): AccountDraft {
  return {
    id: null, name: '', address: '', user: '', provider: 'gmail', password: '',
    imapHost: '', imapPort: '', imapTls: 'implicit',
    smtpHost: '', smtpPort: '', smtpTls: 'starttls', authservId: '', aliases: '',
    keepImported: '5000', advanced: false, providerTouched: false,
    clientId: '', tenant: '', clientSecret: '', secretExpires: '',
  };
}

export const dayOf = (ms?: number): string => (ms ? new Date(ms).toISOString().slice(0, 10) : '');
export const msOf = (day: string): number | null => {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const ms = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(ms) ? ms : null;
};

export function editAccount(a: MailAccountSettings): AccountDraft {
  const imap = a.imap;
  const smtp = a.smtp;
  return {
    id: a.id, name: a.name, address: a.address, user: a.user, provider: a.provider, password: '',
    imapHost: imap?.host ?? '', imapPort: imap ? String(imap.port) : '', imapTls: imap?.tls ?? 'implicit',
    smtpHost: smtp?.host ?? '', smtpPort: smtp ? String(smtp.port) : '', smtpTls: smtp?.tls ?? 'starttls',
    authservId: a.authservId ?? '', aliases: a.aliases.join(', '),
    keepImported: String(a.keepImported), advanced: a.provider === 'custom' || !!a.authservId,
    providerTouched: true,
    clientId: a.oauth?.clientId ?? '', tenant: a.oauth?.tenant ?? '', clientSecret: '', secretExpires: dayOf(a.oauth?.secretExpiresAt),
  };
}

export function draftOf(form: AccountDraft): MailAccountDraftView {
  const draft: MailAccountDraftView = {
    name: form.name.trim(), address: form.address.trim(), user: form.user.trim(), provider: form.provider,
    keepImported: number(form.keepImported, 5_000),
    aliases: lines(form.aliases),
    authservId: form.authservId.trim(),
  };
  if (withAccount(form.provider)) {
    // With the account the servers are always the provider's: only the application travels.
    draft.oauth = { clientId: form.clientId.trim(), ...(form.tenant.trim() ? { tenant: form.tenant.trim() } : {}), secretExpiresAt: msOf(form.secretExpires) };
    return draft;
  }
  const imap = server(form.imapHost, form.imapPort, form.imapTls, 993, 143);
  if (imap) draft.imap = imap;
  const smtp = server(form.smtpHost, form.smtpPort, form.smtpTls, 465, 587);
  if (smtp) draft.smtp = smtp;
  return draft;
}
