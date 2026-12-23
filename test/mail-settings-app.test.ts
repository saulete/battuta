import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { startImapServer } from './support/imap-server.ts';
import type { MailSettingsView } from '../src/shared/mail.ts';

class MemorySecrets {
  readonly kind = 'file' as const;
  readonly values = new Map<string, string>();
  async get(n: string): Promise<string | null> { return this.values.get(n) ?? null; }
  async set(n: string, v: string): Promise<void> { this.values.set(n, v); }
  async delete(n: string): Promise<void> { this.values.delete(n); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const account = {
  name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
  imap: { host: '127.0.0.1', port: 1, tls: 'plain' as const },
  keepImported: 2_000, aliases: ['ana+work@example.com'],
};

test('Ajustes › Correo reads and saves accounts, classification, rules and limits', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  const secrets = new MemorySecrets();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets: secrets as never,
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const get = async (): Promise<MailSettingsView> => (await (await fetch(`${base}/api/mail/settings`, { headers: h })).json()) as MailSettingsView;
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });

    const empty = await get();
    assert.equal(empty.state, 'on');
    assert.deepEqual(empty.accounts, []);
    assert.deepEqual(empty.limits, { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 });
    assert.equal(empty.criteria, '');
    assert.equal(empty.classify.model, null);
    assert.equal(empty.rules.auto, true);

    const added = await post('/api/mail/accounts', { account, password: 'secreto' });
    assert.equal(added.status, 200);
    const one = await added.json() as MailSettingsView;
    assert.equal(one.accounts.length, 1);
    assert.equal(one.accounts[0]?.name, 'Trabajo');
    assert.equal(one.accounts[0]?.password, 'present');
    assert.equal(one.accounts[0]?.imap?.host, '127.0.0.1');
    assert.equal(one.accounts[0]?.notices, 'important', 'important mail is announced by default');
    const id = one.accounts[0]!.id;
    const written = JSON.parse(await readFile(join(home, 'mail.json'), 'utf8')) as { accounts: { id: string; address: string }[] };
    assert.equal(written.accounts[0]?.id, id);
    assert.equal(written.accounts[0]?.address, 'ana@example.com');

    const edited = await post(`/api/mail/accounts/${encodeURIComponent(id)}/edit`, { account: { name: 'Trabajo y casa', keepImported: 500 } });
    assert.equal(edited.status, 200);
    const two = await edited.json() as MailSettingsView;
    assert.equal(two.accounts[0]?.name, 'Trabajo y casa');
    assert.equal(two.accounts[0]?.keepImported, 500);

    const notices = await post(`/api/mail/accounts/${encodeURIComponent(id)}/notices`, { notices: 'none' });
    assert.equal(notices.status, 200);
    const quieter = await notices.json() as MailSettingsView;
    assert.equal(quieter.accounts[0]?.notices, 'none');
    assert.equal(quieter.accounts[0]?.name, 'Trabajo y casa', 'the light save keeps the rest of the account');
    assert.equal(quieter.accounts[0]?.keepImported, 500);
    assert.equal((await post(`/api/mail/accounts/${encodeURIComponent(id)}/notices`, { notices: 'always' })).status, 400);
    const all = await post(`/api/mail/accounts/${encodeURIComponent(id)}/notices`, { notices: 'all' });
    assert.equal((await all.json() as MailSettingsView).accounts[0]?.notices, 'all');

