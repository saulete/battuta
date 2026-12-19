import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { copyFile } from 'node:fs/promises';
import { guardDataStore } from '../src/core/data-store.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { MailStore } from '../src/core/mail/store.ts';
import { MAIL_MARKS_SPEC } from '../src/core/mail/store/specs.ts';
import { MailActionRefused } from '../src/core/mail/action-list/index.ts';
import { MailFiltersSchema } from '../src/core/mail/filters/specs.ts';
import { MAIL_FILTERS_PER_PASS } from '../src/core/mail/filters/index.ts';
import type { MailFilterActionView, MailFilterDraftView } from '../src/shared/mail.ts';
import { setupRelocate, raw, type RelocateSetup } from './support/mail-relocate.ts';
import { until } from './until.ts';

/**
 * The person's filters and the one list of actions (mail-filters.test.ts): each action with the
 * writable fake server and its undo, the order of two filters, a folder that is gone, the trash
 * brake, a burst of three passes, the mail that arrived while Battuta was off, a restore, and the
 * two people.
 */

const draft = (o: Partial<MailFilterDraftView> = {}): MailFilterDraftView => ({
  name: o.name ?? 'De Bea',
  condition: o.condition ?? { from: 'bea' },
  actions: o.actions ?? [{ kind: 'read' }],
});

/**
 * A seed message read before the filter: the account keeps its first-window state, so the mail that
 * comes later is new mail. Its sender and subject match no filter here, and its row is older than
 * every filter, so it is never filtered.
 */
const SEED = 'Message-ID: <seed@example.com>\r\nFrom: Zed <zed@example.com>\r\nTo: ana@example.com\r\nSubject: Semilla\r\nDate: Mon, 7 Dec 2026 09:00:00 +0000\r\n\r\nHola.\r\n';

/** The account already read one message: the filter is created before the mail it will see. */
async function empty(o: Omit<Parameters<typeof setupRelocate>[0], 'expect' | 'add'> = {}): Promise<RelocateSetup> {
  return await setupRelocate({ ...o, add: (imap) => imap.add('INBOX', SEED), expect: 1 });
}

/** One new message in the inbox, read by Battuta: its row is saved after the filter. */
async function arrive(s: RelocateSetup, n: number | string, subject?: string): Promise<string> {
  s.imap.add('INBOX', raw(n, subject));
  // A forced pass reads it now: waiting for the watcher's IDLE made these tests depend on the speed
  // of the machine (CONTRIBUTING, «Tests that do not depend on the machine»).
  await s.service.checkNowAccount(s.account).catch(() => {});
  await until(async () => (await s.store.list(s.account, { limit: 20 })).some((r) => String(r.data.messageId ?? '') === `<r${n}@example.com>`), `message ${n} read`);
  return (await s.store.list(s.account, { limit: 20 })).find((r) => String(r.data.messageId ?? '') === `<r${n}@example.com>`)!.id;
}

/** The last message added to the fake inbox: the new one, after the seed. */
const messageOf = (s: RelocateSetup): { flags: string[]; labels?: string[] } => s.imap.mailboxes.get('INBOX')!.messages.at(-1)!;

test('a filter labels with a keyword, and «Deshacer» takes it off', async () => {
  const s = await empty();
  try {
    const tag = await s.service.createTag(s.account, 'Facturas', 'accent');
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'label', tag: tag.id }] }), true);
    const id = await arrive(s, 1);
    // The pass runs at the start of the classification, so it may have acted before this line; what
    // matters is that it acted, not where the call was.
    await s.service.filtersApi.run();
    await until(() => messageOf(s).flags.some((f) => /^\$battuta_/i.test(f)), 'the keyword in the account');
    const row = await until(async () => {
      const view = await s.service.mailInbox('all', s.account);
      return view.threads.find((t) => t.id === id && t.tags?.length === 1);
    }, 'the tag on the row');
    assert.deepEqual(row.tags?.map((t) => t.name), ['Facturas']);
    assert.ok(row.filter, 'the row says a filter touched it');
    assert.equal(row.filter!.actions[0]!.kind, 'label');
    await s.service.filtersApi.undo(id);
    await until(() => !messageOf(s).flags.some((f) => /^\$battuta_/i.test(f)), 'the keyword off');
    const undone = await until(async () => {
      const view = await s.service.mailInbox('all', s.account);
      const one = view.threads.find((t) => t.id === id);
      return one && (one.tags?.length ?? 0) === 0 && !one.filter ? one : undefined;
    }, 'the tag and the line off after the undo');
    assert.equal(undone.tags?.length ?? 0, 0);
    assert.equal(undone.filter, undefined, 'the line is gone after the undo');
  } finally { await s.close(); }
});

