import assert from 'node:assert/strict';
import test from 'node:test';
import { request } from 'node:http';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { startImapServer } from './support/imap-server.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { startOAuthServer, type OAuthServerOptions } from './support/oauth-server.ts';
import type { MailInboxView, MailSettingsView } from '../src/shared/mail.ts';

class MemorySecrets {
  readonly kind = 'file' as const;
  readonly values = new Map<string, string>();
  async get(n: string): Promise<string | null> { return this.values.get(n) ?? null; }
  async set(n: string, v: string): Promise<void> { this.values.set(n, v); }
  async delete(n: string): Promise<void> { this.values.delete(n); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

/** A GET to Battuta as the browser makes it after Microsoft: to 127.0.0.1, with the Host it typed. */
function getAs(host: string, port: number, path: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const req = request({ host: '127.0.0.1', port, path, method: 'GET', headers: { host, 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'navigate', 'sec-fetch-dest': 'document' } }, (res) => {
      let body = '';
      res.on('data', (c: Buffer) => { body += c.toString('utf8'); });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
    });
    req.on('error', reject);
    req.end();
  });
}

const raw = (n: number, subject: string) => `From: Bea <bea@example.net>\r\nTo: ana@example.com\r\nSubject: ${subject}\r\nMessage-ID: <ms${n}@example.net>\r\nDate: ${new Date(Date.now() - n * 60_000).toUTCString()}\r\n\r\nHola, Ana.\r\n`;

test('Microsoft 365: add the account with its application, sign in through the shared callback, and the mail comes down with XOAUTH2', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  const authority: OAuthServerOptions = { clientId: '11111111-2222-3333-4444-555555555555' };
  const oauth = await startOAuthServer(authority);
  const lets = (user: string, token: string) => user === 'ana@example.com' && oauth.valid(token);
  const imap = await startImapServer({ xoauth2: lets });
  imap.add('INBOX', raw(1, 'Factura de noviembre'));
  const smtp = await startSmtpServer({ xoauth2: lets });
  const secrets = new MemorySecrets();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets: secrets as never, mailOn: true,
    mailOAuthAuthority: oauth.origin,
    mailPresets: { microsoft365: { imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' }, smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' } } },
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const getJson = async <T>(path: string): Promise<T> => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;

    // The guide shows the callback to register: localhost without its port, on a desktop.
    const first = await getJson<MailSettingsView>('/api/mail/settings');
    assert.deepEqual(first.signIn, { redirectUrl: 'http://localhost/api/connectors/callback', server: false });

    // A Microsoft account without its application is refused; with it, saved without a password.
    const draft = { name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'microsoft365' };
    assert.equal((await post('/api/mail/accounts', { account: draft })).status, 400);
    // On a desktop the application is a public client: a secret sent is refused.
    const withSecret = await post('/api/mail/accounts', { account: { ...draft, oauth: { clientId: authority.clientId } }, clientSecret: 'nope' });
    assert.equal(withSecret.status, 400);
    assert.equal((await getJson<MailSettingsView>('/api/mail/settings')).accounts.length, 0);
    const added = await post('/api/mail/accounts', { account: { ...draft, oauth: { clientId: authority.clientId, tenant: 'contoso.example' } } });
    assert.equal(added.status, 200);
    const view = await added.json() as MailSettingsView;
    const acc = view.accounts[0]!;
    assert.deepEqual(acc.oauth, { clientId: authority.clientId, tenant: 'contoso.example', hasSecret: false });
    assert.equal(acc.password, 'missing');
    assert.ok(![...secrets.values.keys()].includes(`mail.${acc.id}`), 'no password is stored');
    const file = JSON.parse(await readFile(join(home, 'mail.json'), 'utf8')) as { accounts: { oauth: unknown; imap: { host: string } }[] };
    assert.deepEqual(file.accounts[0]!.oauth, { provider: 'microsoft', clientId: authority.clientId, tenant: 'contoso.example' }, 'the application travels in mail.json; no token');
    await until(async () => (await getJson<MailInboxView>('/api/mail/inbox')).sync[acc.id]?.reason === 'needs-sign-in', 'the account asks to sign in');

    // «Entrar con la cuenta»: Microsoft's page, then back through the one callback at localhost.
    const signIn = await post(`/api/mail/accounts/${acc.id}/sign-in`, {});
    assert.equal(signIn.status, 200);
    const { url } = await signIn.json() as { url: string };
    assert.ok(url.startsWith(`${oauth.origin}/contoso.example/oauth2/v2.0/authorize?`));
    assert.equal(new URL(url).searchParams.get('redirect_uri'), `http://localhost:${app.port}/api/connectors/callback`);
    const location = new URL((await fetch(url, { redirect: 'manual' })).headers.get('location')!);
    assert.equal(location.host, `localhost:${app.port}`);
    const back = await getAs(location.host, app.port, location.pathname + location.search);
    assert.equal(back.status, 200);
    assert.doesNotMatch(back.body, /code=|state=/, 'nothing of the query reaches the page');
    // «Volver a Battuta» goes to Battuta's own origin, which answers; never to localhost.
    const follow = async (body: string): Promise<void> => {
      const href = /<a href="([^"]+)">/.exec(body)?.[1] ?? '';
      assert.equal(href, `http://127.0.0.1:${app.port}/`);
      const u = new URL(href);
      const page = await getAs(u.host, app.port, u.pathname);
      assert.equal(page.status, 200, 'the link opens Battuta');
    };
    await follow(back.body);
    // localhost is the callback's only: any other route at that name is refused.
    assert.equal((await getAs(`localhost:${app.port}`, app.port, '/api/mail/settings')).status, 403);
    // The same state again finds nothing.
    assert.equal((await getAs(location.host, app.port, location.pathname + location.search)).status, 400);

    await until(async () => (await getJson<MailInboxView>('/api/mail/inbox?filter=all')).threads.length === 1, 'the mail with the token');
    // The rows are stored before the pass ends (the window's flags come after): wait for its end.
    const signedIn = await until(async () => {
      const one = (await getJson<MailSettingsView>('/api/mail/settings')).accounts[0]!;
      return one.status?.state === 'idle' ? one : null;
    }, 'the pass to end');
    assert.equal(signedIn.password, 'present');
    assert.ok(imap.commands.includes('AUTHENTICATE') && !imap.commands.includes('LOGIN'));
    const stored = [...secrets.values.entries()].filter(([k]) => k.startsWith(`mail.${acc.id}.oauth`));
    assert.ok(stored.length >= 1, 'the refresh token is in the store');
    const answer = await getJson<unknown>('/api/mail/settings');
    assert.doesNotMatch(JSON.stringify(answer), /refresh|access_token/i, 'no token in any answer');

    // The check of a signed-in account uses its token, against Microsoft's (here, the test) servers.
    const checked = await post('/api/mail/accounts/check', { account: { ...draft, oauth: { clientId: authority.clientId, tenant: 'contoso.example' } }, id: acc.id });
    assert.deepEqual(await checked.json(), { receive: { ok: true }, send: { ok: true } });

    // The administrator's link, for an organisation that needs it.
    const admin = await getJson<{ url: string }>(`/api/mail/accounts/${acc.id}/admin-consent`);
    assert.ok(admin.url.startsWith(`${oauth.origin}/contoso.example/v2.0/adminconsent?`));

    // Signing out drops the tokens; the account stays and asks to sign in again.
    assert.equal((await post(`/api/mail/accounts/${acc.id}/sign-out`, {})).status, 200);
    assert.equal([...secrets.values.keys()].some((k) => k.startsWith(`mail.${acc.id}.oauth`)), false);
    await until(async () => (await getJson<MailInboxView>('/api/mail/inbox')).sync[acc.id]?.reason === 'needs-sign-in', 'needs sign-in after signing out');

    // An organisation that needs its administrator: the account says so after the refusal.
    authority.consent = 'admin';
    const again = await (await post(`/api/mail/accounts/${acc.id}/sign-in`, {})).json() as { url: string };
    const refused = new URL((await fetch(again.url, { redirect: 'manual' })).headers.get('location')!);
    assert.equal(refused.searchParams.get('error'), 'access_denied');
    const page = await getAs(refused.host, app.port, refused.pathname + refused.search);
    assert.equal(page.status, 400);
    await follow(page.body);
    await until(async () => (await getJson<MailInboxView>('/api/mail/inbox')).sync[acc.id]?.reason === 'needs-admin', 'the administrator is needed');

    // Removing the account takes its tokens and application secret with it.
    assert.equal((await post(`/api/mail/accounts/${acc.id}/remove`, {})).status, 200);
    assert.equal([...secrets.values.keys()].some((k) => k.startsWith(`mail.${acc.id}`)), false);
  } finally {
    await app.close();
    await oauth.close();
    await imap.close();
    await smtp.close();
    await cleanup();
  }
});

