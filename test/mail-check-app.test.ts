import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { startImapServer } from './support/imap-server.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import type { MailCheckView, MailInboxView, MailSettingsView } from '../src/shared/mail.ts';

class MemorySecrets {
  readonly kind = 'file' as const;
  readonly values = new Map<string, string>();
  async get(n: string): Promise<string | null> { return this.values.get(n) ?? null; }
  async set(n: string, v: string): Promise<void> { this.values.set(n, v); }
  async delete(n: string): Promise<void> { this.values.delete(n); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

async function closedPort(): Promise<number> {
  const s = createServer();
  await new Promise<void>((resolve) => s.listen(0, '127.0.0.1', resolve));
  const port = (s.address() as AddressInfo).port;
  await new Promise<void>((resolve) => s.close(() => resolve()));
  return port;
}

test('an account is checked before saving, says why it does not get in, and the inbox names the real reason', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  const imap = await startImapServer({ user: 'ana', password: 'buena' });
  const smtp = await startSmtpServer({ user: 'ana', password: 'buena' });
  const asked: string[] = [];
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets: new MemorySecrets() as never, mailOn: true, mailCheckGapMs: 0,
    mailResolveMx: async (domain) => {
      asked.push(domain);
      if (domain === 'example.com') return [{ exchange: 'example-com.mail.protection.outlook.com', priority: 0 }];
      return [];
    },
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const getJson = async <T>(path: string): Promise<T> => (await (await fetch(`${base}${path}`, { headers: h })).json()) as T;
    const account = {
      name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' as const },
      smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' as const },
    };

    // Where the mail lives, from the domain's MX alone.
    assert.deepEqual(await getJson('/api/mail/provider?address=ana%40example.com'), { found: { provider: 'microsoft365', mx: 'example-com.mail.protection.outlook.com' } });
    assert.deepEqual(await getJson('/api/mail/provider?address=ana%40example.org'), { found: null });
    assert.deepEqual(asked, ['example.com', 'example.org']);

    // The check signs in and saves nothing.
    const good = await post('/api/mail/accounts/check', { account, password: 'buena' });
    assert.equal(good.status, 200);
    assert.deepEqual(await good.json() as MailCheckView, { receive: { ok: true }, send: { ok: true } });
    const bad = await post('/api/mail/accounts/check', { account, password: 'mala' });
    assert.deepEqual(await bad.json() as MailCheckView, { receive: { ok: false, reason: 'rejected' }, send: { ok: false, reason: 'rejected' } });
    const off = await post('/api/mail/accounts/check', { account: { ...account, imap: { ...account.imap, port: await closedPort() }, smtp: undefined }, password: 'buena' });
    assert.deepEqual(await off.json() as MailCheckView, { receive: { ok: false, reason: 'unreachable' }, send: null });
    const microsoft = await post('/api/mail/accounts/check', { account: { ...account, provider: 'microsoft365', imap: undefined, smtp: undefined }, password: 'x' });
    assert.deepEqual(await microsoft.json() as MailCheckView, { receive: { ok: false, reason: 'needs-sign-in' }, send: null });
    assert.equal((await getJson<MailSettingsView>('/api/mail/settings')).accounts.length, 0, 'checking saves nothing');
    assert.equal(smtp.messages.length, 0, 'checking sends nothing');

    // Saved with a wrong password anyway: the screens say the server refused it, not that it is missing.
    const added = await post('/api/mail/accounts', { account, password: 'mala' });
    assert.equal(added.status, 200);
    const id = (await added.json() as MailSettingsView).accounts[0]!.id;
    await until(async () => (await getJson<MailInboxView>('/api/mail/inbox')).sync[id]?.state === 'needs-action', 'the stopped sync');
    const inbox = await getJson<MailInboxView>('/api/mail/inbox');
    assert.equal(inbox.sync[id]?.reason, 'rejected');
    const settings = await getJson<MailSettingsView>('/api/mail/settings');
    assert.equal(settings.accounts[0]?.password, 'present', 'the password is there');
    assert.equal(settings.accounts[0]?.status?.reason, 'rejected');

    // A saved account is checked with its stored password when none is typed.
    const stored = await post('/api/mail/accounts/check', { account, id });
    assert.deepEqual((await stored.json() as MailCheckView).receive, { ok: false, reason: 'rejected' });
    // …but never to another server or user: the stored password only goes where it was saved for.
    const elsewhere = await post('/api/mail/accounts/check', { account: { ...account, imap: { ...account.imap, port: smtp.port } }, id });
    assert.equal(elsewhere.status, 400);
    assert.deepEqual(await elsewhere.json(), { error: 'password-needed' });
    const otherUser = await post('/api/mail/accounts/check', { account: { ...account, user: 'bea' }, id });
    assert.equal(otherUser.status, 400);

    // Editing the server without typing the password is refused: the stored one never reaches the new one.
    const other = await startImapServer({ user: 'ana', password: 'buena' });
    try {
      const moved = await post(`/api/mail/accounts/${encodeURIComponent(id)}/edit`, { account: { imap: { host: '127.0.0.1', port: other.port, tls: 'plain' } } });
      assert.equal(moved.status, 400);
      assert.deepEqual(await moved.json(), { error: 'password-needed' });
      assert.equal((await getJson<MailSettingsView>('/api/mail/settings')).accounts[0]?.imap?.port, imap.port, 'the account did not change');
      await new Promise((r) => setTimeout(r, 200));
      assert.equal(other.loginCount(), 0, 'the new server never got a sign-in');
    } finally { await other.close(); }

    // The right password, then «Reintentar»: it gets in and the reason goes away.
    const fixed = await post(`/api/mail/accounts/${encodeURIComponent(id)}/edit`, { account: {}, password: 'buena' });
    assert.equal(fixed.status, 200);
    await until(async () => (await getJson<MailInboxView>('/api/mail/inbox')).sync[id]?.state === 'idle', 'the sync after the fix');
    assert.equal((await getJson<MailInboxView>('/api/mail/inbox')).sync[id]?.reason, undefined);
    const retry = await post(`/api/mail/accounts/${encodeURIComponent(id)}/retry`, {});
    assert.equal(retry.status, 200);
    const gone = await post('/api/mail/accounts/ffffffffffff/retry', {});
    assert.equal(gone.status, 404);

    // The model and the criteria are two facts: a model without criteria asks for the criteria.
    await post('/api/mail/settings', { classify: { model: 'provider/model' }, criteria: '' });
    const noCriteria = await getJson<MailInboxView>('/api/mail/inbox');
    assert.equal(noCriteria.model, true);
    assert.equal(noCriteria.criteria, false);
    await post('/api/mail/settings', { classify: { model: null }, criteria: 'Facturas' });
    const noModel = await getJson<MailInboxView>('/api/mail/inbox');
    assert.equal(noModel.model, false);
    assert.equal(noModel.criteria, true);
  } finally {
    await app.close();
    await imap.close();
    await smtp.close();
    await cleanup();
  }
});

