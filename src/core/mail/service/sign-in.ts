/**
 * Signing an account in with the person's application (Microsoft): the address to open, an
 * administrator's approval, the callback that finishes or refuses it, and «Salir de la cuenta».
 * The tokens stay in `MailOAuth`; here only the account's watch starts again after each step.
 */
import { MailAccountError, oauthAccountOf } from '../accounts.ts';
import { MailOAuthError } from '../oauth.ts';
import { MailSettingsError } from '../settings.ts';
import type { MailIo } from './deps.ts';

/** «Reintentar» of one account (the service's `retryAccount`): its watch starts again with the new token. */
export type MailRetry = (id: string) => Promise<void>;

/**
 * Starts signing an account in with the person's application, for the page session `sid`: the
 * address to open in another tab. The callback finishes it.
 */
export async function signIn(io: MailIo, id: string, sid: string): Promise<{ url: string }> {
  if (!io.started()) throw new MailSettingsError('not-loaded');
  const a = io.accounts.account(id);
  if (!a) throw new MailAccountError('not-found');
  if (!a.oauth) throw new MailAccountError('bad-input', 'no-oauth');
  if (io.d.isServer?.() && !(await io.oauth.hasClientSecret(id))) throw new MailAccountError('bad-input', 'client-secret');
  return io.oauth.signIn(oauthAccountOf(a), sid);
}

/** The address an administrator opens to approve the account's application. */
export function adminConsentUrl(io: MailIo, id: string): string {
  const a = io.started() ? io.accounts.account(id) : null;
  if (!a?.oauth) throw new MailAccountError('not-found');
  return io.oauth.adminConsentUrl(oauthAccountOf(a));
}

/** «Salir de la cuenta»: its tokens go; the account and its application stay. */
export async function signOut(io: MailIo, retry: MailRetry, id: string): Promise<void> {
  if (!io.started()) throw new MailSettingsError('not-loaded');
  if (!io.accounts.account(id)?.oauth) throw new MailAccountError('not-found');
  await io.oauth.signOut(id);
  await retry(id);
}

/** A sign-in this core is waiting for, without consuming it (the callback audits first). */
export function pendingSignIn(io: MailIo, state: string): { account: string; sid: string } | null {
  return io.started() ? io.oauth.pendingSignIn(state) : null;
}

/** The code came back: exchanged, and the account starts again with its token. */
export async function finishSignIn(io: MailIo, retry: MailRetry, code: string, state: string): Promise<{ account: string; sid: string }> {
  if (!io.started()) throw new MailOAuthError('sign-in');
  const r = await io.oauth.finishSignIn(code, state, (id) => {
    const a = io.accounts.account(id);
    return a?.oauth ? oauthAccountOf(a) : null;
  });
  await retry(r.account).catch(() => {});
  return r;
}

/** The provider refused (an administrator's approval missing, an application not ready): said on the account. */
export async function refusedSignIn(io: MailIo, retry: MailRetry, state: string, error: string, description: string): Promise<boolean> {
  if (!io.started()) return false;
  const id = io.oauth.refused(state, error, description);
  if (!id) return false;
  await retry(id).catch(() => {});
  return true;
}
