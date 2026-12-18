import type { Secrets } from '../../system/secrets.ts';
import { SecretError } from '../../system/secrets.ts';
import { safeOAuthFetch, newState, pkcePair, MICROSOFT_MAIL_SCOPES, microsoft, type OAuthFetch, type OAuthProvider } from '../oauth/index.ts';
import type { MailOAuthSettings } from './settings.ts';

/**
 * Signing a mail account in with the person's own application at Microsoft: OAuth 2.0 with
 * PKCE, Battuta's own code (no SDK). A sign-in's state is used once, lives ten minutes in memory and
 * carries the page session that started it. The refresh token goes to the secret store (in pieces
 * when long), bound to the application it came from; the access token lives in memory only. One
 * refresh at a time per account; a refused refresh means «sign in again», never retried alone.
 *
 * Nothing here writes a token to a file, an argument, a log, an event or an answer.
 */
export type MailOAuthProblem = 'sign-in' | 'admin' | 'app' | 'unreachable';

export class MailOAuthError extends Error {
  readonly problem: MailOAuthProblem;
  /** Microsoft ended the refresh token itself (`invalid_grant`, `interaction_required`): it goes. */
  readonly grantEnded: boolean;
  constructor(problem: MailOAuthProblem, grantEnded = false) {
    super(`oauth: ${problem}`);
    this.name = 'MailOAuthError';
    this.problem = problem;
    this.grantEnded = grantEnded;
  }
}

/** The account as this module needs it: never more. */
export interface MailOAuthAccount { id: string; address: string; oauth: MailOAuthSettings }

export interface MailOAuthDeps {
  secrets: Secrets;
  /** The one callback of this Battuta (`/api/connectors/callback`), as the provider must see it. */
  redirectUrl: () => string;
  /** Tests: a local authority that imitates Microsoft; production uses login.microsoftonline.com. */
  authority?: string;
  fetch?: OAuthFetch;
  now?: () => number;
  /** A local authority is only this machine in tests. */
  allowLocal?: boolean;
}

interface Pending { account: string; sid: string; verifier: string; redirect: string; at: number }
interface Stored { v: 1; refresh: string; clientId: string; tenant: string }

const PENDING_MS = 10 * 60_000;
const EARLY_MS = 60_000;
const SECRET_PREFIX = 'mail.';
/** The scopes every account asks for: reading by IMAP, sending, and staying signed in. */
const MAIL_SCOPES = [MICROSOFT_MAIL_SCOPES.offline, MICROSOFT_MAIL_SCOPES.imap, MICROSOFT_MAIL_SCOPES.smtp].join(' ');

export class MailOAuth {
  private readonly d: MailOAuthDeps;
  private readonly provider: OAuthProvider;
  private readonly fetch: OAuthFetch;
  private readonly pending = new Map<string, Pending>();
  private readonly access = new Map<string, { token: string; expiresAt: number; clientId: string; tenant: string }>();
  private readonly inflight = new Map<string, Promise<string>>();
  /** The last refusal of a sign-in (an administrator's approval missing, a broken application). */
  private readonly problems = new Map<string, MailOAuthProblem>();

  constructor(d: MailOAuthDeps) {
    this.d = d;
    this.provider = microsoft(d.authority);
    this.fetch = safeOAuthFetch(d.fetch ?? ((u, i) => globalThis.fetch(u, i)), { allowLocal: d.allowLocal ?? false });
  }

  static refreshName(id: string): string { return `${SECRET_PREFIX}${id}.oauth`; }
  static secretName(id: string): string { return `${SECRET_PREFIX}${id}.client-secret`; }

  private now(): number { return (this.d.now ?? Date.now)(); }

  /** The address an administrator opens to approve the application for the organisation. */
  adminConsentUrl(a: MailOAuthAccount): string {
    const u = new URL(this.provider.adminConsent(a.oauth.tenant));
    u.searchParams.set('client_id', a.oauth.clientId);
    u.searchParams.set('redirect_uri', this.d.redirectUrl());
    u.searchParams.set('scope', MAIL_SCOPES.split(' ').filter((s) => s !== MICROSOFT_MAIL_SCOPES.offline).join(' '));
    return u.toString();
  }

  /** Starts a sign-in for the page session `sid`: the address to open in another tab. */
  signIn(a: MailOAuthAccount, sid: string): { url: string } {
    this.sweep();
    const { verifier, challenge } = pkcePair();
    const state = newState();
    const redirect = this.d.redirectUrl();
    this.pending.set(state, { account: a.id, sid, verifier, redirect, at: this.now() });
    const u = new URL(this.provider.authorize(a.oauth.tenant));
    u.searchParams.set('client_id', a.oauth.clientId);
    u.searchParams.set('response_type', 'code');
    u.searchParams.set('redirect_uri', redirect);
    u.searchParams.set('response_mode', 'query');
    u.searchParams.set('scope', MAIL_SCOPES);
    u.searchParams.set('state', state);
    u.searchParams.set('code_challenge', challenge);
    u.searchParams.set('code_challenge_method', 'S256');
    u.searchParams.set('login_hint', a.address);
    return { url: u.toString() };
  }

