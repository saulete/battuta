import assert from 'node:assert/strict';
import test from 'node:test';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MailTagError } from '../src/core/mail/tags/index.ts';
import { keywordOf } from '../src/core/mail/tags/names.ts';
import { MailTagsStore } from '../src/core/mail/tags/store.ts';
import { startImapServer } from './support/imap-server.ts';
import { setupMail, type MailHarness } from './support/mail-service.ts';
import { until } from './until.ts';

/**
 * Shared tags across the person's accounts: the common tag is its exact name, a definition row
 * belongs to the person and each account's row (keyword or Gmail label) is born on first use.
 */
async function twoAccounts(): Promise<{ h: MailHarness; acc2: string; server2: Awaited<ReturnType<typeof startImapServer>>; close(): Promise<void> }> {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  const server2 = await startImapServer({
    user: 'ana', password: 'secreto', readOnly: false,
    mailboxes: ['INBOX', 'Archive', 'Trash'], specialUse: { Archive: ['\\Archive'], Trash: ['\\Trash'] },
  });
  server2.add('INBOX', [
    'Message-ID: <s1@example.com>', 'From: Bea <bea@example.com>', 'To: otra@example.com', 'Subject: Segunda cuenta',
    'Date: Mon, 7 Dec 2026 10:05:00 +0000', '', 'Hola.', '',
  ].join('\r\n'));
  await h.inboxId();
  const view = await h.service.addAccount({
    name: 'Casa', address: 'otra@example.com', user: 'ana', provider: 'custom',
    imap: { host: '127.0.0.1', port: server2.port, tls: 'plain' },
    smtp: { host: '127.0.0.1', port: h.smtp.port, tls: 'plain' },
  }, 'secreto');
  await until(async () => (await h.store.list(view.id, { limit: 10 })).length >= 1, 'the second account read');
  return {
    h, acc2: view.id, server2,
    async close() { await h.close(); await server2.close(); },
  };
}

const rowOf = async (h: MailHarness, account: string): Promise<string> =>
  (await h.service.mailInbox('all', account)).threads[0]!.id;

const newRaw = (n: string): string => [
  `Message-ID: <${n}@example.com>`, 'From: Bea <bea@example.com>', 'To: ana@example.com', `Subject: Nuevo ${n}`,
  'Date: Mon, 14 Dec 2026 10:00:00 +0000', '', 'Hola.', '',
].join('\r\n');

test('shared tags: existing rows with one name and two colours become one, oldest colour, nothing written in the server', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2 } = t;
    let clock = 1_000;
    const seed = new MailTagsStore({ store: h.dataStore, person: { id: 'p1', name: 'Ana' }, now: () => clock });
    await seed.open();
    await seed.create({ account: h.accountId, name: 'Jurídico', color: 'green', keyword: keywordOf('Jurídico'), remote: 'Jurídico' });
    clock = 2_000;
    const newer = await seed.create({ account: acc2, name: 'Jurídico', color: 'accent', keyword: keywordOf('Jurídico'), remote: 'Jurídico' });
    const lines = h.imap.lines.length;
    const tags = await h.service.mailTags();
    assert.equal(tags.length, 1, 'one common tag');
    assert.equal(tags[0]!.name, 'Jurídico');
    assert.equal(tags[0]!.color, 'green', 'the colour of the oldest row');
    assert.equal(tags[0]!.createdAt, 1_000);
    assert.deepEqual([...tags[0]!.accounts ?? []].sort(), [h.accountId, acc2].sort());
    assert.notEqual(tags[0]!.id, newer.id, 'the canonical id is the oldest row when there is no definition row');
    assert.equal((await h.tags.list(acc2))[0]!.color, 'accent', 'reading does not rewrite the other row');
    assert.equal(h.imap.lines.length, lines, 'reading and grouping tags writes nothing in the server');
    await h.restart();
    const second = await h.tags.list(acc2);
    assert.equal(second[0]!.color, 'green', 'opening the store equalises the old rows to the oldest colour');
    assert.equal(second[0]!.keyword, keywordOf('Jurídico'), 'the keyword is kept');
    assert.equal(h.imap.lines.filter((line) => /STORE .*(FLAGS|X-GM-LABELS)/i.test(line)).length, 0, 'the migration writes nothing in the server');
  } finally { await t.close(); }
});

