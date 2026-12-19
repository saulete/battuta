import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MAIL_MARKS_SPACE } from '../src/core/mail/store/specs.ts';
import { STORE_BATCH_OPS_MAX } from '../src/shared/data-store.ts';
import { tempDir } from './helpers.ts';

/**
 * Marks written by a version before the summary fields and the inbox split are filled once, when the
 * inbox is first read. A mailbox with more of them than one store batch takes must fill them all,
 * never fail the inbox on every read.
 */
const message = (n: number): MailStoredMessage => ({
  account: 'a1', folder: 'INBOX', uid: n, uidValidity: 1, messageId: `<m${n}@example.com>`,
  inReplyTo: null, references: null, date: 1_000 + n, receivedAt: 1_000 + n,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
  subject: `Asunto ${n}`, snippet: `Línea ${n}`, text: `Cuerpo ${n}`,
  html: null, attachments: [], hasAttachments: false, size: 10,
  notified: true, category: 'normal', classify: 'done',
});

test('more old marks than one store batch: the inbox fills them all and reads', async () => {
  const { dir, cleanup } = await tempDir();
  const raw = new SqliteDataStore({ file: join(dir, 'store.sqlite'), idleMs: 5_000 });
  try {
    const person = { id: 'p1', name: 'Ana' };
    const dataStore = guardDataStore(raw, person);
    const ctx = { person, actor: { kind: 'app' as const, id: 'mail' } };
    const count = STORE_BATCH_OPS_MAX * 2 + 30;
    const messages = Array.from({ length: count }, (_, i) => message(i + 1));
    const before = new MailStore({ store: dataStore, person });
    await before.open();
    for (let at = 0; at < count; at += 25) await before.writeBatch('a1', 'INBOX', messages.slice(at, at + 25), { uidValidity: 1, lastUid: at + 25, baselineAt: 1, lastSyncAt: 1 });
    // As an older version left them: no summary fields, no inbox flag.
    const marks = await dataStore.find(ctx, MAIL_MARKS_SPACE, { limit: count });
    assert.equal(marks.length, count);
    for (let at = 0; at < count; at += STORE_BATCH_OPS_MAX) {
      await dataStore.batch(ctx, marks.slice(at, at + STORE_BATCH_OPS_MAX).map((m) => ({ op: 'update' as const, space: MAIL_MARKS_SPACE, id: m.id, data: { receivedAt: null, inbox: null } })));
    }

    const after = new MailStore({ store: dataStore, person });
    await after.open();
    const inbox = await after.inboxMarks('all', 'a1', count);
    assert.equal(inbox.length, count);
    assert.ok(inbox.every((m) => Number(m.data.receivedAt) > 1_000 && m.data.inbox === true));
  } finally {
    await raw.close().catch(() => {});
    await cleanup();
  }
});