  /** A state this Battuta is waiting for, without consuming it: the callback audits first. */
  pendingSignIn(state: string): { account: string; sid: string } | null {
    this.sweep();
    const p = this.pending.get(state);
    return p ? { account: p.account, sid: p.sid } : null;
  }

  /** The provider refused at the callback: the state is spent and the account keeps why. */
  refused(state: string, error: string, description: string): string | null {
    const p = this.pending.get(state);
    if (!p) return null;
    this.pending.delete(state);
    this.problems.set(p.account, problemOf(error, description));
    return p.account;
  }

  /** The code came back: exchanged once, its state spent before anything else. */
  async finishSignIn(code: string, state: string, account: (id: string) => MailOAuthAccount | null): Promise<{ account: string; sid: string }> {
    this.sweep();
    const p = this.pending.get(state);
    if (p) this.pending.delete(state);
    if (!p) throw new MailOAuthError('sign-in');
    const a = account(p.account);
    if (!a) throw new MailOAuthError('sign-in');
    const body = new URLSearchParams({
      client_id: a.oauth.clientId, grant_type: 'authorization_code', code, redirect_uri: p.redirect,
      code_verifier: p.verifier, scope: MAIL_SCOPES,
    });
    const secret = await this.clientSecret(a.id);
    if (secret) body.set('client_secret', secret);
    const answer = await this.tokenRequest(a, body);
    if (!answer.refresh) {
      // Without offline_access nothing would survive the hour: said as a problem of the application.
      this.problems.set(a.id, 'app');
      throw new MailOAuthError('app');
    }
    await this.store(a, answer.refresh);
    this.access.set(a.id, { token: answer.access, expiresAt: this.now() + answer.expiresIn * 1000, clientId: a.oauth.clientId, tenant: a.oauth.tenant });
    this.problems.delete(a.id);
    return { account: a.id, sid: p.sid };
  }

  /** Whether a refresh token is there for this application, without returning it. */
  async state(a: MailOAuthAccount): Promise<'present' | 'missing' | 'locked'> {
    try { return (await this.read(a)) ? 'present' : 'missing'; }
    catch (e) { return e instanceof SecretError && e.code === 'locked' ? 'locked' : 'missing'; }
  }

  /** Why it is not signed in: the last refusal, or plainly «sign in». */
  problem(id: string): MailOAuthProblem { return this.problems.get(id) ?? 'sign-in'; }

  /**
   * An access token for IMAP or SMTP: from memory while it lasts, or one refresh shared by
   * every caller of the account. `force` drops the one in memory first (a server refused it).
   */
  async accessToken(a: MailOAuthAccount, force = false): Promise<string> {
    const held = this.access.get(a.id);
    if (force) this.access.delete(a.id);
    else if (held && held.clientId === a.oauth.clientId && held.tenant === a.oauth.tenant && held.expiresAt - EARLY_MS > this.now()) return held.token;
    const running = this.inflight.get(a.id);
    if (running) return await running;
    const run = this.refresh(a).finally(() => this.inflight.delete(a.id));
    this.inflight.set(a.id, run);
    return await run;
  }

  private async refresh(a: MailOAuthAccount): Promise<string> {
    let stored: Stored | null;
    try { stored = await this.read(a); }
    catch (e) {
      if (e instanceof SecretError && e.code === 'locked') throw e;
      stored = null;
    }
    if (!stored) throw new MailOAuthError(this.problem(a.id));
    const body = new URLSearchParams({
      client_id: a.oauth.clientId, grant_type: 'refresh_token', refresh_token: stored.refresh, scope: MAIL_SCOPES,
    });
    const secret = await this.clientSecret(a.id);
    if (secret) body.set('client_secret', secret);
    let answer;
    try { answer = await this.tokenRequest(a, body); }
    catch (e) {
      // A refresh token Microsoft ended goes, and the person signs in again; nothing is retried
      // alone. A broken application (a wrong or expired secret) keeps it: a new secret is enough.
      if (e instanceof MailOAuthError && e.grantEnded) await this.dropRefresh(a.id);
      throw e;
    }
    // Microsoft may rotate the refresh token: the old one is discarded.
    if (answer.refresh && answer.refresh !== stored.refresh) await this.store(a, answer.refresh);
    this.problems.delete(a.id);
    this.access.set(a.id, { token: answer.access, expiresAt: this.now() + answer.expiresIn * 1000, clientId: a.oauth.clientId, tenant: a.oauth.tenant });
    return answer.access;
  }

