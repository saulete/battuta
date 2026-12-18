import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { startOAuthServer } from './support/oauth-server.ts';
import { startImapServer } from './support/imap-server.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { MailOAuth, MailOAuthError, problemOf, type MailOAuthAccount } from '../src/core/mail/oauth.ts';
import { ImapClient, ImapError } from '../src/core/mail/imap.ts';
import { SmtpClient, SmtpError } from '../src/core/mail/smtp.ts';
import { mailReason } from '../src/core/mail/check.ts';
import { withLongSecrets, type Secrets } from '../src/system/secrets.ts';

/** A secret store in memory with the store's long values (the refresh token goes in pieces). */
function memorySecrets(): Secrets & { values: Map<string, string> } {
  const values = new Map<string, string>();
  const base = {
    kind: 'file' as const, values,
    async get(n: string) { return values.get(n) ?? null; },
    async set(n: string, v: string) { if (v.length > 1024) throw new Error('too long for one entry'); values.set(n, v); },
    async delete(n: string) { values.delete(n); },
    async check() { return { ok: true }; },
  };
  return Object.assign(withLongSecrets(base), { values });
}

const account = (over: Partial<MailOAuthAccount['oauth']> = {}): MailOAuthAccount => ({
  id: 'acc1', address: 'ana@example.com',
  oauth: { provider: 'microsoft', clientId: 'client-0001', tenant: 'organizations', ...over },
});

/** Follows the authorization address the way the browser does, without the browser: the code back. */
async function authorize(url: string): Promise<URLSearchParams> {
  const res = await fetch(url, { redirect: 'manual' });
  return new URL(res.headers.get('location')!).searchParams;
}

test('the sign-in address carries the application, PKCE S256, the mail scopes, the callback and the address', async () => {
  const oauth = new MailOAuth({ secrets: memorySecrets(), redirectUrl: () => 'http://localhost:8790/api/connectors/callback', authority: 'http://127.0.0.1:1', allowLocal: true });
  const u = new URL(oauth.signIn(account(), 'sid-1').url);
  assert.equal(u.origin + u.pathname, 'http://127.0.0.1:1/organizations/oauth2/v2.0/authorize');
  assert.equal(u.searchParams.get('client_id'), 'client-0001');
  assert.equal(u.searchParams.get('response_type'), 'code');
  assert.equal(u.searchParams.get('code_challenge_method'), 'S256');
  assert.match(u.searchParams.get('code_challenge') ?? '', /^[A-Za-z0-9_-]{43}$/);
  assert.equal(u.searchParams.get('redirect_uri'), 'http://localhost:8790/api/connectors/callback');
  assert.equal(u.searchParams.get('login_hint'), 'ana@example.com');
  assert.equal(u.searchParams.get('scope'), 'offline_access https://outlook.office.com/IMAP.AccessAsUser.All https://outlook.office.com/SMTP.Send');
  assert.deepEqual(oauth.pendingSignIn(u.searchParams.get('state')!), { account: 'acc1', sid: 'sid-1' });
  const admin = new URL(oauth.adminConsentUrl(account({ tenant: 'common' })));
  assert.equal(admin.pathname, '/organizations/v2.0/adminconsent', 'a personal account cannot approve: the organisations endpoint');
  assert.equal(admin.searchParams.get('client_id'), 'client-0001');
});

test('the code is exchanged once with PKCE; the refresh goes to the store in pieces, the access token stays in memory', async () => {
  const server = await startOAuthServer({ clientId: 'client-0001' });
  const secrets = memorySecrets();
  const oauth = new MailOAuth({ secrets, redirectUrl: () => 'http://localhost:8790/api/connectors/callback', authority: server.origin, allowLocal: true });
  try {
    const a = account();
    const url = oauth.signIn(a, 'sid-1').url;
    const back = await authorize(url);
    const state = back.get('state')!;
    assert.deepEqual(await oauth.finishSignIn(back.get('code')!, state, () => a), { account: 'acc1', sid: 'sid-1' });
    await assert.rejects(oauth.finishSignIn(back.get('code')!, state, () => a), (e: unknown) => e instanceof MailOAuthError && e.problem === 'sign-in', 'a state is used once');
    assert.equal(oauth.pendingSignIn(state), null);
    assert.equal(await oauth.state(a), 'present');
    const names = [...secrets.values.keys()];
    assert.ok(names.every((n) => n.startsWith('mail.acc1.oauth')), names.join(','));
    const access = await oauth.accessToken(a);
    assert.ok(server.valid(access));
    assert.ok(![...secrets.values.values()].some((v) => v.includes(access)), 'the access token is never stored');
    assert.equal(await oauth.accessToken(a), access, 'from memory while it lasts');
    assert.equal(server.requests.filter((r) => r.grant === 'refresh_token').length, 0);

    // Another application (another id) does not use these tokens.
    await assert.rejects(oauth.accessToken(account({ clientId: 'client-0002' })), (e: unknown) => e instanceof MailOAuthError && e.problem === 'sign-in');
  } finally { await server.close(); }
});

