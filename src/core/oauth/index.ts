/** The OAuth door: everything outside the folder enters through here. */
export { safeOAuthFetch } from './fetch.ts';
export type { OAuthFetch } from './fetch.ts';
export { newState, pkcePair } from './pkce.ts';
export { MICROSOFT_MAIL_SCOPES, microsoft } from './providers.ts';
export type { OAuthProvider } from './providers.ts';
