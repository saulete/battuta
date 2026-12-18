import { randomBytes } from 'node:crypto';
import { auth, discoverOAuthServerInfo, extractWWWAuthenticateParams, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import type { OAuthClientInformationMixed, OAuthClientMetadata, OAuthTokens } from '@modelcontextprotocol/sdk/shared/auth.js';
import type { OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { checkResourceAllowed, resourceUrlFromServerUrl } from '@modelcontextprotocol/sdk/shared/auth-utils.js';
import type { Secrets } from '../system/secrets.ts';
import { isLocalHost, safeRemoteAddress } from '../shared/address.ts';
import { safeOAuthFetch as coreSafeOAuthFetch, type OAuthFetch } from '../core/oauth/index.ts';

/**
 * An account for a remote MCP connector: OAuth 2.1 with PKCE, the SDK's own discovery, dynamic
 * client registration, code exchange and refresh. Battuta keeps the refresh token, the registered
 * client and the issuer in one long secret of the person's store; the access token lives in memory
 * only. The state of a sign-in is one use, ten minutes, in memory, and carries the page session that
 * started it, so a callback that this Battuta did not start is refused.
 *
 * The transport never sees the SDK's `authProvider`: its own 401 handling would start a second
 * refresh. Instead, `fetch` puts the access token on every request and, on a 401, refreshes once
 * behind a per-connector lock and retries. `redirectToAuthorization` means the person must sign in,
 * which is said and fails the call; it never opens a browser from here.
 */

/** A sign-in that needs the person: the server's address to open, or just «needs sign-in». */
export class NeedsSignIn extends Error {
  readonly url?: string;
  constructor(url?: string) {
    super('connector: needs sign-in');
    this.name = 'NeedsSignIn';
    if (url) this.url = url;
  }
}

/** A network failure, not an answer of the authorization server: it does not mean «sign in again». */
export class NetworkFailure extends OAuthError {
  constructor() { super('connector: the account server cannot be reached'); this.name = 'NetworkFailure'; }
}

const PENDING_MS = 10 * 60_000;
/** A token is refreshed a little before it expires, so a call in flight does not 401 first. */
const EARLY_MS = 60_000;

interface StoredTokens {
  refresh_token?: string;
  token_type?: string;
  scope?: string;
  issuer?: string;
  expires_at?: number;
}

interface Stored {
  v: 1;
  redirect: string;
  tokens?: StoredTokens;
  client?: OAuthClientInformationMixed;
  discovery?: OAuthDiscoveryState;
}

interface Pending {
  state: string;
  sid: string;
  verifier: string | null;
  at: number;
}

const encode = (s: Stored): string => Buffer.from(JSON.stringify(s), 'utf8').toString('base64url');
const decode = (text: string | null): Stored | null => {
  if (!text) return null;
  try {
    const v = JSON.parse(Buffer.from(text, 'base64url').toString('utf8')) as Stored;
    return v && v.v === 1 && typeof v.redirect === 'string' ? v : null;
  } catch { return null; }
};

export interface ConnectorAccountOptions {
  connector: string;
  /** The MCP address the tokens are for. */
  serverUrl: string;
  /** The one callback of this Battuta: fixed, and with the port on a desktop. */
  redirectUrl: string;
  secrets: Secrets;
  fetch?: FetchLike;
  now?: () => number;
  /** The person allows a connector on their own network: private ranges are no longer refused. */
  allowPrivateNetworks?: boolean | (() => boolean);
}

/**
 * The fetch of an account's OAuth requests (`src/core/oauth/fetch.ts`, shared with mail), with the
 * SDK's network failure: it does not mean «sign in again».
 */
export function safeOAuthFetch(base: FetchLike, o: { allowPrivate?: boolean | (() => boolean); allowLocal?: boolean } = {}): FetchLike {
  return coreSafeOAuthFetch(base as OAuthFetch, {
    ...o, networkError: () => new NetworkFailure(), isNetworkError: (e) => e instanceof NetworkFailure,
  }) as FetchLike;
}

/** What a remote server asks for, found without an account: an OAuth sign-in, a key, nothing, or no answer. */
export type DetectedAccess =
  | { kind: 'oauth'; discovery: OAuthDiscoveryState }
  | { kind: 'key' }
  | { kind: 'open' }
  | { kind: 'unreachable' }
  | { kind: 'unknown'; status?: number };

const DETECT_MS = 8_000;

/**
 * How a remote MCP server lets a client in, following MCP's authorization: one `initialize` without
 * any credential; a 401 names its protected resource metadata (`WWW-Authenticate` → `resource_metadata`),
 * which names its authorization servers (on another host too), whose metadata says how to sign in.
 * OAuth counts only with dynamic registration: without it Battuta has no client to sign in with, and
 * the server is one that needs a key. Every request goes through `safeOAuthFetch`, so a server's
 * answer cannot send Battuta to an unsafe or private address; what comes back is from outside and
 * only its endpoints are kept.
 */
export async function detectAccess(serverUrl: string, o: { fetch?: FetchLike; allowPrivate?: boolean | (() => boolean); timeoutMs?: number } = {}): Promise<DetectedAccess> {
  let local = false;
  try { local = isLocalHost(new URL(serverUrl).hostname); } catch { return { kind: 'unknown' }; }
  const base: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const ms = o.timeoutMs ?? DETECT_MS;
  const timed: FetchLike = (url, init) => base(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(ms) });
  const safe = safeOAuthFetch(timed, { allowPrivate: o.allowPrivate, allowLocal: local });
  let res: Response;
  try {
    res = await safe(serverUrl, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'Battuta', version: '1' } } }),
    });
  } catch (e) {
    return e instanceof NetworkFailure ? { kind: 'unreachable' } : { kind: 'unknown' };
  }
  const status = res.status;
  let resourceMetadataUrl: URL | undefined;
  try { resourceMetadataUrl = extractWWWAuthenticateParams(res).resourceMetadataUrl; } catch { resourceMetadataUrl = undefined; }
  await res.body?.cancel().catch(() => {});
  if (status >= 200 && status < 300) return { kind: 'open' };
  if (status !== 401 && status !== 403) return { kind: 'unknown', status };
  try {
    const info = await discoverOAuthServerInfo(serverUrl, { ...(resourceMetadataUrl ? { resourceMetadataUrl } : {}), fetchFn: safe });
    const m = info.authorizationServerMetadata;
    if (!m?.authorization_endpoint || !m.token_endpoint || !m.registration_endpoint) return { kind: 'key' };
    // What a server says about itself is checked before it becomes an account: the issuer is the
    // address its metadata was asked at (RFC 8414 §3.3), the protected resource covers this
    // connector's address (RFC 9728), and every endpoint is one Battuta would send a key to.
    const bare = (u: string): string => u.replace(/\/+$/, '');
    if (!m.issuer || bare(m.issuer) !== bare(info.authorizationServerUrl)) return { kind: 'key' };
    if (info.resourceMetadata?.resource) {
      try {
        if (!checkResourceAllowed({ requestedResource: resourceUrlFromServerUrl(serverUrl), configuredResource: info.resourceMetadata.resource })) return { kind: 'key' };
      } catch { return { kind: 'key' }; }
    }
    for (const endpoint of [m.authorization_endpoint, m.token_endpoint, m.registration_endpoint]) {
      try { safeRemoteAddress(String(endpoint), { sensitive: true, allowPrivate: typeof o.allowPrivate === 'function' ? o.allowPrivate() : o.allowPrivate === true, allowLocal: local }); }
      catch { return { kind: 'key' }; }
    }
    return {
      kind: 'oauth',
      discovery: {
        authorizationServerUrl: info.authorizationServerUrl,
        ...(resourceMetadataUrl ? { resourceMetadataUrl: resourceMetadataUrl.toString() } : {}),
        ...(info.resourceMetadata ? { resourceMetadata: info.resourceMetadata } : {}),
        authorizationServerMetadata: m,
      },
    };
  } catch (e) {
    return e instanceof NetworkFailure ? { kind: 'unreachable' } : { kind: 'key' };
  }
}