test('a filter labels with a Gmail label', async () => {
  const s = await empty({ imap: { gmail: true } });
  try {
    const tag = await s.service.createTag(s.account, 'Facturas', 'accent');
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'label', tag: tag.id }] }), true);
    await arrive(s, 1);
    await s.service.filtersApi.run();
    await until(() => messageOf(s).labels?.includes('Facturas') === true, 'the Gmail label');
  } finally { await s.close(); }
});

test('a filter moves, archives and trashes one copy; each «Deshacer» brings it back', async () => {
  for (const action of [{ kind: 'move', folder: 'Clientes' }, { kind: 'archive' }, { kind: 'trash' }] as MailFilterActionView[]) {
    const s = await empty();
    try {
      await s.service.filtersApi.save(draft({ actions: [action] }), true);
      const id = await arrive(s, 1);
      await s.service.filtersApi.run();
      const folder = action.kind === 'move' ? 'Clientes' : action.kind === 'archive' ? 'Archive' : 'Trash';
      await until(() => (s.imap.mailboxes.get(folder)?.messages.length ?? 0) === 1, `one copy in ${folder}`);
      assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1, 'the seed stays');
      assert.ok(!s.imap.mailboxes.get('INBOX')!.messages.some((m) => /<r1@/.test(m.raw)), 'the new one left');
      const row = (await s.rows(folder))[0]!;
      assert.equal((await s.service.mailThread(row.id))?.thread.filter?.actions[0]?.kind, action.kind);
      await s.service.filtersApi.undo(row.id);
      await until(() => s.imap.mailboxes.get('INBOX')!.messages.length === 2, 'back in the inbox');
      assert.equal(s.imap.mailboxes.get(folder)!.messages.length, 0);
      assert.ok(id, 'the message had a row');
    } finally { await s.close(); }
  }
});

test('a filter marks read and star; «Deshacer» puts them back', async () => {
  const s = await empty();
  try {
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'read' }, { kind: 'star' }] }), true);
    const id = await arrive(s, 1);
    await s.service.filtersApi.run();
    await until(() => messageOf(s).flags.includes('\\Seen') && messageOf(s).flags.includes('\\Flagged'), 'read and starred in the account');
    const row = (await s.rows('INBOX'))[0]!;
    assert.equal(row.id, id);
    await s.service.filtersApi.undo(id);
    await until(() => !messageOf(s).flags.includes('\\Seen') && !messageOf(s).flags.includes('\\Flagged'), 'unread and unstarred');
  } finally { await s.close(); }
});

test('two filters on one message: the tags add up and the first move wins', async () => {
  const s = await empty();
  try {
    const one = await s.service.createTag(s.account, 'Uno', 'accent');
    const two = await s.service.createTag(s.account, 'Dos', 'green');
    await s.service.filtersApi.save({ name: 'A', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: one.id }, { kind: 'move', folder: 'Clientes' }] }, true);
    await s.service.filtersApi.save({ name: 'B', condition: { subject: 'Asunto' }, actions: [{ kind: 'label', tag: two.id }, { kind: 'move', folder: 'Archive' }] }, true);
    await arrive(s, 1);
    await s.service.filtersApi.run();
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) === 1, 'the first move won');
    assert.equal(s.imap.mailboxes.get('Archive')!.messages.length, 0);
    const target = (await s.rows('Clientes'))[0]!;
    await until(async () => {
      const record = String((await s.store.mark(target.id))?.data.filterActions ?? '');
      return record.includes(one.id) && record.includes(two.id);
    }, 'both tags in what the filter did');
    // The move's row has no UID until a pass reads the target folder; the tags follow it then.
    await s.service.checkNowAccount(s.account).catch(() => {});
    await until(() => {
      const msg = s.imap.mailboxes.get('Clientes')!.messages[0];
      return !!msg && msg.flags.filter((f) => /^\$battuta_/i.test(f)).length === 2;
    }, 'both keywords in the account');
    const view = await s.service.mailInbox('folder', s.account, 10, 0, 'Clientes');
    assert.equal(view.threads[0]?.filter?.name, 'A');
  } finally { await s.close(); }
});