  private async tokenRequest(a: MailOAuthAccount, body: URLSearchParams): Promise<{ access: string; refresh?: string; expiresIn: number }> {
    let res: Response;
    try {
      res = await this.fetch(this.provider.token(a.oauth.tenant), {
        method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' }, body: body.toString(),
      });
    } catch (e) {
      if (e instanceof Error && /unsafe address|redirect/.test(e.message)) throw new MailOAuthError('app');
      throw new MailOAuthError('unreachable');
    }
    let json: Record<string, unknown> = {};
    try { json = await res.json() as Record<string, unknown>; } catch { /* not JSON */ }
    if (!res.ok) {
      const error = String(json.error ?? '');
      // A busy or slow server is waited for, never «sign in again».
      if (res.status >= 500 || res.status === 429 || res.status === 408 || error === 'temporarily_unavailable') throw new MailOAuthError('unreachable');
      const problem = problemOf(error, String(json.error_description ?? ''));
      if (problem !== 'sign-in') this.problems.set(a.id, problem);
      throw new MailOAuthError(problem, error === 'invalid_grant' || error === 'interaction_required');
    }
    const access = typeof json.access_token === 'string' ? json.access_token : '';
    if (!access) throw new MailOAuthError('app');
    const expiresIn = Number(json.expires_in);
    return {
      access,
      ...(typeof json.refresh_token === 'string' && json.refresh_token ? { refresh: json.refresh_token } : {}),
      expiresIn: Number.isFinite(expiresIn) && expiresIn > 0 ? Math.min(expiresIn, 24 * 3600) : 3600,
    };
  }

  private async read(a: MailOAuthAccount): Promise<Stored | null> {
    const name = MailOAuth.refreshName(a.id);
    const text = this.d.secrets.getLong ? await this.d.secrets.getLong(name) : await this.d.secrets.get(name);
    if (!text) return null;
    try {
      const v = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Stored;
      // A token of another application (the person changed the id or the organisation) is not used.
      if (v?.v !== 1 || typeof v.refresh !== 'string' || v.clientId !== a.oauth.clientId || v.tenant !== a.oauth.tenant) return null;
      return v;
    } catch { return null; }
  }

  private async store(a: MailOAuthAccount, refresh: string): Promise<void> {
    const value = Buffer.from(JSON.stringify({ v: 1, refresh, clientId: a.oauth.clientId, tenant: a.oauth.tenant } satisfies Stored), 'utf8').toString('base64url');
    const name = MailOAuth.refreshName(a.id);
    if (this.d.secrets.setLong) await this.d.secrets.setLong(name, value);
    else await this.d.secrets.set(name, value);
  }

  private async dropRefresh(id: string): Promise<void> {
    this.access.delete(id);
    const name = MailOAuth.refreshName(id);
    if (this.d.secrets.deleteLong) await this.d.secrets.deleteLong(name).catch(() => {});
    else await this.d.secrets.delete(name).catch(() => {});
  }

  private async clientSecret(id: string): Promise<string | null> {
    try {
      const v = await this.d.secrets.get(MailOAuth.secretName(id));
      return v ? Buffer.from(v, 'base64url').toString('utf8') : null;
    } catch { return null; }
  }

  /** Saves (or, with null, removes) the application's secret: a server's only, never in mail.json. */
  async setClientSecret(id: string, secret: string | null): Promise<void> {
    const name = MailOAuth.secretName(id);
    if (secret === null) { await this.d.secrets.delete(name).catch(() => {}); return; }
    if (!secret || secret.length > 900 || /[\u0000-\u001f\u007f]/.test(secret)) throw new MailOAuthError('app');
    await this.d.secrets.set(name, Buffer.from(secret, 'utf8').toString('base64url'));
    // A new secret: the refusal of the old one is forgotten, and the stored refresh is tried again.
    this.problems.delete(id);
  }

  async hasClientSecret(id: string): Promise<boolean> { return (await this.clientSecret(id)) !== null; }

  /** «Salir de la cuenta»: the tokens go; the application stays. */
  async signOut(id: string): Promise<void> {
    await this.dropRefresh(id);
    this.problems.delete(id);
    for (const [s, p] of this.pending) if (p.account === id) this.pending.delete(s);
  }

  /** The account is gone: its tokens and its application's secret too. */
  async forget(id: string): Promise<void> {
    await this.signOut(id);
    await this.setClientSecret(id, null);
  }

  private sweep(): void {
    const now = this.now();
    for (const [s, p] of this.pending) if (p.at + PENDING_MS <= now) this.pending.delete(s);
  }
}

/**
 * What a refusal of the provider means for the person. An administrator's approval missing
 * (AADSTS65001, 90094, 90008), an application that is not ready (unknown id, another callback, a
 * secret missing, wrong or expired, a one-organisation application asked as many), or plainly a
 * sign-in to do again.
 */
export function problemOf(error: string, description: string): MailOAuthProblem {
  const text = `${error} ${description}`;
  if (/AADSTS(65001|90094|90008)\b|admin(istrator)? (approval|consent)/i.test(text)) return 'admin';
  if (/invalid_client|unauthorized_client|AADSTS(700016|7000215|7000218|7000222|50011|50194|500113|700025)\b/i.test(text)) return 'app';
  return 'sign-in';
}