/**
 * Whether a server's dynamic registration accepts Battuta as a client: the same POST a sign-in makes
 * (Battuta's client metadata, a fixed local callback), with no account and no sign-in. Some servers
 * announce registration but only accept clients they reviewed or that send a client metadata
 * document: those are found by discovery and refused here. Used by `scripts/check-catalog.ts`; it
 * registers a client at the server, so it is never part of a sign-in or of the tests' network.
 */
export async function tryRegistration(discovery: OAuthDiscoveryState, o: { redirectUrl: string; fetch?: FetchLike; allowPrivate?: boolean; timeoutMs?: number }): Promise<{ ok: boolean; status?: number }> {
  const endpoint = discovery.authorizationServerMetadata?.registration_endpoint;
  if (!endpoint) return { ok: false };
  let local = false;
  try { local = isLocalHost(new URL(String(endpoint)).hostname); } catch { return { ok: false }; }
  const base: FetchLike = o.fetch ?? ((url, init) => fetch(url, init));
  const ms = o.timeoutMs ?? DETECT_MS;
  const safe = safeOAuthFetch((url, init) => base(url, { ...init, signal: init?.signal ?? AbortSignal.timeout(ms) }), { allowPrivate: o.allowPrivate, allowLocal: local });
  const scope = discovery.resourceMetadata?.scopes_supported?.join(' ');
  try {
    const res = await safe(String(endpoint), {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify({
        client_name: 'Battuta', redirect_uris: [o.redirectUrl], grant_types: ['authorization_code', 'refresh_token'],
        response_types: ['code'], token_endpoint_auth_method: 'none', ...(scope ? { scope } : {}),
      }),
    });
    const text = await res.text().catch(() => '');
    let clientId: unknown;
    try { clientId = (JSON.parse(text) as { client_id?: unknown }).client_id; } catch { clientId = undefined; }
    return { ok: res.status >= 200 && res.status < 300 && typeof clientId === 'string' && clientId.length > 0, status: res.status };
  } catch { return { ok: false }; }
}