test('a filter whose folder is gone does nothing and warns once', async () => {
  const s = await empty();
  try {
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'move', folder: 'Clientes' }] }), true);
    s.imap.mailboxes.delete('Clientes');
    await s.service.checkNowAccount(s.account);
    await until(async () => !(await s.store.folders(s.account)).some((f) => f.name === 'Clientes'), 'the catalogue forgot the folder');
    s.events.length = 0;
    const id = await arrive(s, 1);
    const run = await s.service.filtersApi.run();
    assert.equal(run.acted, 0);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 2, 'the seed and the new one');
    const warnings = s.events.filter((e) => e.type === 'mail-filter-warning');
    assert.equal(warnings.length, 1);
    assert.equal((warnings[0]!.data as { reason: string }).reason, 'folder');
    const row = (await s.rows('INBOX')).find((r) => r.id === id)!;
    assert.ok(row, 'the message is still there');
    assert.equal(await s.service.filtersApi.run().then((r) => r.warnings), 0, 'the second pass does not warn again');
    assert.equal((await s.service.filtersApi.list())[0]?.warning, 'folder');
  } finally { await s.close(); }
});

test('a filter does not fire on what another filter moves: one pass, then no candidates', async () => {
  const s = await empty();
  try {
    const tag = await s.service.createTag(s.account, 'Segundo', 'neutral');
    await s.service.filtersApi.save({ name: 'Mueve', condition: { from: 'bea' }, actions: [{ kind: 'move', folder: 'Clientes' }] }, true);
    await s.service.filtersApi.save({ name: 'Etiqueta', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: tag.id }] }, true);
    await arrive(s, 1);
    // The move and the label are one pass, wherever it starts; afterwards there is nothing left.
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) === 1, 'moved once');
    await s.service.filtersApi.run();
    const second = await s.service.filtersApi.run();
    assert.equal(second.acted, 0);
    assert.equal(second.considered, 0);
    const view = await s.service.mailInbox('folder', s.account, 10, 0, 'Clientes');
    assert.deepEqual(view.threads[0]?.tags?.map((t) => t.name), ['Segundo']);
  } finally { await s.close(); }
});

test('a burst of three passes: fifty per pass, and the rest wait', async () => {
  const s = await empty();
  const total = MAIL_FILTERS_PER_PASS * 3;
  const rule = { name: 'Todo', condition: { subject: 'Asunto' }, actions: [{ kind: 'move' as const, folder: 'Clientes' }] };
  try {
    // Saved off while the burst is read: the sync's classification must not drain the passes
    // before this test looks at one.
    const saved = await s.service.filtersApi.save({ ...rule, enabled: false }, true);
    for (let n = 1; n <= total; n++) s.imap.add('INBOX', raw(n));
    await s.service.checkNowAccount(s.account).catch(() => {});
    await until(async () => (await s.store.count(s.account)) >= total + 1, `the ${total} read`, 110_000);
    await s.service.classifyNow();
    const inbox = await s.store.list(s.account, { folder: 'INBOX', limit: total + 1 });
    await s.store.setNotified(inbox.map((r) => r.id), false);
    // Every pass is counted, the test's and Battuta's own: once the filter is on, the classification
    // runs passes by itself (before its notices, and again while more wait), so which one comes first
    // depends on the machine. What must hold is the same for all of them.
    const api = s.service.filtersApi;
    const passes: { considered: number; moved: number; more: boolean }[] = [];
    const run = api.run.bind(api);
    api.run = async () => { const r = await run(); passes.push(r); return r; };
    await api.save({ ...rule, enabled: true }, true, saved.id);
    // With the filter on and mail still waiting, the check answers: the filter does not hold the sync.
    await s.service.checkNowAccount(s.account);
    // Until a pass finds nothing left: the queue drained, whatever each pass did.
    await until(async () => { const r = await api.run(); return !r.more && r.considered === 0; }, 'the filter queue drained, pass by pass', 60_000);
    assert.equal(passes.reduce((n, p) => n + p.moved, 0), total, `the ${total} moved by the passes (${passes.map((p) => p.moved).join(', ')})`);
    for (const p of passes) assert.ok(p.considered <= MAIL_FILTERS_PER_PASS && p.moved <= MAIL_FILTERS_PER_PASS, `one pass moves at most fifty (${p.moved})`);
    assert.ok(passes.filter((p) => p.moved > 0).length >= 3, `fifty per pass, not the ${total} at once (${passes.map((p) => p.moved).join(', ')})`);
    assert.ok(passes.some((p) => p.more), 'the rest wait for the next pass');
    // The moves go out through the account's writer and reach the server a moment later: the first
    // pass's are there (the rest follow the same way, and the passes' own counts said how many).
    const firstMoved = passes.find((p) => p.moved > 0)!.moved;
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) >= firstMoved, 'the first pass\'s moves in the account');
  } finally { await s.close(); }
});