test('on a server the application needs its secret, kept in the store; Outlook.com sends through its own SMTP', async () => {
  const { MAIL_PRESETS } = await import('../src/core/mail/accounts.ts');
  assert.deepEqual(MAIL_PRESETS.outlook!.smtp, { host: 'smtp-mail.outlook.com', port: 587, tls: 'starttls' });
  assert.deepEqual(MAIL_PRESETS.microsoft365!.smtp, { host: 'smtp.office365.com', port: 587, tls: 'starttls' });
  assert.deepEqual(MAIL_PRESETS.microsoft365!.imap, { host: 'outlook.office365.com', port: 993, tls: 'implicit' });

  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  const secrets = new MemorySecrets();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_PUBLIC_URL: 'https://battuta.example.com' },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets: secrets as never, mailOn: true,
  });
  try {
    const view = (await app.mail.mailSettings());
    assert.equal(view.signIn.server, true);
    assert.equal(view.signIn.redirectUrl, 'https://battuta.example.com/api/connectors/callback');
    const acc = await app.mail.addAccount({ name: 'Casa', address: 'ana@example.org', user: 'ana@example.org', provider: 'outlook', oauth: { clientId: 'client-0001-abcd', secretExpiresAt: Date.UTC(2027, 0, 1) } }, undefined, 'the-app-secret');
    assert.deepEqual(acc.smtp, { host: 'smtp-mail.outlook.com', port: 587, tls: 'starttls' });
    assert.equal(acc.oauth?.tenant, 'consumers');
    const settings = await app.mail.mailSettings();
    assert.deepEqual(settings.accounts[0]!.oauth, { clientId: 'client-0001-abcd', tenant: 'consumers', hasSecret: true, secretExpiresAt: Date.UTC(2027, 0, 1) });
    assert.doesNotMatch(JSON.stringify(settings), /the-app-secret/, 'the secret never comes back');
    assert.doesNotMatch(await readFile(join(home, 'mail.json'), 'utf8'), /the-app-secret/, 'nor goes to mail.json');
    assert.ok(secrets.values.has(`mail.${acc.id}.client-secret`));
    // Without its secret, a server's application cannot start a sign-in.
    const other = await app.mail.addAccount({ name: 'Otra', address: 'bea@example.org', user: 'bea@example.org', provider: 'outlook', oauth: { clientId: 'client-0002-abcd' } });
    await assert.rejects(app.mail.signIn(other.id, 'sid'), /client-secret/);
  } finally {
    await app.close();
    await cleanup();
  }
});