test('ten callers at once share one refresh; a refused refresh means signing in again and drops the token', async () => {
  const server = await startOAuthServer({ clientId: 'client-0001', rotate: true, expiresIn: 1 });
  const secrets = memorySecrets();
  let now = 1_000_000;
  const oauth = new MailOAuth({ secrets, redirectUrl: () => 'http://localhost:8790/api/connectors/callback', authority: server.origin, allowLocal: true, now: () => now });
  try {
    const a = account();
    const back = await authorize(oauth.signIn(a, 's').url);
    await oauth.finishSignIn(back.get('code')!, back.get('state')!, () => a);
    now += 120_000;
    const tokens = await Promise.all(Array.from({ length: 10 }, () => oauth.accessToken(a)));
    assert.equal(new Set(tokens).size, 1);
    assert.equal(server.requests.filter((r) => r.grant === 'refresh_token').length, 1, 'one refresh in flight per account');
    now += 120_000;
    await oauth.accessToken(a);
    assert.equal(server.requests.filter((r) => r.grant === 'refresh_token').length, 2, 'the rotated refresh token was kept and used');

    server.revoke();
    now += 120_000;
    await assert.rejects(oauth.accessToken(a), (e: unknown) => e instanceof MailOAuthError && e.problem === 'sign-in');
    assert.equal(await oauth.state(a), 'missing', 'the refused refresh token is gone');
    const before = server.requests.length;
    await assert.rejects(oauth.accessToken(a));
    assert.equal(server.requests.length, before, 'nothing is retried alone');
    assert.equal(mailReason(new MailOAuthError('sign-in')), 'needs-sign-in');
  } finally { await server.close(); }
});

test('a busy server or a refused application keeps the refresh token: only Microsoft ending it drops it', async () => {
  const authority = { clientId: 'client-0001', expiresIn: 1 } as Parameters<typeof startOAuthServer>[0];
  const server = await startOAuthServer(authority);
  const secrets = memorySecrets();
  let now = 1_000_000;
  const oauth = new MailOAuth({ secrets, redirectUrl: () => 'http://localhost/api/connectors/callback', authority: server.origin, allowLocal: true, now: () => now });
  try {
    const a = account();
    const back = await authorize(oauth.signIn(a, 's').url);
    await oauth.finishSignIn(back.get('code')!, back.get('state')!, () => a);

    authority.failRefresh = 'busy';
    now += 120_000;
    await assert.rejects(oauth.accessToken(a), (e: unknown) => e instanceof MailOAuthError && e.problem === 'unreachable');
    assert.equal(await oauth.state(a), 'present', 'a 429 is waited for, never «sign in again»');

    authority.failRefresh = 'client';
    await assert.rejects(oauth.accessToken(a), (e: unknown) => e instanceof MailOAuthError && e.problem === 'app');
    assert.equal(oauth.problem('acc1'), 'app');
    assert.equal(await oauth.state(a), 'present', 'a refused application keeps the refresh token');

    // A new secret: the refusal is forgotten and the stored refresh works again, without signing in.
    delete authority.failRefresh;
    await oauth.setClientSecret('acc1', 'new-secret');
    assert.equal(oauth.problem('acc1'), 'sign-in', 'no longer «application»');
    assert.ok(server.valid(await oauth.accessToken(a)));
  } finally { await server.close(); }
});