test('mail that arrived while Battuta was off is filtered, even with an old sender date', async () => {
  const s = await empty();
  try {
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'move', folder: 'Clientes' }] }), true);
    await s.service.stop();
    s.imap.add('INBOX', raw(7, 'Vieja').replace('Date: Mon, 7 Dec 2026', 'Date: Mon, 7 Dec 2020'));
    await s.service.start();
    await s.service.checkNowAccount(s.account).catch(() => {});
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) === 1, 'the mail from while it was off filtered');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1, 'the seed stays');
  } finally { await s.close(); }
});

test('a read filter never announces: no notice, and the row is marked as notified', async () => {
  const s = await empty();
  try {
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'read' }] }), true);
    s.events.length = 0;
    const id = await arrive(s, 1);
    await until(async () => Number((await s.store.mark(id))?.data.filterAt ?? 0) > 0, 'the filter ran');
    await until(async () => (await s.store.message(id))?.data.notified === true, 'the row is treated');
    assert.equal(s.events.filter((e) => e.type === 'mail-notices').length, 0);
  } finally { await s.close(); }
});

test('a write in the account that fails does not stop the notice, and it retries three passes then warns', async () => {
  const s = await empty();
  try {
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'move', folder: 'Clientes' }] }), true);
    await s.service.setAccountNotices(s.account, 'all');
    s.events.length = 0;
    s.imapOptions.refuse = (command) => /^UID MOVE/i.test(command);
    const id = await arrive(s, 1);
    await s.service.classifyNow();
    await until(async () => Number((await s.store.mark(id))?.data.filterTries ?? 0) === 1, 'the first try');
    await until(() => s.events.some((e) => e.type === 'mail-notices'), 'the notice went out anyway');
    await s.service.filtersApi.run();
    await s.service.filtersApi.run();
    await until(async () => Number((await s.store.mark(id))?.data.filterTries ?? 0) === 3, 'three tries');
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 2, 'the seed and the new one');
    assert.ok(s.events.some((e) => e.type === 'mail-filter-warning' && (e.data as { reason: string }).reason === 'failed'));
    assert.equal(await s.service.filtersApi.run().then((r) => r.considered), 0, 'it does not try a fourth time');
  } finally { await s.close(); }
});

test('a filter runs without waiting for the model', async () => {
  const s = await empty();
  try {
    await s.service.filtersApi.save(draft({ actions: [{ kind: 'move', folder: 'Clientes' }] }), true);
    const id = await arrive(s, 1);
    await s.store.mark(id, { classify: 'pending' });
    await s.service.filtersApi.run();
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) === 1, 'filtered while the model still waits');
  } finally { await s.close(); }
});

test('«Probar» says how many of the newest 50 it would touch, and a trash filter asks first', async () => {
  const s = await setupRelocate({
    add: (imap) => { for (let n = 1; n <= 5; n++) imap.add('INBOX', raw(n)); },
    expect: 5,
  });
  try {
    const result = await s.service.filtersApi.test(draft({ actions: [{ kind: 'trash' }] }));
    assert.deepEqual(result, { affected: 5, of: 50 });
    await assert.rejects(
      () => s.service.filtersApi.save(draft({ actions: [{ kind: 'trash' }] }), false),
      (e: unknown) => e instanceof MailActionRefused && e.code === 'confirm',
    );
    const saved = await s.service.filtersApi.save(draft({ actions: [{ kind: 'trash' }] }), true);
    assert.equal(saved.warning, null);
    assert.equal((await s.service.filtersApi.list()).length, 1);
  } finally { await s.close(); }
});

