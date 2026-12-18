import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MailAccounts, MailAccountError, MAIL_PRESETS } from '../src/core/mail/accounts.ts';
import { MailSettings, MailSettingsError } from '../src/core/mail/settings.ts';
import { MailService } from '../src/core/mail/service.ts';
import { signatureOf } from '../src/core/mail/outgoing-html/index.ts';
import { createSecrets, SecretError, type Secrets } from '../src/system/secrets.ts';
import { tempDir } from './helpers.ts';

class MemorySecrets implements Secrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const draft = (over: Partial<Parameters<MailAccounts['add']>[0]> = {}) => ({
  name: 'Trabajo', address: 'ana@example.com', user: 'ana@example.com', provider: 'gmail', ...over,
});

test('an account goes in mail.json without its password, which is a secret', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1', now: () => 123 });
    await accounts.load();
    const a = await accounts.add(draft(), 'una contraseña con espacios');
    assert.equal(a.provider, 'gmail');
    assert.deepEqual(a.imap, MAIL_PRESETS.gmail!.imap);
    assert.deepEqual(a.smtp, MAIL_PRESETS.gmail!.smtp);
    assert.deepEqual(a.usedBy, { kind: 'person', id: 'p1' });
    assert.equal(a.createdAt, 123);
    assert.equal(await accounts.hasPassword(a.id), true);
    assert.equal(Buffer.from(secrets.values.get(`mail.${a.id}`)!, 'base64url').toString('utf8'), 'una contraseña con espacios');
    const file = await readFile(join(dir, 'mail.json'), 'utf8');
    assert.ok(!file.includes('contraseña'));
    assert.ok(!file.includes('password'));
    assert.equal(file.includes(a.id), true);
    assert.deepEqual(JSON.parse(file).limits, { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 }, 'the limits are saved in mail.json');
  } finally { await cleanup(); }
});

test('every account is a client: an earlier switch (sync, or the three before it) reads without an error and goes', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const a = await accounts.add(draft(), 'x');
    assert.equal('sync' in a, false, 'no switch on a new account');
    const file = join(dir, 'mail.json');
    assert.equal('sync' in JSON.parse(await readFile(file, 'utf8')).accounts[0], false, 'and none written');
    for (const old of [{ sync: false }, { sync: true }, { syncRead: true, syncArchive: false, syncDelete: true }]) {
      const raw = JSON.parse(await readFile(file, 'utf8'));
      Object.assign(raw.accounts[0], old);
      await writeFile(file, JSON.stringify(raw));
      const again = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
      await again.load();
      const read = again.accounts()[0]!;
      assert.equal(read.id, a.id, `${JSON.stringify(old)} reads`);
      assert.equal('sync' in read, false);
      // The next write leaves the old keys out.
      await again.edit(a.id, { name: 'Otra' });
      const saved = JSON.parse(await readFile(file, 'utf8')).accounts[0];
      for (const key of ['sync', 'syncRead', 'syncArchive', 'syncDelete']) assert.equal(key in saved, false, `${key} is not written again`);
    }
  } finally { await cleanup(); }
});

test('the folder of sent, trash, archive and spam can be chosen, and is kept on an edit', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const a = await accounts.add(draft({ sentFolder: 'Enviados', trashFolder: 'Papelera', archiveFolder: 'Archivo', spamFolder: 'Basura' }), 'x');
    assert.deepEqual([a.sentFolder, a.trashFolder, a.archiveFolder, a.spamFolder], ['Enviados', 'Papelera', 'Archivo', 'Basura']);
    const again = await accounts.edit(a.id, { name: 'Trabajo 2' });
    assert.deepEqual([again.sentFolder, again.trashFolder, again.archiveFolder, again.spamFolder], ['Enviados', 'Papelera', 'Archivo', 'Basura']);
    await assert.rejects(accounts.add(draft({ address: 'otra@example.com', sentFolder: '  ' } as never), 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
  } finally { await cleanup(); }
});

