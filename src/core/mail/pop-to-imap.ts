/**
 * «Pasar a IMAP»: an account an earlier version read by POP is not synced any more (Battuta reads
 * mail by IMAP only) until the person passes it to IMAP here, keeping its id, its password, its
 * aliases, its grants and its mail.
 *
 * The mail stays because a message's row id is the account, the folder and its `Message-ID`
 * (store/rows.ts), and POP saved everything in `INBOX`. Before the switch every row is unlinked (UID
 * and epoch 0: POP's order number is not an IMAP UID); the first IMAP window finds the same rows,
 * links them again, UID and epoch together (store/write.ts), and leaves their marks (label, reason,
 * read, moves) as they were. A row it does not find stays unlinked, so no action reaches another
 * message. What that window brings that POP never had is the sync's own first window: treated, no
 * notice, and a Normal one keeps the «before connecting» mark that «Clasificarlos ahora» reads.
 *
 * Only the module's door (service.ts) calls this piece.
 */
import type { MailAccountReason, MailServerView, MailToImapView } from '../../shared/mail.ts';
import { checkedServer, MailAccountError, type MailCredential } from './accounts.ts';
import { checkMailServers, mailReason } from './check.ts';
import { mailProviderOf } from './mx.ts';
import { MailSettingsError, type MailAccountView, type MailServer } from './settings.ts';
import type { MailIo } from './service/deps.ts';
import type { MailWatches } from './service/watches.ts';

/** An account saved by an earlier version that read it by POP. */
const readsByPop = (a: { pop?: MailServer }): boolean => !!a.pop;

/**
 * The IMAP server to propose: the provider's own, then the provider its domain's MX names, then the
 * POP host's sibling (`pop.` becomes `imap.`), then the POP host itself on the IMAP port.
 */
async function proposeImap(io: MailIo, account: MailAccountView): Promise<MailServer> {
  const own = io.accounts.presetImap(account.provider);
  if (own) return own;
  const found = await mailProviderOf(account.address, io.d.resolveMx ? { resolveMx: io.d.resolveMx } : {}).catch(() => null);
  const byMx = found ? io.accounts.presetImap(found.provider) : null;
  if (byMx) return byMx;
  const pop = account.pop!;
  const tls = pop.tls;
  const port = tls === 'implicit' ? 993 : 143;
  const sibling = /^pop3?\./i.test(pop.host) ? pop.host.replace(/^pop3?\./i, 'imap.') : pop.host;
  return { host: sibling, port, tls };
}

/** What the screen shows before asking: the server Battuta proposes. */
export async function imapProposal(io: MailIo, id: string): Promise<MailServerView> {
  if (!io.started()) throw new MailSettingsError('not-loaded');
  const account = io.accounts.account(id);
  if (!account) throw new MailAccountError('not-found');
  if (!readsByPop(account)) throw new MailAccountError('bad-input', 'not-pop');
  const s = await proposeImap(io, account);
  return { host: s.host, port: s.port, tls: s.tls };
}

/** Runs a sign-in attempt one at a time per key, with a short gap, outside the service's queue. */
export type MailSignInGate = <T>(keys: string[], run: () => Promise<T>) => Promise<T>;

/**
 * Signs in to the IMAP server with the account's credential and, only if it gets in, passes the
 * account to IMAP in one write and starts its sync. If it does not get in, nothing changes and the
 * reason comes back. The stored password only goes to the host Battuta proposed or to the POP host
 * it was saved for; another host needs the password typed now, and a Battuta that cannot save
 * passwords refuses a typed one before signing in anywhere. An account that signs in with the
 * account (Microsoft) always uses its provider's server: its token never goes to another.
 *
 * The sign-in goes through `gate`, as checking an account does, never in the service's queue: a slow
 * server does not hold the rest of mail. Only the write goes in the queue.
 */
export async function passToImap(io: MailIo, watches: MailWatches, gate: MailSignInGate, id: string, choice: { imap?: MailServer; password?: string } = {}): Promise<MailToImapView> {
  if (!io.started()) throw new MailSettingsError('not-loaded');
  const account = io.accounts.account(id);
  if (!account) throw new MailAccountError('not-found');
  // Already passed (another tab, a second click): nothing to do.
  if (!readsByPop(account)) return { ok: true, imap: viewOf(account.imap!) };
  if (!account.oauth && choice.password && io.d.secrets.kind === 'env') throw new MailAccountError('secrets', 'read-only');
  const proposed = await proposeImap(io, account);
  const imap = account.oauth || !choice.imap ? checkedServer(proposed) : checkedServer(choice.imap);
  const same = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase();
  const known = same(imap.host, proposed.host) || same(imap.host, account.pop!.host);
  if (!account.oauth && !known && !choice.password) throw new MailAccountError('bad-input', 'password-needed');
  const failed = await gate([`account:${id}`, `server:${imap.host}`], async (): Promise<MailAccountReason | 'other' | null> => {
    let credential: MailCredential | string;
    try {
      credential = account.oauth ? await io.accounts.credential(id)
        : choice.password ? choice.password
        : await io.accounts.password(id);
    } catch (e) {
      return mailReason(e, imap.host, !!account.oauth);
    }
    const check = await checkMailServers({ user: account.user, imap }, credential, { ...(io.d.checkTimeoutMs ? { timeoutMs: io.d.checkTimeoutMs } : {}), ...(io.accounts.reach ? { reach: io.accounts.reach } : {}) });
    if (check.receive.ok) return null;
    const reason = check.receive.reason ?? 'other';
    return account.oauth && reason === 'rejected' ? 'needs-sign-in' : reason;
  });
  if (failed) return { ok: false, reason: failed, imap: viewOf(imap) };
  return io.serial(async () => {
    // While it signed in, another tab may have passed it or removed it.
    const still = io.accounts.account(id);
    if (!still) throw new MailAccountError('not-found');
    if (!readsByPop(still)) return { ok: true, imap: viewOf(still.imap!) };
    // Its rows lose the POP order number first, while the account is still POP and nothing uses it:
    // an IMAP server with epoch 1 never takes one of them for another message. Repeating it is harmless.
    await io.ensureStore();
    if (io.store?.isOpen()) await io.store.unlinkAccount(id);
    await io.accounts.toImap(id, imap, account.oauth ? undefined : choice.password);
    // The UIDLs POP kept; a stop before this leaves them for the next start (`clearPopExcept`).
    if (io.store?.isOpen()) await io.store.clearPop(id).catch(() => 0);
    io.sync()?.forget(id);
    watches.startWatch(id);
    io.d.publish?.('mail', {});
    return { ok: true, imap: viewOf(imap) };
  });
}

const viewOf = (s: MailServer): MailServerView => ({ host: s.host, port: s.port, tls: s.tls });