test('shared tags: another person’s mailbox with the same tag name never mixes into the person’s tags', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2 } = t;
    const file = join(h.home, 'mail.json');
    const saved = JSON.parse(await readFile(file, 'utf8')) as { accounts: Array<{ id: string; usedBy?: unknown }> };
    saved.accounts.find((one) => one.id === acc2)!.usedBy = { kind: 'person', id: 'p2' };
    await writeFile(file, JSON.stringify(saved));
    await h.restart();
    const ownThread = await rowOf(h, h.accountId);
    let clock = 1_000;
    const seed = new MailTagsStore({ store: h.dataStore, person: { id: 'p1', name: 'Ana' }, now: () => clock });
    await seed.open();
    const foreign = await seed.create({ account: acc2, name: 'Jurídico', color: 'accent', keyword: keywordOf('Jurídico'), remote: 'Jurídico' });
    clock = 2_000;
    const own = await seed.create({ account: h.accountId, name: 'Jurídico', color: 'green', keyword: keywordOf('Jurídico'), remote: 'Jurídico' });
    const foreignOnly = await seed.create({ account: acc2, name: 'Ajena', color: 'neutral', keyword: keywordOf('Ajena'), remote: 'Ajena' });

    const tags = await h.service.mailTags();
    assert.equal(tags.length, 1, 'the foreign-only tag is not the person’s');
    assert.equal(tags[0]!.id, own.id, 'the common id is the person’s row, not an older foreign row');
    assert.equal(tags[0]!.color, 'green', 'the colour is the person’s row');
    assert.deepEqual(tags[0]!.accounts, [h.accountId], 'the foreign mailbox is not one of its accounts');

    await h.service.tagThreads([ownThread], own.id, true);
    await until(() => h.box('INBOX')[0]!.flags.includes(keywordOf('Jurídico')), 'the keyword written in the own account');
    const pill = (await h.service.mailInbox('all', h.accountId)).threads.find((row) => row.id === ownThread)?.tags?.[0];
    assert.equal(pill?.id, own.id, 'the row pill names the own common tag');
    assert.equal(pill?.color, 'green', 'the row pill keeps the own colour');
    const foreignRow = (await h.tags.list(acc2)).find((one) => one.id === foreign.id)!;
    assert.equal(foreignRow.color, 'accent', 'the foreign row keeps its colour');
    assert.equal(foreignRow.name, 'Jurídico');

    const filter = await h.service.filtersApi.save({ name: 'Tema', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: own.id }] }, true);
    assert.equal(filter.actions[0]?.tag, own.id, 'a filter keeps the own common id');
    assert.equal(filter.actions[0]?.tagName, 'Jurídico');
    await assert.rejects(
      () => h.service.filtersApi.save({ name: 'Otra', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: foreignOnly.id }] }, true),
      (e: unknown) => e instanceof Error && (e as { code?: string }).code === 'tag',
      'a foreign-only tag is not resolved',
    );
    await assert.rejects(
      () => h.service.tagThreads([ownThread], 'Ajena', true),
      (e: unknown) => e instanceof MailTagError && e.code === 'not-found',
      'a foreign-only tag cannot be applied by name',
    );
  } finally { await t.close(); }
});

test('shared tags: creating one writes no account; using it creates each account row lazily and the tag view sees every account', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2 } = t;
    const tag = await h.service.createTag(undefined, 'Jurídico', 'accent');
    assert.equal((await h.tags.listAll()).length, 1, 'only the person definition row exists');
    assert.equal((await h.tags.list(h.accountId)).length, 0, 'no account row yet');
    assert.equal((await h.tags.list(acc2)).length, 0);
    assert.equal(h.imap.lines.filter((l) => /STORE .*(FLAGS|X-GM-LABELS)/i.test(l)).length, 0, 'nothing written before use');
    const one = await rowOf(h, h.accountId);
    const two = await rowOf(h, acc2);
    const applied = await h.service.tagThreads([one, two], tag.id, true);
    assert.equal(applied.applied, 2, 'both accounts at once');
    await until(() => h.box('INBOX')[0]!.flags.includes(keywordOf('Jurídico')), 'the keyword in the first account');
    await until(() => t.server2.mailboxes.get('INBOX')!.messages[0]!.flags.includes(keywordOf('Jurídico')), 'the keyword in the second account');
    assert.equal((await h.tags.list(h.accountId)).length, 1);
    assert.equal((await h.tags.list(acc2)).length, 1);
    const view = await h.service.mailInbox('tag', undefined, 60, 0, undefined, tag.id);
    assert.equal(view.threads.length, 2, 'the tag view shows both accounts');
    assert.deepEqual(view.threads.map((row) => row.account).sort(), [h.accountId, acc2].sort());
    assert.equal(view.threads[0]!.tags?.[0]!.id, tag.id, 'row pills name the common tag');
    const oneView = await h.service.mailInbox('tag', h.accountId, 60, 0, undefined, tag.id);
    assert.equal(oneView.threads.length, 1, 'the account filter still narrows it');
    assert.equal((await h.service.mailInbox('tag', undefined, 60, 0, undefined, ''))?.threads.length ?? 0, 0);
    const off = await h.service.tagThreads([one, two], tag.id, false);
    assert.equal(off.applied, 2);
    await until(() => !h.box('INBOX')[0]!.flags.includes(keywordOf('Jurídico')), 'the keyword off in the first account');
    await until(() => !t.server2.mailboxes.get('INBOX')!.messages[0]!.flags.includes(keywordOf('Jurídico')), 'the keyword off in the second account');
  } finally { await t.close(); }
});