export class ConnectorAccount implements OAuthClientProvider {
  readonly connector: string;
  readonly serverUrl: string;
  readonly redirectUrl: string;
  private readonly secrets: Secrets;
  private readonly fetchFn: FetchLike;
  private readonly oauthFetch: FetchLike;
  private readonly now: () => number;
  private readonly allowPrivateNetworks: boolean | (() => boolean);
  private readonly serverLocal: boolean;
  /** One token operation at a time: sign-in, callback exchange and refresh share it. */
  private flow: Promise<unknown> = Promise.resolve();
  private readonly pending = new Map<string, Pending>();
  private stored: Stored | null = null;
  private loaded = false;
  private loadRun: Promise<void> | null = null;
  private access: string | null = null;
  private accessUntil = 0;
  private refreshRun: Promise<string> | null = null;
  private signInRun: Promise<{ url?: string }> | null = null;
  private exchangeVerifier: string | null = null;
  private current: Pending | null = null;
  private mustSignIn = false;

  constructor(o: ConnectorAccountOptions) {
    this.connector = o.connector;
    this.serverUrl = o.serverUrl;
    this.redirectUrl = o.redirectUrl;
    this.secrets = o.secrets;
    this.fetchFn = o.fetch ?? ((url, init) => fetch(url, init));
    this.allowPrivateNetworks = o.allowPrivateNetworks ?? false;
    try { this.serverLocal = isLocalHost(new URL(o.serverUrl).hostname); } catch { this.serverLocal = false; }
    this.oauthFetch = safeOAuthFetch(this.fetchFn, { allowPrivate: () => this.privateAllowed(), allowLocal: this.serverLocal });
    this.now = o.now ?? (() => Date.now());
  }

  /** The secret's name: one long value for the refresh token, the client and the discovery. */
  static secretName(connector: string): string {
    return `connector.${connector}.oauth`;
  }

  /** Whether a refresh token is kept, so a call can go without the person. */
  get signedIn(): boolean {
    return !!this.stored?.tokens?.refresh_token;
  }

  /** The person has to sign in (no account yet, or the server refused the refresh). */
  get needsSignIn(): boolean {
    return this.mustSignIn || !this.signedIn;
  }

  private privateAllowed(): boolean {
    return typeof this.allowPrivateNetworks === 'function' ? this.allowPrivateNetworks() : this.allowPrivateNetworks;
  }