test('addresses are unique, an edit keeps the id, and removing takes the secret', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const a = await accounts.add(draft(), 'uno');
    await assert.rejects(accounts.add(draft({ name: 'Otra' }), 'dos'), (e: unknown) => e instanceof MailAccountError && e.code === 'exists');
    const edited = await accounts.edit(a.id, { name: 'Personal' }, 'tres');
    assert.equal(edited.id, a.id);
    assert.equal(edited.name, 'Personal');
    assert.equal(Buffer.from(secrets.values.get(`mail.${a.id}`)!, 'base64url').toString('utf8'), 'tres');
    await accounts.remove(a.id);
    assert.deepEqual(accounts.accounts(), []);
    assert.equal(secrets.values.has(`mail.${a.id}`), false);
  } finally { await cleanup(); }
});

test('mail is read by IMAP only: a draft or an edit that asks for POP is refused and nothing is saved', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const pop = { host: 'pop.example.com', port: 995, tls: 'implicit' as const };
    const refused = (e: unknown): boolean => e instanceof MailAccountError && e.message === 'bad-input: pop-unsupported';
    await assert.rejects(accounts.add({ ...draft({ provider: 'custom', address: 'pop@example.com' }), pop } as Parameters<MailAccounts['add']>[0], 'x'), refused);
    await assert.rejects(accounts.add({ ...draft({ address: 'gmail-pop@example.com' }), receiver: 'pop' } as Parameters<MailAccounts['add']>[0], 'x'), refused);
    assert.equal(accounts.accounts().length, 0, 'nothing was saved');
    assert.equal(secrets.values.size, 0, 'and no password was left behind');
    const a = await accounts.add(draft(), 'x');
    await assert.rejects(accounts.edit(a.id, { pop } as Partial<Parameters<MailAccounts['add']>[0]>, 'x'), refused);
    assert.deepEqual(accounts.account(a.id)?.imap, MAIL_PRESETS.gmail!.imap, 'the account did not change');
    assert.equal(accounts.account(a.id)?.pop, undefined);
    // A custom provider without an IMAP server has nothing to read from.
    await assert.rejects(accounts.add(draft({ provider: 'custom', address: 'none@example.com', smtp: { host: 'smtp.example.com', port: 587, tls: 'starttls' } }), 'x'),
      (e: unknown) => e instanceof MailAccountError && e.message === 'bad-input: imap');
  } finally { await cleanup(); }
});

test('a custom account needs servers; plain is only for localhost; aliases are addresses', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    await assert.rejects(accounts.add(draft({ provider: 'custom', address: 'a@b.example' }), 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    const local = await accounts.add(draft({
      provider: 'custom', address: 'a@b.example',
      imap: { host: 'localhost', port: 993, tls: 'plain' }, smtp: { host: '127.0.0.1', port: 25, tls: 'plain' },
    }), 'x');
    assert.equal(local.imap!.tls, 'plain');
    await assert.rejects(accounts.add(draft({
      provider: 'custom', address: 'c@b.example', aliases: ['not-an-address'],
      imap: { host: 'mail.example.com', port: 993, tls: 'implicit' },
    }), 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    await assert.rejects(accounts.add(draft({
      provider: 'custom', address: 'd@b.example',
      imap: { host: 'mail.example.com', port: 993, tls: 'plain' },
    }), 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
  } finally { await cleanup(); }
});

test('the mail service opens nothing while the module is off, and loads when it is on', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  let on = false;
  try {
    const service = new MailService({ home: dir, secrets, principalId: 'p1', moduleOn: () => on });
    await service.start();
    assert.equal(service.running(), false);
    on = true;
    await service.start();
    assert.equal(service.running(), true);
    await service.stop();
    assert.equal(service.running(), false);

    // A stop during the load wins: it must not stay on with the data it just read.
    let release: () => void = () => {};
    let began: () => void = () => {};
    const started = new Promise<void>((resolve) => { began = resolve; });
    service.accounts.load = async () => { began(); await new Promise<void>((resolve) => { release = resolve; }); };
    on = true;
    const starting = service.start();
    await started;
    const stopping = service.stop();
    release();
    await Promise.all([starting, stopping]);
    assert.equal(service.running(), false);
  } finally { await cleanup(); }
});


test('an old mail.json with folders and keep still loads: those two are ignored', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'mail.json'), JSON.stringify({
      version: 1,
      accounts: [{
        id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'gmail',
        folders: ['INBOX', 'Trabajo'], keep: 500,
      }],
    }));
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const account = accounts.account('a1');
    assert.ok(account, 'the account loads');
    assert.deepEqual(account.hiddenFolders, [], 'nothing is hidden: the pass reads the account’s real folders');
    assert.equal('folders' in account, false, 'the old list of folders is not kept');
    assert.equal('keep' in account, false, 'the old per-account cap is not kept');
  } finally { await cleanup(); }
});