test('shared tags: rename and recolour touch every account row; the keyword stays and a later account uses the new name; remove clears all', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2 } = t;
    const tag = await h.service.createTag(undefined, 'Jurídico', 'accent');
    const one = await rowOf(h, h.accountId);
    await h.service.tagThreads([one], tag.id, true);
    await until(() => h.box('INBOX')[0]!.flags.includes(keywordOf('Jurídico')), 'the old keyword written');
    const renamed = await h.service.updateTag(tag.id, { name: 'Legal', color: 'green' });
    assert.equal(renamed.name, 'Legal');
    assert.equal(renamed.color, 'green');
    const all = await h.tags.listAll();
    assert.equal(all.every((row) => row.name === 'Legal' && row.color === 'green'), true, 'every row renamed and recoloured');
    const firstRow = (await h.tags.list(h.accountId))[0]!;
    assert.equal(firstRow.keyword, keywordOf('Jurídico'), 'an existing row keeps its keyword');
    assert.equal(firstRow.remote, 'Jurídico', 'and its Gmail label');
    const two = await rowOf(h, acc2);
    await h.service.tagThreads([two], tag.id, true);
    await until(() => t.server2.mailboxes.get('INBOX')!.messages[0]!.flags.includes(keywordOf('Legal')), 'the new account writes the new name’s keyword');
    const secondRow = (await h.tags.list(acc2))[0]!;
    assert.equal(secondRow.keyword, keywordOf('Legal'));
    assert.equal(secondRow.remote, 'Legal');
    const removed = await h.service.removeTag(tag.id);
    assert.equal(removed, 2, 'removed from both messages');
    await until(() => !h.box('INBOX')[0]!.flags.includes(keywordOf('Jurídico')), 'the first account’s keyword off');
    await until(() => !t.server2.mailboxes.get('INBOX')!.messages[0]!.flags.includes(keywordOf('Legal')), 'the second account’s keyword off');
    assert.equal(h.box('INBOX').length, 1, 'a message is never deleted');
    assert.equal(t.server2.mailboxes.get('INBOX')!.messages.length, 1);
    assert.equal((await h.tags.listAll()).length, 0, 'all rows gone, definition included');
    assert.deepEqual(await h.service.mailTags(), []);
  } finally { await t.close(); }
});

test('shared tags: an old page holding an account row id still renames, applies and removes the common tag', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  try {
    const id = await h.inboxId();
    let clock = 10;
    const seed = new MailTagsStore({ store: h.dataStore, person: { id: 'p1', name: 'Ana' }, now: () => clock++ });
    await seed.open();
    const oldRow = await seed.create({ account: h.accountId, name: 'Viejo', color: 'neutral', keyword: keywordOf('Viejo'), remote: 'Viejo' });
    const renamed = await h.service.updateTag(oldRow.id, { name: 'Nuevo' });
    assert.equal(renamed.name, 'Nuevo');
    const applied = await h.service.tagThreads([id], oldRow.id, true);
    assert.equal(applied.applied, 1, 'apply with the old row id still works');
    await until(() => h.box('INBOX')[0]!.flags.includes(keywordOf('Viejo')), 'the row keeps the keyword from its creation');
    assert.equal((await h.service.mailTags())[0]!.name, 'Nuevo');
    await h.service.removeTag(oldRow.id);
    assert.deepEqual(await h.service.mailTags(), []);
    await assert.rejects(() => h.service.updateTag(oldRow.id, { name: 'Otra' }), (e: unknown) => e instanceof MailTagError && e.code === 'not-found');
  } finally { await h.close(); }
});