  private locked<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.flow.then(fn, fn);
    this.flow = run.then(() => undefined, () => undefined);
    return run;
  }

  /** Whether a value in the secret store can be saved here at all. */
  get canSave(): boolean {
    return this.secrets.kind !== 'env';
  }

  /** Its state for the screen: reading the secret first, so a restarted Battuta still knows it. */
  async viewState(): Promise<{ signedIn: boolean; needsSignIn: boolean; canSave: boolean }> {
    await this.load();
    return { signedIn: this.signedIn, needsSignIn: this.needsSignIn, canSave: this.canSave };
  }

  private async load(): Promise<void> {
    if (this.loaded) return;
    this.loadRun ??= (async () => {
      const text = this.secrets.getLong
        ? await this.secrets.getLong(ConnectorAccount.secretName(this.connector)).catch(() => null)
        : await this.secrets.get(ConnectorAccount.secretName(this.connector)).catch(() => null);
      this.stored = decode(text);
      // A client registered for another callback is not this Battuta's any more: a new port (a
      // desktop that moved) registers again. The refresh token stays: it may still work.
      if (this.stored && this.stored.redirect !== this.redirectUrl) {
        this.stored = { v: 1, redirect: this.redirectUrl, ...(this.stored.tokens ? { tokens: this.stored.tokens } : {}) };
      }
      this.loaded = true;
    })().finally(() => { this.loadRun = null; });
    await this.loadRun;
  }

  private async save(): Promise<void> {
    if (!this.stored) return;
    const value = encode(this.stored);
    if (this.secrets.setLong) await this.secrets.setLong(ConnectorAccount.secretName(this.connector), value);
    else await this.secrets.set(ConnectorAccount.secretName(this.connector), value);
  }

  // ---- The SDK's provider ----

  get clientMetadata(): OAuthClientMetadata {
    return {
      client_name: 'Battuta',
      redirect_uris: [this.redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    };
  }

  async state(): Promise<string> {
    await this.load();
    const at = this.now();
    for (const [s, p] of this.pending) if (p.at + PENDING_MS <= at) this.pending.delete(s);
    const state = randomBytes(24).toString('base64url');
    const p: Pending = { state, sid: this.current?.sid ?? '', verifier: null, at };
    this.pending.set(state, p);
    this.current = p;
    return state;
  }

  async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
    await this.load();
    if (!this.stored || this.stored.redirect !== this.redirectUrl) return undefined;
    return this.stored.client;
  }

  async saveClientInformation(client: OAuthClientInformationMixed): Promise<void> {
    await this.load();
    this.stored = { v: 1, redirect: this.redirectUrl, ...(this.stored?.tokens ? { tokens: this.stored.tokens } : {}), ...(this.stored?.discovery ? { discovery: this.stored.discovery } : {}), client };
    await this.save();
  }

  async tokens(): Promise<OAuthTokens | undefined> {
    await this.load();
    const t = this.stored?.tokens;
    // Always with the refresh token: the SDK only refreshes when it sees one, and a call may need the
    // refresh even while an access token from an earlier answer is in memory.
    if (this.access) return { access_token: this.access, token_type: 'Bearer', ...(t?.refresh_token ? { refresh_token: t.refresh_token } : {}), ...(t?.scope ? { scope: t.scope } : {}), ...(t?.issuer ? { issuer: t.issuer } : {}) };
    if (!t?.refresh_token) return undefined;
    // The transport's own header is empty until the refresh below fills it; the 401 it gets is
    // what starts the refresh. The refresh token is what the SDK sees and uses.
    return { access_token: '', token_type: t.token_type ?? 'Bearer', refresh_token: t.refresh_token, ...(t.scope ? { scope: t.scope } : {}), ...(t.issuer ? { issuer: t.issuer } : {}) };
  }

  async saveTokens(tokens: OAuthTokens): Promise<void> {
    await this.load();
    const previous = this.stored?.tokens;
    const refresh = tokens.refresh_token ?? previous?.refresh_token;
    if (!refresh) throw new Error('connector: the server gave no refresh token');
    // Written before the access token is used: a crash after this line leaves a refresh token that
    // works, never an access token that only lives in memory.
    this.stored = {
      v: 1, redirect: this.redirectUrl,
      tokens: {
        refresh_token: refresh,
        ...(tokens.token_type ?? previous?.token_type ? { token_type: tokens.token_type ?? previous?.token_type } : {}),
        ...(tokens.scope ?? previous?.scope ? { scope: tokens.scope ?? previous?.scope } : {}),
        ...(tokens.issuer ?? previous?.issuer ? { issuer: tokens.issuer ?? previous?.issuer } : {}),
        ...(tokens.expires_in ? { expires_at: this.now() + tokens.expires_in * 1000 } : previous?.expires_at ? { expires_at: previous.expires_at } : {}),
      },
      ...(this.stored?.client ? { client: this.stored.client } : {}),
      ...(this.stored?.discovery ? { discovery: this.stored.discovery } : {}),
    };
    await this.save();
    this.access = tokens.access_token;
    this.accessUntil = tokens.expires_in ? this.now() + tokens.expires_in * 1000 : 0;
    this.mustSignIn = false;
  }

  async redirectToAuthorization(url: URL): Promise<void> {
    this.mustSignIn = true;
    throw new NeedsSignIn(url.toString());
  }

  async saveCodeVerifier(verifier: string): Promise<void> {
    if (this.current) this.current.verifier = verifier;
    else this.exchangeVerifier = verifier;
  }

  async codeVerifier(): Promise<string> {
    const verifier = this.current?.verifier ?? this.exchangeVerifier;
    if (!verifier) throw new Error('connector: no code verifier');
    return verifier;
  }

  async saveDiscoveryState(state: OAuthDiscoveryState): Promise<void> {
    await this.load();
    this.stored = { v: 1, redirect: this.redirectUrl, ...(this.stored?.tokens ? { tokens: this.stored.tokens } : {}), ...(this.stored?.client ? { client: this.stored.client } : {}), discovery: state };
    await this.save().catch(() => {});
  }

  async discoveryState(): Promise<OAuthDiscoveryState | undefined> {
    await this.load();
    return this.stored?.discovery;
  }

  async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
    await this.load();
    this.access = null;
    this.accessUntil = 0;
    if (scope === 'tokens' || scope === 'all') this.mustSignIn = true;
    if (!this.stored) return;
    if (scope === 'tokens' || scope === 'all') delete this.stored.tokens;
    if (scope === 'client' || scope === 'all') delete this.stored.client;
    if (scope === 'discovery' || scope === 'all') delete this.stored.discovery;
    if (scope === 'verifier' || scope === 'all') { this.exchangeVerifier = null; this.current = null; }
    await this.save();
  }

  // ---- Battuta's own operations ----

  /**
   * Starts a sign-in for a page session. Returns the address to open, or nothing when the stored
   * refresh token was enough. One at a time per connector: the PKCE verifier this Battuta is
   * currently holding belongs to that one flow.
   */
  async signIn(sid: string): Promise<{ url?: string }> {
    if (!this.canSave) throw new Error('connector: sign-in is not available: this Battuta keeps its keys in the environment');
    if (this.signInRun) return this.signInRun;
    this.signInRun = this.locked(async () => {
      await this.load();
      this.exchangeVerifier = null;
      this.current = { state: '', sid, verifier: null, at: this.now() };
      try {
        const result = await auth(this, { serverUrl: this.serverUrl, fetchFn: this.oauthFetch });
        if (result === 'AUTHORIZED') return {};
      } catch (e) {
        if (e instanceof NeedsSignIn && e.url) {
          // The address the server sent must be one Battuta would reach with a key: https, or this
          // machine. A metadata document cannot send the browser to a private network or to http.
          try { safeRemoteAddress(e.url, { sensitive: true, allowPrivate: this.privateAllowed(), allowLocal: this.serverLocal }); }
          catch { throw new Error('connector: the account server sent an unsafe sign-in address'); }
          return { url: e.url };
        }
        throw e;
      }
      throw new Error('connector: the sign-in did not start');
    }).finally(() => { this.signInRun = null; });
    return this.signInRun;
  }

  /** A state this Battuta is waiting for, without consuming it: the callback audits before exchanging. */
  async pendingSignIn(state: string): Promise<{ sid: string } | null> {
    await this.load();
    const pending = this.pending.get(state);
    if (!pending || pending.at + PENDING_MS <= this.now() || !pending.verifier) return null;
    return { sid: pending.sid };
  }

  /** The server's answer to a sign-in: one use, ten minutes, and only the state this Battuta made. */
  async finishSignIn(code: string, state: string): Promise<{ sid: string }> {
    return this.locked(async () => {
      await this.load();
      const pending = this.pending.get(state);
      // Consumed before anything else: a callback replayed with the same state finds nothing.
      if (pending) this.pending.delete(state);
      if (!pending || pending.at + PENDING_MS <= this.now()) throw new Error('connector: unknown or expired sign-in');
      if (!pending.verifier) throw new Error('connector: the sign-in has no verifier');
      this.current = null;
      this.exchangeVerifier = pending.verifier;
      try {
        const result = await auth(this, { serverUrl: this.serverUrl, authorizationCode: code, fetchFn: this.oauthFetch });
        if (result !== 'AUTHORIZED') throw new Error('connector: the sign-in did not finish');
        this.mustSignIn = false;
        return { sid: pending.sid };
      } finally {
        this.exchangeVerifier = null;
      }
    });
  }

  /** The access token for a call, refreshing it (once, for every caller at a time) if it is old. */
  async accessToken(force = false): Promise<string> {
    await this.load();
    const at = this.now();
    if (!force && this.access && (this.accessUntil === 0 || at < this.accessUntil - EARLY_MS)) return this.access;
    if (this.refreshRun) return this.refreshRun;
    const seen = this.access;
    this.refreshRun = this.locked(async () => {
      // Another call may have refreshed while this one waited for the lock.
      const now = this.now();
      if (!force && this.access && (this.accessUntil === 0 || now < this.accessUntil - EARLY_MS)) return this.access;
      if (force && this.access && this.access !== seen) return this.access;
      if (!this.stored?.tokens?.refresh_token) {
        this.mustSignIn = true;
        throw new NeedsSignIn();
      }
      try {
        const result = await auth(this, { serverUrl: this.serverUrl, fetchFn: this.oauthFetch });
        if (result === 'AUTHORIZED' && this.access) {
          this.mustSignIn = false;
          return this.access;
        }
      } catch (e) {
        // A network failure (offline, a timeout) is not the person's sign-in: it is tried again.
        if (e instanceof NetworkFailure) throw e;
        if (e instanceof OAuthError) this.mustSignIn = true;
        if (!(e instanceof NeedsSignIn)) throw e;
      }
      this.mustSignIn = true;
      throw new NeedsSignIn();
    }).finally(() => { this.refreshRun = null; });
    return this.refreshRun;
  }

  /**
   * A fetch for the connector's own requests: the access token as a bearer, and one refresh and one
   * retry on a 401. The OAuth requests of the SDK use the raw fetch, never this one (they must not
   * carry a bearer, and must not refresh themselves in a loop).
   */
  readonly fetch: FetchLike = async (url, init) => {
    const send = async (token: string): Promise<Response> => {
      const headers = new Headers(init?.headers);
      headers.set('authorization', `Bearer ${token}`);
      return this.fetchFn(url, { ...init, headers });
    };
    const token = await this.accessToken();
    const first = await send(token);
    if (first.status !== 401) return first;
    await first.body?.cancel().catch(() => {});
    const fresh = await this.accessToken(true);
    return send(fresh);
  };

  /** The account's own values (access and refresh token), to be covered where a server's text is shown. */
  async ownValues(): Promise<string[]> {
    await this.load();
    return [this.access, this.stored?.tokens?.refresh_token].filter((v): v is string => typeof v === 'string' && v.length > 0);
  }

  /** Forgets the account: the refresh token, the client and the discovery go; access is gone now. */
  async signOut(): Promise<void> {
    await this.locked(async () => {
      this.access = null;
      this.accessUntil = 0;
      this.stored = null;
      this.loaded = true;
      this.mustSignIn = true;
      this.pending.clear();
      this.current = null;
      this.exchangeVerifier = null;
      if (this.secrets.deleteLong) await this.secrets.deleteLong(ConnectorAccount.secretName(this.connector)).catch(() => {});
      else await this.secrets.delete(ConnectorAccount.secretName(this.connector)).catch(() => {});
    });
  }

  /** A connector removed: the account goes with it. */
  async forget(): Promise<void> { await this.signOut(); }
}