test('the file is validated before writing: what add accepts always loads again; a newer version is left alone', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    assert.deepEqual(accounts.limits(), { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 });
    await accounts.setLimits({ accounts: 21, folders: 11 });
    assert.deepEqual(accounts.limits(), { accounts: 21, folders: 11, perFolder: 1_000, bodyDays: 30 });
    assert.deepEqual(JSON.parse(await readFile(join(dir, 'mail.json'), 'utf8')).limits, { accounts: 21, folders: 11, perFolder: 1_000, bodyDays: 30 });
    await assert.rejects(accounts.setLimits({ accounts: 0 }), (e: unknown) => e instanceof MailSettingsError && e.code === 'invalid');
    await accounts.add(draft(), 'x');
    for (let i = 0; i < 20; i++) {
      await accounts.add(draft({ address: `a${i}@example.com`, name: `A${i}` }), 'x');
    }
    const many = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await many.load();
    assert.equal(many.accounts().length, 21);
    await assert.rejects(many.add(draft({ address: 'over@example.com', name: 'Over' }), 'x'),
      (e: unknown) => e instanceof MailAccountError && e.code === 'limit', 'the saved limit is enforced after a reload');

    const legacyFile = join(dir, 'legacy.json');
    await writeFile(legacyFile, JSON.stringify({ version: 1, accounts: [] }));
    const legacy = new MailSettings(legacyFile);
    await legacy.load();
    assert.deepEqual(legacy.limits(), { accounts: 20, folders: 200, perFolder: 1_000, bodyDays: 30 }, 'a file without limits gets the saved defaults');

    // The free-rule switch lived at the top before it moved into `rules`: a file is read, and the
    // next write saves it in its new place only.
    const oldSwitchFile = join(dir, 'old-written.json');
    await writeFile(oldSwitchFile, JSON.stringify({ version: 1, accounts: [], written: false }));
    const oldSwitch = new MailSettings(oldSwitchFile);
    await oldSwitch.load();
    assert.equal(oldSwitch.writtenOn(), false, 'the old top-level switch is read');
    assert.equal(oldSwitch.rules().written, false);
    await oldSwitch.setCriteria('Facturas.');
    const moved = JSON.parse(await readFile(oldSwitchFile, 'utf8')) as { written?: boolean; rules: { written: boolean } };
    assert.equal(moved.rules.written, false, 'the switch is saved with the rules');
    assert.equal('written' in moved, false, 'the old key is not written again');
    const withRules = join(dir, 'old-written-rules.json');
    await writeFile(withRules, JSON.stringify({ version: 1, accounts: [], written: false, rules: { written: true } }));
    const wins = new MailSettings(withRules);
    await wins.load();
    assert.equal(wins.writtenOn(), true, 'the value already in rules wins over the old key');
    const realOld = join(dir, 'old-written-real.json');
    await writeFile(realOld, JSON.stringify({ version: 1, accounts: [], written: false, rules: { auto: true, spam: true, auth: true, blocked: true, self: true, serviceToModel: true, blockedSenders: [] } }));
    const real = new MailSettings(realOld);
    await real.load();
    assert.equal(real.writtenOn(), false, 'the real old file, with rules but no written, keeps its top-level switch');
    await real.setCriteria('Facturas.');
    const movedReal = JSON.parse(await readFile(realOld, 'utf8')) as { written?: boolean; rules: { written: boolean } };
    assert.equal(movedReal.rules.written, false);
    assert.equal('written' in movedReal, false);

    const newer = join(dir, 'newer.json');
    await writeFile(newer, JSON.stringify({ version: 2, accounts: [] }));
    const s2 = new MailSettings(newer);
    await assert.rejects(s2.load(), (e: unknown) => e instanceof MailSettingsError && e.code === 'version');
    assert.equal(JSON.parse(await readFile(newer, 'utf8')).version, 2, 'a newer file is not touched');
    // No version, or a lower one, is not «from a newer Battuta»: updating would not read it either.
    for (const [name, body] of [['none.json', { accounts: [] }], ['zero.json', { version: 0, accounts: [] }], ['text.json', { version: '2', accounts: [] }]] as const) {
      const f = join(dir, name);
      await writeFile(f, JSON.stringify(body));
      await assert.rejects(new MailSettings(f).load(), (e: unknown) => e instanceof MailSettingsError && e.code === 'unreadable', name);
      assert.deepEqual(JSON.parse(await readFile(f, 'utf8')), body, `${name} is not touched`);
    }
  } finally { await cleanup(); }
});