test('the trash asks only when the save leaves one on that was not, never to turn it off', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1)), expect: 1 });
  try {
    const trash = draft({ actions: [{ kind: 'trash' }] });
    const saved = await s.service.filtersApi.save(trash, true);
    // Saving it again as it is: the trash was already on, so it does not ask.
    const again = await s.service.filtersApi.save(trash, false, saved.id);
    assert.equal(again.enabled, true);
    // Turning it off never asks.
    const off = await s.service.filtersApi.save({ ...trash, enabled: false }, false, saved.id);
    assert.equal(off.enabled, false);
    // Turning it back on does: the person is choosing to send mail to the trash again.
    await assert.rejects(
      () => s.service.filtersApi.save({ ...trash, enabled: true }, false, saved.id),
      (e: unknown) => e instanceof MailActionRefused && e.code === 'confirm',
    );
    const on = await s.service.filtersApi.save({ ...trash, enabled: true }, true, saved.id);
    assert.equal(on.enabled, true);
  } finally { await s.close(); }
});

test('the trash brake counts the filter that trashed, not the first one that matched', async () => {
  const s = await empty();
  try {
    const tag = await s.service.createTag(s.account, 'Uno', 'accent');
    const label = await s.service.filtersApi.save({ name: 'Etiqueta', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: tag.id }] }, true);
    const trash = await s.service.filtersApi.save({ name: 'Papelera', condition: { subject: 'Asunto' }, actions: [{ kind: 'trash' }] }, true);
    await arrive(s, 1);
    await s.service.filtersApi.run();
    await until(() => (s.imap.mailboxes.get('Trash')?.messages.length ?? 0) === 1, 'trashed');
    const row = (await s.rows('Trash'))[0]!;
    const mark = (await s.store.mark(row.id))!;
    assert.equal(mark.data.filterId, label.id, 'the line says the first that matched');
    assert.equal(mark.data.trashFilterId, trash.id, 'the brake counts the one that trashed');
    assert.equal(await s.store.filterTrashCount(trash.id, 0), 1);
    assert.equal(await s.store.filterTrashCount(label.id, 0), 0);
    assert.deepEqual((await s.service.mailInbox('folder', s.account, 10, 0, 'Trash')).threads[0]?.tags?.map((t) => t.name), ['Uno']);
  } finally { await s.close(); }
});

test('a condition beside the account, and Recibidos never a destination', async () => {
  const s = await empty();
  try {
    await assert.rejects(
      () => s.service.filtersApi.save({ name: 'Solo cuenta', condition: { account: s.account }, actions: [{ kind: 'read' }] }, true),
      (e: unknown) => e instanceof MailActionRefused,
    );
    const moved = draft({ actions: [{ kind: 'move', folder: 'INBOX' }] });
    await assert.rejects(
      () => s.service.filtersApi.save(moved, true),
      (e: unknown) => e instanceof MailActionRefused && e.code === 'inbox-folder',
    );
  } finally { await s.close(); }
  const sent = await empty({
    imap: {
      mailboxes: ['INBOX', 'Archive', 'Trash', 'Clientes', 'Sent'],
      specialUse: { Archive: ['\\Archive'], Trash: ['\\Trash'], Sent: ['\\Sent'] },
    },
  });
  try {
    await assert.rejects(
      () => sent.service.filtersApi.save(draft({ actions: [{ kind: 'move', folder: 'Sent' }] }), true),
      (e: unknown) => e instanceof MailActionRefused && e.code === 'unsupported',
    );
  } finally { await sent.close(); }
});

test('a hundred filters is the cap, with zod', () => {
  const one = {
    id: 'f1', name: 'Uno', enabled: true, condition: { from: 'bea' }, actions: [{ kind: 'read' as const }],
    createdAt: 1, lastRunAt: 0, lastRunCount: 0, warnedAt: 0, warnedFor: null,
  };
  assert.equal(MailFiltersSchema.safeParse(Array.from({ length: 100 }, (_, i) => ({ ...one, id: `f${i}` }))).success, true);
  assert.equal(MailFiltersSchema.safeParse(Array.from({ length: 101 }, (_, i) => ({ ...one, id: `f${i}` }))).success, false);
});