test('shared tags: removing an account takes its rows and leaves the common tag on the others; a tag only there goes', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2 } = t;
    const tag = await h.service.createTag(undefined, 'Jurídico', 'accent');
    await h.service.tagThreads([await rowOf(h, acc2)], tag.id, true);
    await until(() => t.server2.mailboxes.get('INBOX')!.messages[0]!.flags.includes(keywordOf('Jurídico')), 'the tag written in the second account');
    const seed = new MailTagsStore({ store: h.dataStore, person: { id: 'p1', name: 'Ana' } });
    await seed.open();
    await seed.create({ account: acc2, name: 'SoloCasa', color: 'green', keyword: keywordOf('SoloCasa'), remote: 'SoloCasa' });
    assert.equal((await h.service.mailTags()).some((one) => one.name === 'SoloCasa'), true);
    await h.service.removeAccount(acc2);
    assert.equal((await h.tags.list(acc2)).length, 0, 'its rows are gone');
    const left = await h.service.mailTags();
    assert.deepEqual(left.map((one) => one.name), ['Jurídico'], 'the common tag with a definition and other accounts stays; the one only there goes');
    assert.equal(left[0]!.id, tag.id);
    assert.equal((left[0]!.accounts ?? []).includes(acc2), false);
  } finally { await t.close(); }
});

test('shared tags: removing the account that gave the common id rewrites the filters to the id that stays', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2, server2 } = t;
    let clock = 1_000;
    const seed = new MailTagsStore({ store: h.dataStore, person: { id: 'p1', name: 'Ana' }, now: () => clock });
    await seed.open();
    const old = await seed.create({ account: h.accountId, name: 'Jurídico', color: 'green', keyword: keywordOf('Jurídico'), remote: 'Jurídico' });
    clock = 2_000;
    const newer = await seed.create({ account: acc2, name: 'Jurídico', color: 'green', keyword: keywordOf('Jurídico'), remote: 'Jurídico' });
    const filter = await h.service.filtersApi.save({ name: 'Tema', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: old.id }] }, true);
    assert.equal(filter.actions[0]?.tag, old.id, 'the filter holds the oldest row id while both accounts are there');
    await h.service.removeAccount(h.accountId);
    const left = await h.service.filtersApi.list();
    assert.equal(left.length, 1, 'the filter stays without an account');
    assert.equal(left[0]!.actions[0]?.tag, newer.id, 'the filter now names the common id that stays');
    assert.equal(left[0]!.actions[0]?.tagName, 'Jurídico');
    server2.add('INBOX', newRaw('after-remove'));
    await h.service.checkNowAccount(acc2).catch(() => {});
    await until(async () => (await h.store.list(acc2, { limit: 10 })).some((r) => r.data.messageId === '<after-remove@example.com>'), 'the new message read in the remaining account');
    await h.service.filtersApi.run();
    await until(() => server2.mailboxes.get('INBOX')!.messages.some((m) => /<after-remove@example.com>/.test(m.raw) && m.flags.includes(keywordOf('Jurídico'))), 'the filter still labels in the remaining account');
  } finally { await t.close(); }
});

test('shared tags: a filter without an account labels mail from every account with the common tag, and «Deshacer» takes it off', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2 } = t;
    const tag = await h.service.createTag(undefined, 'Jurídico', 'accent');
    const saved = await h.service.filtersApi.save({ name: 'Tema', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: tag.id }] }, true);
    assert.equal(saved.actions[0]?.tag, tag.id);
    assert.equal(saved.actions[0]?.tagName, 'Jurídico');
    h.imap.add('INBOX', newRaw('f1'));
    t.server2.add('INBOX', newRaw('f2'));
    await h.service.checkNowAccount(h.accountId).catch(() => {});
    await h.service.checkNowAccount(acc2).catch(() => {});
    await until(async () => (await h.store.list(h.accountId, { limit: 10 })).some((r) => r.data.messageId === '<f1@example.com>'), 'the first new message read');
    await until(async () => (await h.store.list(acc2, { limit: 10 })).some((r) => r.data.messageId === '<f2@example.com>'), 'the second new message read');
    await h.service.filtersApi.run();
    await until(() => h.box('INBOX').some((m) => m.flags.includes(keywordOf('Jurídico'))), 'the tag written in the first account by the filter');
    await until(() => t.server2.mailboxes.get('INBOX')!.messages.some((m) => m.flags.includes(keywordOf('Jurídico'))), 'the tag written in the second account by the filter');
    const first = (await h.store.list(h.accountId, { limit: 10 })).find((r) => r.data.messageId === '<f1@example.com>')!;
    await h.service.filtersApi.undo(first.id);
    await until(() => !h.box('INBOX').find((m) => /<f1@example.com>/.test(m.raw))!.flags.includes(keywordOf('Jurídico')), 'the tag taken off by undo');
    await until(async () => ((await h.service.mailInbox('all', h.accountId)).threads.find((row) => row.id === first.id)?.tags?.length ?? 0) === 0, 'the row no longer carries it');
  } finally { await t.close(); }
});

