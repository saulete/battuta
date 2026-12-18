import type { MailHostProvider } from '../../../src/shared/mail.ts';

/** The providers Ajustes › Correo offers, the names an MX points at, and their application passwords. */
export const PROVIDERS: { id: string; label: string }[] = [
  { id: 'microsoft365', label: 'Microsoft 365' },
  { id: 'outlook', label: 'Outlook.com' },
  { id: 'gmail', label: 'Gmail' },
  { id: 'yahoo', label: 'Yahoo' },
  { id: 'icloud', label: 'iCloud' },
  { id: 'fastmail', label: 'Fastmail' },
  { id: 'gmx', label: 'GMX' },
  { id: 'zoho', label: 'Zoho' },
  { id: 'zoho-eu', label: 'Zoho (UE)' },
];
/** The names of the providers an MX can point at; the Zoho region without a preset is said in words. */
export const MX_LABEL: Record<Exclude<MailHostProvider, 'zoho-other'>, string> = {
  microsoft365: 'Microsoft 365', outlook: 'Outlook.com', gmail: 'Gmail', zoho: 'Zoho', 'zoho-eu': 'Zoho (UE)',
  fastmail: 'Fastmail', icloud: 'iCloud', yahoo: 'Yahoo', gmx: 'GMX',
};
/** The provider of the list an MX matches, when the list has it. */
export const presetOf = (p: MailHostProvider): string | null => (PROVIDERS.some((x) => x.id === p) ? p : null);
/** The providers that only let in with the account (the person's application), never a password. */
export const WITH_ACCOUNT = new Set(['microsoft365', 'outlook']);
export const withAccount = (provider: string): boolean => WITH_ACCOUNT.has(provider);
/**
 * The providers that only take an application password (one made for Battuta in the account, not
 * the usual one): where it is made, and whether two-step verification must be on first.
 */
export const APP_PASSWORD: Record<string, { url: string; twoStep: boolean }> = {
  gmail: { url: 'https://myaccount.google.com/apppasswords', twoStep: true },
  icloud: { url: 'https://support.apple.com/102654', twoStep: true },
  yahoo: { url: 'https://help.yahoo.com/kb/SLN15241.html', twoStep: false },
  fastmail: { url: 'https://www.fastmail.help/hc/articles/360058752854', twoStep: false },
};
