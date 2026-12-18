/** Ajustes › Correo: what the screen reads and what it saves. Only whether a secret is saved, never one. */
import type { MailAccountSettings, MailReplySettingsView, MailServerView, MailSettingsView } from '../../../shared/mail.ts';
import { DEFAULT_MAIL_RULES } from '../rules.ts';
import { DEFAULT_MAIL_REPLY, MailSettingsError, type MailReplySettings } from '../settings.ts';
import type { MailIo, MailServiceState, MailSettingsPatch } from './deps.ts';

const serverView = (s: MailServerView): MailServerView => ({ host: s.host, port: s.port, tls: s.tls });
/** The reply settings Ajustes › Correo › Respuestas shows. */
const replyView = (r: MailReplySettings): MailReplySettingsView => ({
  model: r.model, instructions: r.instructions, burstSeconds: r.burstSeconds,
  perSenderPerHour: r.perSenderPerHour, maxTokens: r.maxTokens, auto: r.auto !== false, saveSent: r.saveSent !== false,
});

/** Ajustes › Correo: accounts (with password state), rules, criteria, model and limits. */
export async function mailSettings(io: MailIo, state: MailServiceState): Promise<MailSettingsView> {
  if (state !== 'on') {
    return {
      state, secretsReadOnly: io.d.secrets.kind === 'env', accounts: [], limits: { accounts: 0, folders: 0, perFolder: 0, bodyDays: 0 }, signIn: signInView(io),
      rules: { ...DEFAULT_MAIL_RULES, blockedSenders: [] }, corrections: [], criteria: '',
      classify: { model: null, budget: { maxTokens: 200_000, maxUsd: null }, ask: 'normal', reviewDays: 14 }, classifyError: io.classifyError(),
      reply: replyView(DEFAULT_MAIL_REPLY),
    };
  }
  // The account cards offer the folders the pass reads: the catalogue needs the store open.
  if (io.accounts.accounts().length > 0) await io.ensureStore();
  const accounts: MailAccountSettings[] = await Promise.all(io.accounts.accounts().map(async (a) => {
    const status = io.accountLine(a.id);
    const catalog = io.store?.isOpen() ? await io.store.folders(a.id) : [];
    return {
      id: a.id, name: a.name, address: a.address, user: a.user, provider: a.provider,
      ...(a.imap ? { imap: serverView(a.imap) } : {}),
      ...(a.smtp ? { smtp: serverView(a.smtp) } : {}),
      ...(a.pop ? { pop: serverView(a.pop) } : {}),
      hiddenFolders: [...a.hiddenFolders], keepImported: a.keepImported, aliases: [...a.aliases],
      signatures: { ...a.signatures },
      notices: a.notices,
      ...(catalog.length ? {
        folderCatalog: catalog.map((f) => ({
          account: a.id, name: f.name, display: f.display, role: f.role, parent: f.parent,
          depth: f.depth, selectable: f.selectable, synced: f.synced, unread: f.unseen,
        })),
      } : {}),
      ...(a.spamFolder ? { spamFolder: a.spamFolder } : {}),
      ...(a.authservId ? { authservId: a.authservId } : {}),
      password: await io.accounts.passwordState(a.id),
      ...(status ? { status } : {}),
      // Its application, never a token or the secret: only whether a secret is saved.
      ...(a.oauth ? { oauth: { clientId: a.oauth.clientId, tenant: a.oauth.tenant, hasSecret: await io.oauth.hasClientSecret(a.id), ...(a.oauth.secretExpiresAt ? { secretExpiresAt: a.oauth.secretExpiresAt } : {}) } } : {}),
    };
  }));
  return {
    state, secretsReadOnly: io.d.secrets.kind === 'env', accounts, limits: io.accounts.limits(), rules: io.accounts.rules(),
    corrections: io.accounts.corrections(), criteria: io.accounts.criteria(),
    classify: io.accounts.classify(), classifyError: io.classifyError(),
    signIn: signInView(io),
    reply: replyView(io.accounts.reply()),
  };
}

/** What the guide shows: the callback to register, and whether the application needs a secret here. */
function signInView(io: MailIo): { redirectUrl: string; server: boolean } {
  return { redirectUrl: registeredRedirect(io), server: io.d.isServer?.() === true };
}

/**
 * The address the person registers at Microsoft. On a desktop it has no port: Microsoft ignores the
 * port of a `localhost` callback, so the one Battuta runs on today and tomorrow both match.
 */
function registeredRedirect(io: MailIo): string {
  const url = io.d.redirectUrl?.() ?? 'http://localhost/api/connectors/callback';
  try {
    const u = new URL(url);
    if (u.hostname === 'localhost') { u.port = ''; return u.toString(); }
  } catch { /* as given */ }
  return url;
}

/** Saves what Ajustes › Correo changed, in one order; each piece validates itself before writing. */
export async function saveMailSettings(io: MailIo, patch: MailSettingsPatch): Promise<void> {
  if (!io.started()) throw new MailSettingsError('not-loaded');
  if (patch.rules) await io.accounts.setRules(patch.rules);
  if (patch.corrections) await io.accounts.setCorrections(patch.corrections);
  if (patch.criteria !== undefined) await io.accounts.setCriteria(patch.criteria);
  if (patch.classify) await io.accounts.setClassify(patch.classify);
  if (patch.limits) await io.accounts.setLimits(patch.limits);
  if (patch.reply) await io.accounts.setReply(patch.reply);
}