test('checks are limited: one at a time per server, a gap between two, and the module must be on', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  // A server that never answers the sign-in: a check stays open until its own deadline.
  const slow = await startImapServer({ user: 'ana', password: 'buena', silent: ['LOGIN'] });
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets: new MemorySecrets() as never, mailOn: true,
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const check = (n: number) => fetch(`${base}/api/mail/accounts/check`, {
      method: 'POST', headers: h,
      body: JSON.stringify({ account: { name: `C${n}`, address: `c${n}@example.com`, user: 'ana', provider: 'custom', imap: { host: '127.0.0.1', port: slow.port, tls: 'plain' } }, password: 'buena' }),
    });
    const all = await Promise.all(Array.from({ length: 20 }, (_, n) => check(n).then((r) => r.status)));
    assert.equal(all.filter((s) => s === 200).length, 1, 'one check of that server runs');
    assert.equal(all.filter((s) => s === 429).length, 19, 'the others are told to wait');
    const logins = slow.commands.filter((c) => c === 'LOGIN').length;
    assert.equal(logins, 1, `one sign-in attempt reached the server, not ${logins}`);
    const soon = await check(99);
    assert.equal(soon.status, 429, 'right after one ended, the same server waits its gap');
  } finally {
    await app.close();
    await slow.close();
    await cleanup();
  }
});
