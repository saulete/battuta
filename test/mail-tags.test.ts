import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { guardDataStore } from '../src/core/data-store.ts';
import type { MailAccounts } from '../src/core/mail/accounts.ts';
import type { MailStore } from '../src/core/mail/store.ts';
import { MailTagsStore } from '../src/core/mail/tags/store.ts';
import { MailTagWriter } from '../src/core/mail/tags/writer.ts';
import { labelsOf } from '../src/core/mail/tags/remote.ts';
import { decodeModifiedUtf7, encodeModifiedUtf7 } from '../src/core/mail/folders.ts';
import { keywordOf, nameOfKeyword, tagNameOf } from '../src/core/mail/tags/names.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { tempDir } from './helpers.ts';
import { setupMail } from './support/mail-service.ts';
import { until } from './until.ts';

/** The names and the account's word for them, with no server: a round trip or nothing. */
test('mail tags: a name survives the keyword in spaces, accents and symbols', () => {
  for (const name of ['Clientes', 'Facturas 2026', 'Año nuevo', 'Obra nº 4 (Urgente)', 'ñandú']) {
    const keyword = keywordOf(name);
    assert.match(keyword, /^\$Battuta_[a-z2-7]+$/, name);
    assert.ok(keyword.length <= 120, name);
    assert.equal(nameOfKeyword(keyword), name, name);
  }
  // IMAP keywords are case-insensitive: two names that only differ in capitals get different digits.
  assert.notEqual(keywordOf('Trabajo'), keywordOf('trabajo'));
  assert.equal(nameOfKeyword(keywordOf('Trabajo')), 'Trabajo');
  // A Gmail label with a slash is another folder, and an atom that is too long is no keyword.
  assert.equal(tagNameOf('Clientes/2026'), 'slash');
  assert.equal(tagNameOf('   '), 'empty');
  assert.equal(tagNameOf('ñ'.repeat(40)), 'keyword-long');
  assert.equal(nameOfKeyword('$Battuta_zzzzzzzz'), null);
  assert.equal(nameOfKeyword('$Other_abc'), null);
});

test('mail tags: a Gmail label comes quoted or not, and an accent in modified UTF-7', () => {
  assert.deepEqual(
    labelsOf('* 1 FETCH (UID 1 X-GM-LABELS (\\Inbox Facturas "Mis cosas"))'),
    ['Facturas', 'Mis cosas'],
  );
  // Gmail writes the non-ASCII in modified UTF-7, like a folder name, and skips system labels.
  assert.deepEqual(
    labelsOf('* 1 FETCH (UID 1 X-GM-LABELS (\\Inbox "\\\\Category Personal" Facturaci&APM-n "Año & más"))'),
    ['Facturación', 'Año & más'],
  );
  // A literal's bytes are not in the line (the client leaves them out): nothing of it is read.
  assert.equal(labelsOf('* 1 FETCH (UID 1 X-GM-LABELS ({12}))'), null);
  assert.deepEqual(labelsOf('* 1 FETCH (UID 1 X-GM-LABELS NIL)'), []);
  // The round trip the writer relies on, for what a person may type.
  for (const name of ['Facturación', 'Año & más', 'Mis cosas', 'Proyectos, S.L.']) {
    const wire = encodeModifiedUtf7(name);
    assert.equal(decodeModifiedUtf7(wire), name, name);
    assert.match(wire, /^[\x20-\x7e]*$/, `${name}: printable ASCII on the wire`);
  }
});