test('the trash brake: fifty, then the filter turns off until the person turns it on', async () => {
  const s = await empty();
  try {
    const saved = await s.service.filtersApi.save(draft({ actions: [{ kind: 'trash' }] }), true);
    s.events.length = 0;
    for (let n = 1; n <= 51; n++) s.imap.add('INBOX', raw(n));
    await s.service.checkNowAccount(s.account).catch(() => {});
    await until(async () => (await s.store.count(s.account)) >= 52, 'the 51 read');
    await s.service.filtersApi.run();
    await s.service.filtersApi.run();
    assert.equal(s.imap.mailboxes.get('Trash')!.messages.length, 50);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 2, 'the seed and the fifty-first');
    const warnings = s.events.filter((e) => e.type === 'mail-filter-warning');
    assert.equal(warnings.length, 1);
    assert.equal((warnings[0]!.data as { reason: string }).reason, 'trash');
    const list = await s.service.filtersApi.list();
    assert.equal(list[0]?.warning, 'trash');
    assert.equal(list[0]?.enabled, false, 'the brake leaves it off');
    // Turning it on inside the same hour does not pass the brake: the next message that reaches it
    // pauses it again, on its own.
    const on = await s.service.filtersApi.save(draft({ actions: [{ kind: 'trash' }] }), true, saved.id);
    assert.equal(on.enabled, true);
    await arrive(s, 60);
    const run = await s.service.filtersApi.run();
    assert.equal(run.acted, 0);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 3, 'the fifty-first and the new one are still there');
    const paused = (await s.service.filtersApi.list())[0]!;
    assert.equal(paused.enabled, false);
    assert.equal(paused.warning, 'trash');
  } finally { await s.close(); }
});

test('the last pass is on the filter, and a restore does not filter what was filtered again', async () => {
  const s = await empty();
  try {
    const saved = await s.service.filtersApi.save(draft({ actions: [{ kind: 'move', folder: 'Clientes' }, { kind: 'star' }] }), true);
    await arrive(s, 1);
    await s.service.filtersApi.run();
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) === 1, 'moved');
    const view = (await s.service.filtersApi.list()).find((f) => f.id === saved.id)!;
    assert.ok(view.lastRunAt > 0);
    assert.equal(view.lastRunCount, 1);
    const filtered = (await s.rows('Clientes'))[0]!;
    // `mail.marks` is not rebuilt on a restore: the copy keeps what a filter did, as the rows do.
    assert.equal(MAIL_MARKS_SPEC.rebuild, undefined);
    await s.service.stop();
    await s.flush();
    const copy = join(s.dir, 'copy.sqlite');
    await copyFile(s.dataFile, copy);
    const rawStore = new SqliteDataStore({ file: copy, idleMs: 5_000 });
    try {
      const data = guardDataStore(rawStore, { id: 'p1', name: 'Ana' });
      const store = new MailStore({ store: data, person: { id: 'p1', name: 'Ana' } });
      await store.open();
      const mark = await store.mark(filtered.id);
      assert.ok(Number(mark?.data.filterAt ?? 0) > 0, 'the copy keeps what was filtered');
      const candidates = await store.filterCandidates(0, 50);
      assert.equal(candidates.some((c) => c.message.id === filtered.id), false, 'the restored mark is not a candidate again');
    } finally { await rawStore.close(); }
  } finally { await s.close(); }
});

test('two people: one’s filter is not the other’s, and it never acts on the other’s mail', async () => {
  const ana = await empty({ principal: 'p1' });
  const luis = await empty({ principal: 'p2' });
  try {
    await ana.service.filtersApi.save({ name: 'De Bea', condition: { from: 'bea' }, actions: [{ kind: 'move', folder: 'Clientes' }] }, true);
    assert.equal((await ana.service.filtersApi.list()).length, 1);
    assert.equal((await luis.service.filtersApi.list()).length, 0);
    await arrive(luis, 1);
    const run = await luis.service.filtersApi.run();
    assert.equal(run.acted, 0);
    assert.equal(luis.imap.mailboxes.get('INBOX')!.messages.length, 2);
    assert.equal(luis.imap.mailboxes.get('Clientes')!.messages.length, 0);
  } finally { await ana.close(); await luis.close(); }
});