test('a state expires after ten minutes; refusals say what to do: administrator, application, or sign in', async () => {
  let now = 0;
  const oauth = new MailOAuth({ secrets: memorySecrets(), redirectUrl: () => 'http://localhost/api/connectors/callback', authority: 'http://127.0.0.1:1', allowLocal: true, now: () => now });
  const state = new URL(oauth.signIn(account(), 's').url).searchParams.get('state')!;
  now += 10 * 60_000;
  assert.equal(oauth.pendingSignIn(state), null);

  const other = new URL(oauth.signIn(account(), 's').url).searchParams.get('state')!;
  assert.equal(oauth.refused(other, 'access_denied', 'AADSTS90094: The grant requires admin permission.'), 'acc1');
  assert.equal(oauth.problem('acc1'), 'admin');
  assert.equal(oauth.pendingSignIn(other), null, 'a refused state is spent');
  assert.equal(problemOf('invalid_client', 'AADSTS7000222: The provided client secret keys are expired.'), 'app');
  assert.equal(problemOf('invalid_request', 'AADSTS50011: The redirect URI does not match.'), 'app');
  assert.equal(problemOf('interaction_required', 'AADSTS50076: multi-factor'), 'sign-in');
  assert.equal(mailReason(new MailOAuthError('admin')), 'needs-admin');
  assert.equal(mailReason(new MailOAuthError('app')), 'bad-app');
  assert.equal(mailReason(new MailOAuthError('unreachable')), 'unreachable');
});

test('a server application sends its secret, kept in the store and never in the view', async () => {
  const server = await startOAuthServer({ clientId: 'client-0001', clientSecret: 'very-secret' });
  const secrets = memorySecrets();
  const oauth = new MailOAuth({ secrets, redirectUrl: () => 'https://battuta.example.com/api/connectors/callback', authority: server.origin, allowLocal: true });
  try {
    const a = account();
    let back = await authorize(oauth.signIn(a, 's').url);
    await assert.rejects(oauth.finishSignIn(back.get('code')!, back.get('state')!, () => a), (e: unknown) => e instanceof MailOAuthError && e.problem === 'app', 'without the secret the application is not ready');
    await oauth.setClientSecret('acc1', 'very-secret');
    assert.equal(await oauth.hasClientSecret('acc1'), true);
    assert.ok(![...secrets.values.values()].includes('very-secret'), 'kept encoded, as every mail secret');
    back = await authorize(oauth.signIn(a, 's').url);
    await oauth.finishSignIn(back.get('code')!, back.get('state')!, () => a);
    assert.ok(server.requests.every((r, i) => i === 0 || r.secret));
    await oauth.forget('acc1');
    assert.equal(secrets.values.size, 0, 'the account gone, its tokens and secret go too');
  } finally { await server.close(); }
});

test('IMAP and SMTP sign in with XOAUTH2; a refused token answers the error challenge and says «refused»', async () => {
  const good = 'token-good';
  const ok = (user: string, token: string) => user === 'ana@example.com' && token === good;
  const imap = await startImapServer({ xoauth2: ok });
  const smtp = await startSmtpServer({ xoauth2: ok });
  try {
    const base = { host: '127.0.0.1', user: 'ana@example.com', password: '' };
    const c = await ImapClient.connect({ ...base, port: imap.port, secure: 'plain', accessToken: good });
    await c.logout();
    assert.ok(imap.commands.includes('AUTHENTICATE'));
    assert.ok(!imap.commands.includes('LOGIN'), 'never LOGIN with a token');
    await assert.rejects(ImapClient.connect({ ...base, port: imap.port, secure: 'plain', accessToken: 'token-bad' }),
      (e: unknown) => e instanceof ImapError && e.code === 'login' && !e.message.includes('token-bad'));

    const s = await SmtpClient.connect({ ...base, port: smtp.port, secure: 'plain', accessToken: good });
    await s.quit();
    await assert.rejects(SmtpClient.connect({ ...base, port: smtp.port, secure: 'plain', accessToken: 'token-bad' }),
      (e: unknown) => e instanceof SmtpError && e.code === 'auth' && !e.message.includes('token-bad'));
    // A refusal on Microsoft's servers asks to sign in with the account again.
    assert.equal(mailReason(new ImapError('login', 'NO AUTHENTICATE failed.'), 'outlook.office365.com'), 'needs-sign-in');
  } finally {
    await imap.close();
    await smtp.close();
  }
  // The verifier hashes to the challenge as RFC 7636 says (S256, base64url without padding).
  assert.equal(createHash('sha256').update('dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk').digest('base64url'), 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM');
});