    const saved = await post('/api/mail/settings', {
      criteria: 'Facturas y clientes que esperan respuesta.',
      classify: { model: 'provider/model', budget: { maxTokens: 120_000 } },
      rules: { auto: false, blockedSenders: [{ value: 'ofertas@example.com', kind: 'address' }, { value: 'spam.example', kind: 'domain' }] },
      corrections: [{ value: 'no-reply@example.com', important: true }],
      limits: { accounts: 5 },
    });
    assert.equal(saved.status, 200);
    const three = await saved.json() as MailSettingsView;
    assert.equal(three.criteria, 'Facturas y clientes que esperan respuesta.');
    assert.equal(three.classify.model, 'provider/model');
    assert.equal(three.classify.budget.maxTokens, 120_000);
    assert.equal(three.classify.ask, 'normal', 'the amount of doubt is Normal by default');
    assert.equal(three.classify.reviewDays, 14, '«Por revisar» expires after fourteen days by default');
    assert.equal(three.rules.written, true, '«Gente a la que he escrito» is on by default');
    const unwritten = await post('/api/mail/settings', { rules: { written: false } });
    assert.equal((await unwritten.json() as MailSettingsView).rules.written, false, 'and its switch is kept');
    const asked = await post('/api/mail/settings', { classify: { ask: 'much', reviewDays: 30 } });
    assert.equal(asked.status, 200);
    const asking = await asked.json() as MailSettingsView;
    assert.equal(asking.classify.ask, 'much');
    assert.equal(asking.classify.reviewDays, 30);
    assert.equal((await post('/api/mail/settings', { classify: { ask: 'always' } })).status, 400);
    assert.equal((await post('/api/mail/settings', { classify: { reviewDays: 0 } })).status, 400);
    const hidden = await post('/api/mail/settings', { classify: { previousUntil: 4_102_444_800_000 } });
    assert.equal(hidden.status, 200);
    const file = JSON.parse(await readFile(join(home, 'mail.json'), 'utf8')) as { classify: { previousUntil: number } };
    assert.equal(file.classify.previousUntil, 4_102_444_800_000, '«Ahora no» survives a restart');
    assert.equal((await post('/api/mail/settings', { classify: { previousUntil: -1 } })).status, 400);
    assert.equal(three.rules.auto, false);
    assert.equal(three.rules.serviceToModel, true, 'service notices go to the model by default');
    assert.deepEqual(three.rules.blockedSenders, [{ value: 'ofertas@example.com', kind: 'address' }, { value: 'spam.example', kind: 'domain' }]);
    assert.deepEqual(three.corrections, [{ value: 'no-reply@example.com', important: true }]);
    assert.equal(three.limits.accounts, 5);
    assert.deepEqual(three.reply, { model: null, instructions: '', burstSeconds: 15, perSenderPerHour: 10, maxTokens: 200_000, auto: true, saveSent: true }, 'no reply model until the person picks one');
    const noNotices = await post('/api/mail/settings', { rules: { serviceToModel: false } });
    assert.equal(noNotices.status, 200);
    assert.equal((await noNotices.json() as MailSettingsView).rules.serviceToModel, false);

    const replies = await post('/api/mail/settings', { reply: { model: 'provider/model', instructions: 'Breve y de tú.', perSenderPerHour: 3, auto: false } });
    assert.equal(replies.status, 200);
    const four = await replies.json() as MailSettingsView;
    assert.deepEqual(four.reply, { model: 'provider/model', instructions: 'Breve y de tú.', burstSeconds: 15, perSenderPerHour: 3, maxTokens: 200_000, auto: false, saveSent: true });
    assert.equal(four.classify.model, 'provider/model', 'the classification model is its own setting');
    assert.equal((await post('/api/mail/settings', { reply: { perSenderPerHour: 0 } })).status, 400);
    assert.equal((await post('/api/mail/settings', { reply: { instructions: 'x'.repeat(3_001) } })).status, 400);
    assert.equal((await post('/api/mail/settings', { reply: { model: null } })).status, 200);
    assert.equal((await get()).reply.model, null, '«Ninguno» turns the drafts off');

    await secrets.delete(`mail.${id}`);
    assert.equal((await get()).accounts[0]?.password, 'missing');

    const removed = await post(`/api/mail/accounts/${encodeURIComponent(id)}/remove`, {});
    assert.equal(removed.status, 200);
    assert.deepEqual((await removed.json() as MailSettingsView).accounts, []);