test('shared tags: pending writes in two accounts go to each account when Battuta starts again', async () => {
  const t = await twoAccounts();
  try {
    const { h, acc2 } = t;
    const tag1 = await h.tags.create({ account: h.accountId, name: 'Pendiente', color: 'accent', keyword: keywordOf('Pendiente'), remote: 'Pendiente' });
    const tag2 = await h.tags.create({ account: acc2, name: 'Pendiente', color: 'accent', keyword: keywordOf('Pendiente'), remote: 'Pendiente' });
    const row1 = (await h.store.list(h.accountId, { limit: 1 }))[0]!;
    const row2 = (await h.store.list(acc2, { limit: 1 }))[0]!;
    await h.tags.add(tag1, [{ id: row1.id, account: h.accountId, threadKey: String(row1.data.threadKey ?? ''), messageId: String(row1.data.messageId ?? ''), linked: true }], null);
    await h.tags.add(tag2, [{ id: row2.id, account: acc2, threadKey: String(row2.data.threadKey ?? ''), messageId: String(row2.data.messageId ?? ''), linked: true }], null);
    assert.equal((await h.tags.pending(h.accountId)).length, 1);
    assert.equal((await h.tags.pending(acc2)).length, 1);
    await h.restart();
    await until(() => h.box('INBOX')[0]!.flags.includes(keywordOf('Pendiente')), 'the first account’s pending tag sent on start');
    await until(() => t.server2.mailboxes.get('INBOX')!.messages[0]!.flags.includes(keywordOf('Pendiente')), 'the second account’s pending tag sent on start');
  } finally { await t.close(); }
});

test('shared tags: many tagged threads page with «Ver más» as before', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  try {
    await h.inboxId();
    for (let n = 2; n <= 66; n++) h.imap.add('INBOX', newRaw(`many${n}`));
    await h.service.checkNowAccount(h.accountId).catch(() => {});
    await until(async () => (await h.store.count(h.accountId)) >= 66, 'the sixty-six messages read');
    const tag = await h.service.createTag(undefined, 'Lote', 'neutral');
    const ids = (await h.store.list(h.accountId, { limit: 100 })).map((row) => row.id);
    await h.service.tagThreads(ids, tag.id, true);
    const first = await h.service.mailInbox('tag', undefined, 60, 0, undefined, tag.id);
    assert.equal(first.threads.length, 60);
    assert.equal(first.hasMore, true, 'more pages are offered');
    const next = await h.service.mailInbox('tag', undefined, 60, 60, undefined, tag.id);
    assert.equal(next.threads.length, 6);
    assert.equal(next.hasMore, false);
    assert.equal(new Set([...first.threads, ...next.threads].map((row) => row.id)).size, 66, 'every tagged thread once');
  } finally { await h.close(); }
});

test('shared tags: names that differ only in capitals stay two, and an empty tag has no threads until one is put on', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  try {
    await h.inboxId();
    const one = await h.service.createTag(undefined, 'Trabajo', 'neutral');
    const two = await h.service.createTag(undefined, 'trabajo', 'accent');
    const tags = await h.service.mailTags();
    assert.deepEqual(tags.map((tag) => tag.name).sort(), ['Trabajo', 'trabajo']);
    assert.notEqual(tags.find((tag) => tag.name === 'Trabajo')!.id, tags.find((tag) => tag.name === 'trabajo')!.id);
    assert.equal((await h.service.mailInbox('tag', undefined, 60, 0, undefined, one.id)).threads.length, 0, 'an empty tag has no threads');
    assert.equal((await h.service.mailInbox('tag', undefined, 60, 0, undefined, two.id)).threads.length, 0);
  } finally { await h.close(); }
});