test('concurrent writes keep every account and every secret, and one address wins once', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const all = await Promise.all([
      accounts.add(draft({ address: 'one@example.com', name: 'One' }), '1'),
      accounts.add(draft({ address: 'two@example.com', name: 'Two' }), '2'),
      accounts.add(draft({ address: 'three@example.com', name: 'Three' }), '3'),
    ]);
    assert.equal(accounts.accounts().length, 3);
    assert.equal(secrets.values.size, 3);
    assert.equal(new Set(all.map((a) => a.id)).size, 3);
    const same = await Promise.allSettled([
      accounts.add(draft({ address: 'same@example.com', name: 'A' }), 'a'),
      accounts.add(draft({ address: 'same@example.com', name: 'B' }), 'b'),
    ]);
    assert.equal(same.filter((x) => x.status === 'fulfilled').length, 1);
    assert.equal(same.filter((x) => x.status === 'rejected').length, 1);
  } finally { await cleanup(); }
});

test('unknown fields survive an edit; a provider change resets the servers; audience and usedBy are refused', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const file = join(dir, 'mail.json');
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const a = await accounts.add(draft({ provider: 'custom', imap: { host: 'mail.example.com', port: 993, tls: 'implicit' } }), 'x');
    const raw = JSON.parse(await readFile(file, 'utf8'));
    raw.accounts[0].future = { keep: true };
    raw.accounts[0].imap.future = 'also';
    await writeFile(file, JSON.stringify(raw));
    const again = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await again.load();
    await again.edit(a.id, { name: 'Nuevo' });
    const saved = JSON.parse(await readFile(file, 'utf8'));
    assert.deepEqual(saved.accounts[0].future, { keep: true });
    assert.equal(saved.accounts[0].imap.future, 'also');
    const withAuth = await again.edit(a.id, { authservId: 'mx.example.com' });
    assert.equal(withAuth.authservId, 'mx.example.com');
    const clearedAuth = await again.edit(a.id, { authservId: '' });
    assert.equal(clearedAuth.authservId, undefined, 'an empty authserv-id is cleared');
    await assert.rejects(again.edit(a.id, { user: 'bea' }), (e: unknown) => e instanceof MailAccountError && e.message === 'bad-input: password-needed');
    const switched = await again.edit(a.id, { imap: { host: 'imap.example.com', port: 993, tls: 'implicit' } }, 'x');
    assert.equal(switched.imap?.host, 'imap.example.com');
    // A provider change resets both servers, even the one the patch does not mention.
    const changed = await again.edit(a.id, {
      provider: 'gmail', imap: { host: 'imap.gmail.com', port: 993, tls: 'implicit' },
    }, 'x');
    assert.deepEqual(changed.imap, MAIL_PRESETS.gmail!.imap);
    assert.deepEqual(changed.smtp, MAIL_PRESETS.gmail!.smtp);
    // Gmail to custom without an smtp is refused, not left with Gmail's outgoing server.
    await assert.rejects(again.edit(a.id, {
      provider: 'custom', imap: { host: 'mail.example.com', port: 993, tls: 'implicit' },
    }, 'x'), (e: unknown) => e instanceof MailAccountError && e.message === 'bad-input: smtp');
    const custom = await again.edit(a.id, {
      provider: 'custom', imap: { host: 'mail.example.com', port: 993, tls: 'implicit' },
      smtp: { host: 'smtp.example.com', port: 587, tls: 'starttls' },
    }, 'x');
    assert.equal(custom.imap!.host, 'mail.example.com');
    assert.equal(custom.smtp?.host, 'smtp.example.com');
    await assert.rejects(again.edit(a.id, { audience: 'team' } as never), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    await assert.rejects(again.edit(a.id, { usedBy: { kind: 'person', id: 'other' } } as never), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    await assert.rejects(again.add(draft({ address: 'outlook@example.com', provider: 'outlook' }), 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'oauth');
    assert.equal(MAIL_PRESETS['zoho-eu']!.imap.host, 'imap.zoho.eu');
  } finally { await cleanup(); }
});

test('hosts and addresses are checked; a password may be missing or in a locked store; env removes the account', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    for (const host of ['host:993', 'user@host', '-oProxyCommand=x', '..', '<x>', 'evil.com#']) {
      await assert.rejects(accounts.add(draft({ provider: 'custom', address: 'a@example.com', imap: { host, port: 993, tls: 'implicit' } }), 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input', host);
    }
    await assert.rejects(accounts.add(draft({ address: '<a@b.cc>' }), 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    await assert.rejects(accounts.add(null as never, 'x'), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    await assert.rejects(accounts.add(draft(), 'x'.repeat(1025)), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');

    const a = await accounts.add(draft(), 'x');
    assert.equal(await accounts.passwordState(a.id), 'present');
    secrets.values.delete(`mail.${a.id}`);
    assert.equal(await accounts.passwordState(a.id), 'missing');
    const locked = new MemorySecrets();
    await locked.set(`mail.${a.id}`, 'value');
    const lockedAccounts = new MailAccounts({ home: dir, secrets: locked, principalId: 'p1' });
    await lockedAccounts.load();
    assert.equal(await lockedAccounts.passwordState(a.id), 'present');
    const blocked: Secrets = {
      kind: 'env', get: async () => { throw new SecretError('locked'); },
      set: (n, v) => locked.set(n, v), delete: (n) => locked.delete(n), check: () => locked.check(),
    };
    const blockedAccounts = new MailAccounts({ home: dir, secrets: blocked, principalId: 'p1' });
    await blockedAccounts.load();
    assert.equal(await blockedAccounts.passwordState(a.id), 'locked');

    const env = createSecrets({ home: dir, dataHome: dir, owner: 'p1', env: { BATTUTA_SECRETS: 'env' }, onePerson: true });
    const envAccounts = new MailAccounts({ home: dir, secrets: env, principalId: 'p1' });
    await envAccounts.load();
    await envAccounts.remove(a.id);
    assert.equal(envAccounts.account(a.id), null, 'the account goes even when the env store cannot delete a secret');
  } finally { await cleanup(); }
});


test('an address cannot be another account’s alias, in add or edit', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    await accounts.add(draft({ address: 'ana@example.com', aliases: ['alias@example.com'] }), 'x');
    const other = await accounts.add(draft({ address: 'bea@example.com', name: 'Bea' }), 'x');
    await assert.rejects(accounts.add(draft({ address: 'alias@example.com', name: 'Alias' }), 'x'),
      (e: unknown) => e instanceof MailAccountError && e.code === 'exists');
    await assert.rejects(accounts.edit(other.id, { address: 'alias@example.com' }),
      (e: unknown) => e instanceof MailAccountError && e.code === 'exists');
    await assert.rejects(accounts.add(draft({ address: 'carla@example.com', name: 'Carla', aliases: ['ana@example.com'] }), 'x'),
      (e: unknown) => e instanceof MailAccountError && e.code === 'exists');
  } finally { await cleanup(); }
});


test('a stop during an add waits for it, so the other accounts and secrets stay', async () => {
  const { dir, cleanup } = await tempDir();
  const base = new MemorySecrets();
  try {
    const setup = new MailAccounts({ home: dir, secrets: base, principalId: 'p1' });
    await setup.load();
    await setup.add(draft({ address: 'one@example.com', name: 'One' }), '1');
    await setup.add(draft({ address: 'two@example.com', name: 'Two' }), '2');
    await setup.release();

    let releaseSet: () => void = () => {};
    let beganSet: () => void = () => {};
    const entered = new Promise<void>((resolve) => { beganSet = resolve; });
    const secrets: Secrets = {
      kind: 'env',
      get: (name) => base.get(name),
      delete: (name) => base.delete(name),
      check: () => base.check(),
      set: async (name, value) => {
        beganSet();
        await new Promise<void>((resolve) => { releaseSet = resolve; });
        await base.set(name, value);
      },
    };
    let on = true;
    const service = new MailService({ home: dir, secrets, principalId: 'p1', moduleOn: () => on });
    await service.start();
    const adding = service.accounts.add(draft({ address: 'three@example.com', name: 'Three' }), '3');
    await entered;
    on = false;
    const stopping = service.stop();
    releaseSet();
    const [added] = await Promise.all([adding, stopping]);
    assert.equal(service.running(), false);

    const saved = JSON.parse(await readFile(join(dir, 'mail.json'), 'utf8'));
    assert.deepEqual(saved.accounts.map((a: { address: string }) => a.address).sort(),
      ['one@example.com', 'three@example.com', 'two@example.com']);
    assert.equal(base.values.size, 3);
    assert.equal(base.values.has(`mail.${added.id}`), true);
  } finally { await cleanup(); }
});


test('a newer or broken mail.json gives a state and can be read again later', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const file = join(dir, 'mail.json');
  try {
    await writeFile(file, JSON.stringify({ version: 2, accounts: [] }));
    const newer = new MailService({ home: dir, secrets, principalId: 'p1', moduleOn: () => true });
    await assert.rejects(newer.start(), (e: unknown) => e instanceof MailSettingsError && e.code === 'version');
    assert.equal(newer.running(), false);
    assert.equal(newer.state(), 'version');
    assert.equal(JSON.parse(await readFile(file, 'utf8')).version, 2, 'the newer file is left alone');

    await writeFile(file, 'not json');
    const broken = new MailService({ home: dir, secrets, principalId: 'p1', moduleOn: () => true });
    await assert.rejects(broken.start(), (e: unknown) => e instanceof MailSettingsError && e.code === 'unreadable');
    assert.equal(broken.state(), 'unreadable');

    await writeFile(file, JSON.stringify({ version: 1, accounts: [], limits: { accounts: 3, folders: 2 } }));
    await broken.start();
    assert.equal(broken.running(), true);
    assert.equal(broken.state(), 'on');
    assert.deepEqual(broken.accounts.accounts(), []);
    await broken.stop();
    assert.equal(broken.state(), 'off');
  } finally { await cleanup(); }
});


test('a mail.json with no version or a version that is not one is never rewritten nor lost by the service', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  const file = join(dir, 'mail.json');
  try {
    const account = { id: 'a1', name: 'Trabajo', address: 'ana@example.com' };
    for (const body of [{ accounts: [account] }, { version: 0, accounts: [account] }, { version: '1', accounts: [account] }, { version: null, accounts: [account] }]) {
      const bytes = JSON.stringify(body, null, 1);
      await writeFile(file, bytes);
      const service = new MailService({ home: dir, secrets, principalId: 'p1', moduleOn: () => true });
      await assert.rejects(service.start(), (e: unknown) => e instanceof MailSettingsError && e.code === 'unreadable', bytes);
      assert.equal(service.state(), 'unreadable', 'damaged, not «from a newer Battuta»');
      // What Ajustes could still send while the file is damaged is refused, never written over it.
      await assert.rejects(service.saveMailSettings({ criteria: 'Lo urgente' }));
      await assert.rejects(service.addAccount({ name: 'Otra', address: 'otra@example.com' } as never, 'secreta'));
      await service.stop();
      assert.equal(await readFile(file, 'utf8'), bytes, 'the file is left byte for byte');
      assert.deepEqual((await readdir(dir)).filter((n) => n.startsWith('mail.json')), ['mail.json'], 'not renamed, no copy written beside it');
    }
  } finally { await cleanup(); }
});

test('the settings refuse every write after release, so an unloaded file is never overwritten', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    const settings = new MailSettings(join(dir, 'mail.json'));
    await settings.load();
    settings.release();
    for (const write of [
      () => settings.add({} as never),
      () => settings.replace({} as never),
      () => settings.remove('x'),
      () => settings.setLimits({ accounts: 5 }),
    ]) {
      await assert.rejects(write(), (e: unknown) => e instanceof MailSettingsError && e.code === 'not-loaded');
    }
  } finally { await cleanup(); }
});


