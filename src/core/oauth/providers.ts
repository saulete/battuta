/**
 * The providers an account can sign in with, Battuta's own definitions (no provider SDK). Each one
 * says where its authorization and token endpoints are and which scopes a use needs; Google, Slack,
 * Asana and Box join as more entries of this table.
 */
export interface OAuthProvider {
  id: 'microsoft';
  /** The authority's origin; a test passes a local one. */
  authority: string;
  authorize(tenant: string): string;
  token(tenant: string): string;
  /** The address an administrator opens to approve the application for the organisation. */
  adminConsent(tenant: string): string;
}

export const MICROSOFT_AUTHORITY = 'https://login.microsoftonline.com';

export function microsoft(authority = MICROSOFT_AUTHORITY): OAuthProvider {
  const base = authority.replace(/\/+$/, '');
  const t = (tenant: string): string => encodeURIComponent(tenant);
  return {
    id: 'microsoft',
    authority: base,
    authorize: (tenant) => `${base}/${t(tenant)}/oauth2/v2.0/authorize`,
    token: (tenant) => `${base}/${t(tenant)}/oauth2/v2.0/token`,
    // `common` cannot give admin consent: a personal account has no organisation.
    adminConsent: (tenant) => `${base}/${t(tenant === 'common' || tenant === 'consumers' ? 'organizations' : tenant)}/v2.0/adminconsent`,
  };
}

/** Microsoft's delegated scopes for mail: reading by IMAP, sending by SMTP, and staying signed in. */
export const MICROSOFT_MAIL_SCOPES = {
  imap: 'https://outlook.office.com/IMAP.AccessAsUser.All',
  smtp: 'https://outlook.office.com/SMTP.Send',
  offline: 'offline_access',
} as const;