    const duplicate = await post('/api/mail/accounts', { account, password: 'x' });
    assert.equal(duplicate.status, 200);
    const again = await post('/api/mail/accounts', { account, password: 'x' });
    assert.equal(again.status, 409);
    assert.deepEqual(await again.json(), { error: 'exists' });
    const unknown = await post('/api/mail/accounts/f'.repeat(6) + '/edit', { account: { name: 'x' } });
    assert.equal(unknown.status, 404);
  } finally {
    await app.close();
    await cleanup();
  }
});


test('editing is read-only with BATTUTA_SECRETS=env: no add, and removing the account is done', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, keepImported: 5_000,
    }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, BATTUTA_SECRETS: 'env' },
    port: 0, webRoot: dir, engine: new FakeEngine(),
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const view = (await (await fetch(`${base}/api/mail/settings`, { headers: h })).json()) as MailSettingsView;
    assert.equal(view.secretsReadOnly, true);
    const add = await fetch(`${base}/api/mail/accounts`, { method: 'POST', headers: h, body: JSON.stringify({ account: { ...account, address: 'nueva@example.com' }, password: 'x' }) });
    assert.equal(add.status, 423);
    const removed = await fetch(`${base}/api/mail/accounts/${encodeURIComponent('a1')}/remove`, { method: 'POST', headers: h, body: '{}' });
    assert.equal(removed.status, 200);
    assert.deepEqual((await removed.json() as MailSettingsView).accounts, []);
    assert.equal(app.mail.accounts.account('a1'), null);
  } finally {
    await app.close();
    await cleanup();
  }
});

test('the API refuses POP with its own code, and «Pasar a IMAP» proposes, signs in and switches an old POP account', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX'] });
  const secrets = new MemorySecrets();
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), secrets: secrets as never,
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });

    const pop = { host: '127.0.0.1', port: 1, tls: 'plain' };
    for (const asked of [{ ...account, imap: undefined, pop }, { ...account, receiver: 'pop' }]) {
      const refused = await post('/api/mail/accounts', { account: asked, password: 'secreto' });
      assert.equal(refused.status, 400);
      assert.equal((await refused.json() as { error: string }).error, 'pop-unsupported');
    }
    const added = await post('/api/mail/accounts', { account: { ...account, imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' } }, password: 'secreto' });
    const id = (await added.json() as MailSettingsView).accounts[0]!.id;
    const edit = await post(`/api/mail/accounts/${encodeURIComponent(id)}/edit`, { account: { pop } });
    assert.equal((await edit.json() as { error: string }).error, 'pop-unsupported');

    // The same account as an earlier version saved it, read again at start.
    await app.mail.stop();
    const file = join(home, 'mail.json');
    const saved = JSON.parse(await readFile(file, 'utf8'));
    delete saved.accounts[0].imap;
    saved.accounts[0].pop = pop;
    await writeFile(file, JSON.stringify(saved));
    await app.mail.start();
    const view = (await (await fetch(`${base}/api/mail/settings`, { headers: h })).json()) as MailSettingsView;
    assert.deepEqual(view.accounts[0]!.status, { state: 'needs-action', reason: 'pop' });
    const proposal = (await (await fetch(`${base}/api/mail/accounts/${encodeURIComponent(id)}/imap`, { headers: h })).json()) as { imap: { host: string } };
    assert.equal(proposal.imap.host, '127.0.0.1');
    const switched = await post(`/api/mail/accounts/${encodeURIComponent(id)}/imap`, { imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' } });
    assert.equal(switched.status, 200);
    const body = await switched.json() as { result: { ok: boolean }; settings: MailSettingsView };
    assert.equal(body.result.ok, true);
    assert.equal(body.settings.accounts[0]!.pop, undefined);
    assert.equal(body.settings.accounts[0]!.imap?.port, imap.port);
    assert.equal(body.settings.accounts[0]!.password, 'present');
  } finally {
    await app.close();
    await imap.close();
    await cleanup();
  }
});