test('an edit writes the file before the secret; a failed write leaves the old password', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const a = await accounts.add(draft(), 'old');
    const file = join(dir, 'mail.json');
    await rm(file);
    await mkdir(file);
    await assert.rejects(accounts.edit(a.id, { name: 'Nuevo' }, 'new'));
    assert.equal(Buffer.from(secrets.values.get(`mail.${a.id}`)!, 'base64url').toString('utf8'), 'old');
  } finally { await cleanup(); }
});

test('signatures: each address keeps its cleaned HTML, an alias without one uses the main, and another address is refused', async () => {
  const { dir, cleanup } = await tempDir();
  const secrets = new MemorySecrets();
  try {
    const accounts = new MailAccounts({ home: dir, secrets, principalId: 'p1' });
    await accounts.load();
    const a = await accounts.add(draft({ aliases: ['ventas@example.com'] }), 'x');
    const saved = await accounts.setSignatures(a.id, {
      'ana@example.com': '<p>Ana <b>Rueda</b><script>alert(1)</script></p>',
      'VENTAS@example.com': '<a href="javascript:alert(1)">Ventas</a>',
    });
    assert.deepEqual(saved.signatures, { 'ana@example.com': '<p>Ana <strong>Rueda</strong></p>', 'ventas@example.com': 'Ventas' });
    assert.equal(signatureOf(saved, 'ventas@example.com'), 'Ventas');
    assert.equal(signatureOf(saved, 'ana@example.com'), '<p>Ana <strong>Rueda</strong></p>');
    assert.equal(signatureOf(saved, 'otra@example.com'), '<p>Ana <strong>Rueda</strong></p>', 'an address without its own uses the main one');
    const stored = JSON.parse(await readFile(join(dir, 'mail.json'), 'utf8')).accounts[0];
    assert.deepEqual(stored.signatures, saved.signatures, 'the signatures travel in mail.json with the account');
    await assert.rejects(accounts.setSignatures(a.id, { 'otra@example.com': '<p>x</p>' }), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    await assert.rejects(accounts.setSignatures(a.id, { 'ana@example.com': `<p>${'x'.repeat(4_001)}</p>` }), (e: unknown) => e instanceof MailAccountError && e.code === 'bad-input');
    const empty = await accounts.setSignatures(a.id, { 'ana@example.com': '<p> </p>' });
    assert.deepEqual(empty.signatures, {}, 'an empty signature is no signature');
  } finally { await cleanup(); }
});