test('mail tags: a tag is one person’s, and another person sees none of it', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  try {
    const one = new MailTagsStore({ store: guardDataStore(raw, { id: 'p1', name: 'Ana' }), person: { id: 'p1', name: 'Ana' } });
    const two = new MailTagsStore({ store: guardDataStore(raw, { id: 'p2', name: 'Bea' }), person: { id: 'p2', name: 'Bea' } });
    await one.open();
    await two.open();
    const tag = await one.create({ account: 'a1', name: 'Clientes', color: 'green', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    assert.equal((await one.list('a1')).length, 1);
    assert.deepEqual(await two.list('a1'), []);
    await two.create({ account: 'a1', name: 'Clientes', color: 'accent', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    assert.equal((await one.list('a1'))[0]!.id, tag.id);
    assert.equal((await two.list('a1')).length, 1);
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('mail tags: the writer waits for the account turn that read, the star and a move share', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  try {
    const store = new MailTagsStore({ store: guardDataStore(raw, { id: 'p1', name: 'Ana' }), person: { id: 'p1', name: 'Ana' } });
    await store.open();
    const tag = await store.create({ account: 'a1', name: 'Clientes', color: 'neutral', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    await store.add(tag, [{ id: 'm1', account: 'a1', threadKey: 't1', messageId: '<m1@example.com>', linked: true }], 'keywords');
    const tagging = (await store.pending('a1'))[0]!;
    const mail = {
      isOpen: () => true,
      message: async (id: string) => id === 'm1' ? { data: { uid: 4, uidValidity: 1, folder: 'INBOX' } } : null,
    } as unknown as MailStore;
    const order: string[] = [];
    let turns = 0;
    const writer = new MailTagWriter({
      store,
      mail: () => mail,
      accounts: { accounts: () => [{ id: 'a1' }], account: (id: string) => id === 'a1' ? { id: 'a1' } : null } as unknown as MailAccounts,
      actions: {
        writeTags: async () => {
          assert.equal(turns, 1, 'the write is inside the account’s turn');
          order.push('write');
          return { items: [{ id: tagging.id, ok: true }], mode: 'keywords', folder: 'INBOX', uidValidity: 1 };
        },
      },
      personId: 'p1',
      exclusive: async (_account, work) => {
        assert.equal(turns, 0, 'one turn at a time');
        turns++;
        order.push('turn');
        try { return await work(); } finally { turns--; order.push('done'); }
      },
    });
    writer.flush('a1');
    await until(() => order.includes('done'), 'the round finished');
    assert.deepEqual(order, ['turn', 'write', 'done'], 'the account is written only in the turn');
    assert.equal((await store.pending('a1')).length, 0, 'the tag settled');
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('mail tags: a settled removal waits as a tombstone against a stale folder read, and a later read clears it', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  try {
    let clock = 1_000;
    const store = new MailTagsStore({ store: guardDataStore(raw, { id: 'p1', name: 'Ana' }), person: { id: 'p1', name: 'Ana' }, now: () => clock });
    await store.open();
    const tag = await store.create({ account: 'a1', name: 'Clientes', color: 'neutral', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    const message = { id: 'm1', account: 'a1', threadKey: 't1', messageId: '<m1@example.com>', linked: true };
    assert.equal(await store.add(tag, [message], 'keywords'), 1);
    const added = (await store.pending('a1'))[0]!;
    clock = 2_000;
    await store.settle([{ id: added.id, ok: true, removed: false }]);
    assert.equal((await store.pending('a1')).length, 0, 'the addition settled');

    clock = 3_000;
    assert.equal(await store.remove(tag, [message], 'keywords'), 1);
    const removing = (await store.pending('a1'))[0]!;
    assert.equal(removing.removed, true, 'the removal waits for the account');
    clock = 4_000;
    await store.settle([{ id: removing.id, ok: true, removed: true }]);
    assert.equal((await store.forMessage('m1'))[0]?.removed, true, 'the settled removal stays as a tombstone');

    // A folder read that started before the removal settled brings the old flags with the tag.
    await store.reconcile(message, [{ tag }], 2_500);
    const stale = await store.forMessage('m1');
    assert.equal(stale.some((row) => !row.removed), false, 'the stale read does not put the tag back');
    assert.equal(stale[0]?.removed, true, 'the tombstone blocks the stale add');

    // A later folder read after the settle no longer sees the tag and clears the tombstone.
    await store.reconcile(message, [], 4_500);
    assert.deepEqual(await store.forMessage('m1'), [], 'a newer read clears the tombstone');

    // Putting the tag back after a settled removal starts it fresh, never hiding it behind a tombstone.
    clock = 4_600;
    assert.equal(await store.add(tag, [message], 'keywords'), 1);
    const readded = (await store.pending('a1'))[0]!;
    clock = 4_700;
    await store.settle([{ id: readded.id, ok: true, removed: false }]);
    assert.equal(await store.remove(tag, [message], 'keywords'), 1);
    const removingAgain = (await store.pending('a1'))[0]!;
    clock = 4_900;
    await store.settle([{ id: removingAgain.id, ok: true, removed: true }]);
    await store.reconcile(message, [{ tag }], 4_800);
    assert.equal((await store.forMessage('m1'))[0]?.removed, true, 'the stale read keeps the tombstone');
    clock = 5_000;
    assert.equal(await store.add(tag, [message], 'keywords'), 1, 're-adding a tag on the tombstone counts');
    assert.equal((await store.forMessage('m1'))[0]?.removed, false, 'the tag is on again');
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('mail tags: a tag put back outside after a settled removal revives on later reads', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  try {
    let clock = 1_000;
    const store = new MailTagsStore({ store: guardDataStore(raw, { id: 'p1', name: 'Ana' }), person: { id: 'p1', name: 'Ana' }, now: () => clock });
    await store.open();
    const tag = await store.create({ account: 'a1', name: 'Clientes', color: 'neutral', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    const message = { id: 'm1', account: 'a1', threadKey: 't1', messageId: '<m1@example.com>', linked: true };
    assert.equal(await store.add(tag, [message], 'keywords'), 1);
    const added = (await store.pending('a1'))[0]!;
    clock = 2_000;
    await store.settle([{ id: added.id, ok: true, removed: false }]);
    clock = 3_000;
    assert.equal(await store.remove(tag, [message], 'keywords'), 1);
    const removing = (await store.pending('a1'))[0]!;
    clock = 4_000;
    await store.settle([{ id: removing.id, ok: true, removed: true }]);
    await store.reconcile(message, [{ tag }], 2_500);
    assert.equal((await store.forMessage('m1'))[0]?.removed, true, 'the stale read keeps the tombstone');

    // Another client puts the tag back in the account: later reads revive the tagging and keep it.
    for (const readAt of [10_000, 11_000, 12_000]) {
      clock = readAt;
      await store.reconcile(message, [{ tag }], readAt);
      const active = (await store.forMessage('m1')).find((row) => !row.removed);
      assert.ok(active, `the later read at ${readAt} revives the tag`);
      assert.equal(active.settledAt, 0, 'the revived tag is no longer guarded as a removal');
      assert.equal((await store.byThreads('a1', ['t1'])).some((row) => row.tag === tag.id), true, `the row shows the tag after the read at ${readAt}`);
    }
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('mail tags: a tag added while the flags were being read is not dropped by them', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  try {
    let clock = 1_000;
    const store = new MailTagsStore({ store: guardDataStore(raw, { id: 'p1', name: 'Ana' }), person: { id: 'p1', name: 'Ana' }, now: () => clock });
    await store.open();
    const tag = await store.create({ account: 'a1', name: 'Clientes', color: 'neutral', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    const message = { id: 'm1', account: 'a1', threadKey: 't1', messageId: '<m1@example.com>', linked: true };
    assert.equal(await store.add(tag, [message], 'keywords'), 1);
    const added = (await store.pending('a1'))[0]!;
    clock = 2_000;
    await store.settle([{ id: added.id, ok: true }]);
    // The flags were asked for while the tag was still waiting: their answer cannot say it is gone.
    assert.equal(await store.reconcile(message, [], 1_500), 0);
    assert.equal((await store.forMessage('m1')).length, 1, 'the tag stays');
    // A read asked for after the write settled does say it, and the tag goes.
    clock = 3_000;
    assert.equal(await store.reconcile(message, [], 3_000), 1);
    assert.equal((await store.forMessage('m1')).length, 0);
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('mail tags: a keyword account keeps the tag in the account, and an outside one comes back', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  try {
    await h.inboxId();
    const tag = await h.service.createTag(h.accountId, 'Facturas 2026 ñ', 'accent');
    const row = (await h.service.mailInbox('all', h.accountId)).threads[0]!;
    assert.equal(row.tags, undefined, 'no tags before one is put on');
    await h.service.tagThreads([row.id], tag.id, true);
    await until(() => h.box('INBOX')[0]!.flags.includes(keywordOf('Facturas 2026 ñ')), 'the keyword in the account');
    const view = await h.service.mailInbox('all', h.accountId);
    assert.deepEqual(view.threads[0]!.tags?.map((t) => t.name), ['Facturas 2026 ñ']);
    assert.deepEqual((await h.service.mailThread(row.id))?.thread.tags?.map((t) => t.name), ['Facturas 2026 ñ']);
    assert.equal(await h.service.tagMode(h.accountId), 'keywords');
    assert.equal((await h.service.mailInbox('tag', h.accountId, 60, 0, undefined, tag.id)).threads.length, 1);
    assert.equal((await h.service.mailInbox('tag', h.accountId, 60, 0, undefined, 'otra')).threads.length, 0);

    // Another program puts the same keyword on the message: the pass brings the tag back.
    h.imap.setFlags('INBOX', h.box('INBOX')[0]!.uid, h.box('INBOX')[0]!.flags.filter((f) => f !== keywordOf('Facturas 2026 ñ')));
    await h.service.checkNowAccount(h.accountId);
    await until(async () => !(await h.service.mailInbox('all', h.accountId)).threads[0]?.tags?.length, 'the outside removal read back');
    h.imap.setFlags('INBOX', h.box('INBOX')[0]!.uid, [...h.box('INBOX')[0]!.flags, keywordOf('Facturas 2026 ñ')]);
    await h.service.checkNowAccount(h.accountId);
    await until(async () => (await h.service.mailInbox('all', h.accountId)).threads[0]?.tags?.length === 1, 'the outside keyword read back');

    // Removing the tag takes it off the message, never the message.
    await h.service.removeTag(tag.id);
    await until(() => !h.box('INBOX')[0]!.flags.includes(keywordOf('Facturas 2026 ñ')), 'the keyword taken off');
    assert.equal(h.box('INBOX').length, 1, 'the message is still there');
  } finally {
    await h.close();
  }
});

test('mail tags: a folder that keeps no keyword leaves the tag here, with its mode once', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\Seen'] } });
  try {
    await h.inboxId();
    const tag = await h.service.createTag(h.accountId, 'Clientes', 'neutral');
    const row = (await h.service.mailInbox('all', h.accountId)).threads[0]!;
    await h.service.tagThreads([row.id], tag.id, true);
    await until(async () => (await h.service.tagMode(h.accountId)) === 'local', 'the account is local for tags');
    assert.equal(h.box('INBOX')[0]!.flags.some((f) => f.startsWith('$Battuta_')), false);
    const view = await h.service.mailInbox('all', h.accountId);
    assert.deepEqual(view.threads[0]!.tags?.map((t) => t.name), ['Clientes']);
  } finally {
    await h.close();
  }
});

test('mail tags: two names that only differ in capitals do not collide', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  try {
    await h.inboxId();
    const one = await h.service.createTag(h.accountId, 'Trabajo', 'neutral');
    const two = await h.service.createTag(h.accountId, 'trabajo', 'accent');
    assert.notEqual(one.id, two.id);
    assert.notEqual(keywordOf('Trabajo'), keywordOf('trabajo'));
    assert.equal((await h.service.mailTags()).length, 2);
  } finally {
    await h.close();
  }
});

test('mail tags: Gmail keeps a label, hides its folder, and reads what is already there', async () => {
  const h = await setupMail({
    imap: {
      readOnly: false, gmail: true,
      mailboxes: ['INBOX', 'Clientes', 'Drafts', 'Trash'],
      specialUse: { Drafts: ['\\Drafts'], Trash: ['\\Trash'] },
    },
  });
  try {
    await h.inboxId();
    // Creating the common tag writes nothing in the account: its row and Gmail label are born on use.
    const tag = await h.service.createTag(h.accountId, 'Clientes', 'green');
    await h.service.checkNowAccount(h.accountId);
    assert.ok((await h.service.mailInbox('all', h.accountId)).folders.some((f) => f.name === 'Clientes'), 'the folder stays until the tag is used');
    assert.equal((await h.tags.list(h.accountId)).length, 0, 'no account row before the first use');

    const row = (await h.service.mailInbox('all', h.accountId)).threads[0]!;
    await h.service.tagThreads([row.id], tag.id, true);
    await until(() => h.box('INBOX')[0]!.labels?.includes('Clientes') === true, 'the Gmail label written');
    await h.service.checkNowAccount(h.accountId);
    await until(async () => !(await h.service.mailInbox('all', h.accountId)).folders.some((f) => f.name === 'Clientes'), 'the tag folder out of the tree');
    assert.equal(await h.service.tagMode(h.accountId), 'gmail');

    // A label that another program puts on the message is read, because the tag is known.
    const other = await h.service.createTag(h.accountId, 'Facturas', 'accent');
    await h.service.tagThreads([row.id], other.id, true);
    await until(() => h.box('INBOX')[0]!.labels?.includes('Facturas') === true, 'the second Gmail label written');
    // Another program takes it off, then puts it back: the pass reads the known label both ways.
    h.imap.setLabels('INBOX', h.box('INBOX')[0]!.uid, (h.box('INBOX')[0]!.labels ?? []).filter((l) => l !== 'Facturas'));
    await h.service.checkNowAccount(h.accountId);
    await until(async () => !(await h.service.mailInbox('all', h.accountId)).threads[0]?.tags?.some((t) => t.name === 'Facturas'), 'the Gmail label removed outside');
    h.imap.setLabels('INBOX', h.box('INBOX')[0]!.uid, [...(h.box('INBOX')[0]!.labels ?? []), 'Facturas', '\\Inbox']);
    await h.service.checkNowAccount(h.accountId);
    await until(async () => (await h.service.mailInbox('all', h.accountId)).threads[0]?.tags?.some((t) => t.name === 'Facturas') === true, 'the Gmail label read back');
  } finally {
    await h.close();
  }
});

test('mail tags: a tag hides its own folder, not a nested one of the same name', async () => {
  const h = await setupMail({
    imap: {
      readOnly: false, gmail: true,
      mailboxes: ['INBOX', 'Clientes', 'Proyectos/Clientes', 'Drafts', 'Trash'],
      specialUse: { Drafts: ['\\Drafts'], Trash: ['\\Trash'] },
    },
  });
  try {
    await h.inboxId();
    const tag = await h.service.createTag(h.accountId, 'Clientes', 'green');
    const row = (await h.service.mailInbox('all', h.accountId)).threads[0]!;
    await h.service.tagThreads([row.id], tag.id, true);
    await until(() => h.box('INBOX')[0]!.labels?.includes('Clientes') === true, 'the Gmail label written');
    await h.service.checkNowAccount(h.accountId);
    await until(async () => {
      const names = (await h.service.mailInbox('all', h.accountId)).folders.map((one) => one.name);
      return names.includes('Proyectos/Clientes') && !names.includes('Clientes');
    }, 'the label’s folder out of the tree, the nested one in it');
  } finally {
    await h.close();
  }
});

test('mail tags: a Gmail label with an accent or a space goes and comes as Gmail writes it', async () => {
  const h = await setupMail({ imap: { readOnly: false, gmail: true } });
  try {
    await h.inboxId();
    const accented = await h.service.createTag(h.accountId, 'Facturación', 'accent');
    const spaced = await h.service.createTag(h.accountId, 'Mis cosas', 'neutral');
    const row = (await h.service.mailInbox('all', h.accountId)).threads[0]!;
    await h.service.tagThreads([row.id], accented.id, true);
    await h.service.tagThreads([row.id], spaced.id, true);
    await until(
      () => h.box('INBOX')[0]!.labels?.includes('Facturación') === true && h.box('INBOX')[0]!.labels?.includes('Mis cosas') === true,
      'both labels written',
    );
    const stores = h.imap.lines.filter((line) => /STORE .*X-GM-LABELS/.test(line));
    assert.ok(stores.some((line) => line.includes('"Facturaci&APM-n"')), 'the accent on the wire in modified UTF-7');
    assert.ok(stores.some((line) => line.includes('"Mis cosas"')), 'the space in quotes, as Gmail writes it');
    assert.deepEqual((await h.service.mailInbox('all', h.accountId)).threads[0]?.tags?.map((one) => one.name).sort(), ['Facturación', 'Mis cosas']);
    // Another program takes both off: the pass reads the same encoding and the quotes, and they go.
    h.imap.setLabels('INBOX', h.box('INBOX')[0]!.uid, []);
    await h.service.checkNowAccount(h.accountId);
    await until(async () => ((await h.service.mailInbox('all', h.accountId)).threads[0]?.tags?.length ?? 0) === 0, 'both labels read back');
  } finally {
    await h.close();
  }
});

test('mail tags: a tag waiting across a restart goes to the account when it starts', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  try {
    const id = await h.inboxId();
    const tag = await h.tags.create({ account: h.accountId, name: 'Clientes', color: 'neutral', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    await h.tags.add(tag, [{ id, account: h.accountId, threadKey: 't1', messageId: '<m1@example.com>', linked: true }], null);
    assert.equal((await h.tags.pending(h.accountId)).length, 1);
    await h.restart();
    await until(() => h.box('INBOX')[0]!.flags.includes(keywordOf('Clientes')), 'the tag sent after the restart');
  } finally {
    await h.close();
  }
});

test('mail tags: a new epoch or an edit asks the mode again, and what lived here waits once', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  try {
    const store = new MailTagsStore({ store: guardDataStore(raw, { id: 'p1', name: 'Ana' }), person: { id: 'p1', name: 'Ana' } });
    await store.open();
    const tag = await store.create({ account: 'a1', name: 'Clientes', color: 'neutral', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    await store.add(tag, [{ id: 'm1', account: 'a1', threadKey: 't1', messageId: '<m1@example.com>', linked: true }], 'local');
    await store.saveState('a1', { mode: 'local', folder: 'INBOX', uidValidity: 1 });
    assert.equal((await store.state('a1'))?.mode, 'local');
    await store.forgetMode('a1');
    assert.equal(await store.state('a1'), null);
    assert.equal((await store.pendingMessages(['m1'])).has('m1'), true);
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});

test('mail tags: the cap never trims a message with a tag still waiting', async () => {
  const h = await setupMail({ imap: { readOnly: false, permanentFlags: ['\\*'] } });
  try {
    const id = await h.inboxId();
    const tag = await h.tags.create({ account: h.accountId, name: 'Clientes', color: 'neutral', keyword: keywordOf('Clientes'), remote: 'Clientes' });
    await h.tags.add(tag, [{ id, account: h.accountId, threadKey: 't1', messageId: '<m1@example.com>', linked: true }], null);
    assert.equal((await h.tags.pendingMessages([id])).has(id), true);
    await h.store.trimFolder(h.accountId, 'INBOX', 0);
    assert.ok((await h.store.list(h.accountId, { limit: 10 })).some((r) => r.id === id), 'the message with the pending tag stays');
  } finally {
    await h.close();
  }
});

test('mail tags: a hundred tags are all there, and none without a reader', async () => {
  const h = await setupMail();
  try {
    await h.inboxId();
    assert.deepEqual((await h.service.mailTags()).length, 0);
    for (let n = 0; n < 100; n++) await h.service.createTag(h.accountId, `Etiqueta ${String(n + 1).padStart(2, '0')}`, 'neutral');
    const view = await h.service.mailInbox('all', h.accountId);
    assert.equal(view.tags?.length, 100);
  } finally {
    await h.close();
  }
});
