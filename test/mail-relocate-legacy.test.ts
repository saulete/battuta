import assert from 'node:assert/strict';
import test from 'node:test';
import { nothingDeletedForGood, raw, setupRelocate, type RelocateSetup } from './support/mail-relocate.ts';
import { until } from './until.ts';

/**
 * The marks earlier versions kept only in Battuta («Archivado», «Descartado»): nothing moves by
 * itself; «Dejarlos así» keeps them as they were and is remembered; «Moverlos» moves them in the
 * account, archived to the Archive and discarded to the Trash, and a restart halfway neither moves
 * one twice nor loses one. Also: a draft follows the message it answers, and each person's moves
 * and answers are their own.
 */

const three = (imap: Parameters<NonNullable<Parameters<typeof setupRelocate>[0]['add']>>[0]): void => {
  for (const n of [1, 2, 3]) imap.add('INBOX', raw(n));
};

/** The rows of r1 (archived) and r2 (discarded) by an earlier version, only in Battuta. */
async function oldMarks(s: RelocateSetup): Promise<{ archived: string; discarded: string; other: string }> {
  const rows = await s.rows('INBOX');
  const of = (n: number): string => rows.find((r) => r.messageId === `<r${n}@example.com>`)!.id;
  await s.store.mark(of(1), { archived: true });
  await s.store.mark(of(2), { discarded: true });
  return { archived: of(1), discarded: of(2), other: of(3) };
}

const moves = (s: RelocateSetup): string[] => s.imap.lines.filter((l) => /^UID (MOVE|COPY)/i.test(l));

test('«Dejarlos así» keeps the old marks as they were, and the answer is remembered; «Mover ahora» moves them later', async () => {
  const s = await setupRelocate({ add: three, expect: 3 });
  try {
    const ids = await oldMarks(s);
    assert.deepEqual(await s.service.legacyMarks(), { archived: 1, discarded: 1, answer: null, moving: false });
    assert.equal(moves(s).length, 0, 'nothing moves by itself');
    const kept = await s.service.answerLegacy('keep');
    assert.deepEqual([kept.answer, kept.archived, kept.discarded], ['keep', 1, 1]);
    assert.equal((await s.store.mark(ids.archived))!.data.archived, true);
    assert.equal((await s.store.mark(ids.discarded))!.data.discarded, true);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 3);
    await s.restart();
    assert.equal((await s.service.legacyMarks()).answer, 'keep', 'the answer survives a restart');
    assert.equal(moves(s).length, 0);

    // «Mover ahora» from the column's entry.
    await s.service.answerLegacy('move');
    await until(async () => { const v = await s.service.legacyMarks(); return v.archived + v.discarded === 0 && !v.moving; }, 'the old marks moved');
    assert.ok(s.imap.mailboxes.get('Archive')!.messages.some((m) => m.raw.includes('<r1@')));
    assert.ok(s.imap.mailboxes.get('Trash')!.messages.some((m) => m.raw.includes('<r2@')));
  } finally { await s.close(); }
});

test('«Moverlos»: archived to the Archive, discarded to the Trash, each mark ends with its move; the rest is untouched', async () => {
  const s = await setupRelocate({ add: three, expect: 3 });
  try {
    const ids = await oldMarks(s);
    await s.service.answerLegacy('move');
    await until(async () => { const v = await s.service.legacyMarks(); return v.archived + v.discarded === 0 && !v.moving; }, 'the old marks moved');
    assert.deepEqual(s.imap.mailboxes.get('INBOX')!.messages.map((m) => /<r(\d)@/.exec(m.raw)![1]), ['3']);
    assert.equal(s.imap.mailboxes.get('Archive')!.messages.length, 1);
    assert.equal(s.imap.mailboxes.get('Trash')!.messages.length, 1);
    assert.deepEqual((await s.rows('INBOX')).map((r) => r.id), [ids.other], 'the moved rows left Recibidos');
    assert.equal(s.everywhere().length, 3, 'nothing duplicated, nothing lost');
    nothingDeletedForGood(s.imap);
  } finally { await s.close(); }
});

test('a restart in the middle of «Moverlos» goes on: nothing moved twice, nothing lost', async () => {
  const s = await setupRelocate({ add: three, expect: 3 });
  try {
    const ids = await oldMarks(s);
    // The answer was saved and r1 already moved on the server when Battuta stopped, before its row changed.
    await s.service.stop();
    await s.store.saveLegacyAnswer(s.account, 'move');
    const inbox = s.imap.mailboxes.get('INBOX')!;
    const r1 = inbox.messages.find((m) => m.raw.includes('<r1@'))!;
    inbox.messages.splice(inbox.messages.indexOf(r1), 1);
    s.imap.add('Archive', r1.raw);
    await s.restart();
    await until(async () => { const v = await s.service.legacyMarks(); return v.archived + v.discarded === 0 && !v.moving; }, 'the work went on after the restart');
    assert.equal(s.imap.mailboxes.get('Archive')!.messages.filter((m) => m.raw.includes('<r1@')).length, 1, 'r1 is not moved twice');
    assert.ok(s.imap.mailboxes.get('Trash')!.messages.some((m) => m.raw.includes('<r2@')), 'r2 went on');
    assert.equal(s.everywhere().length, 3);
    assert.equal(await s.store.message(ids.archived), null, 'the row of what already moved left Recibidos');
    assert.equal(await s.store.message(ids.discarded), null);
  } finally { await s.close(); }
});

test('a server that will not open the folder for a moment keeps every old mark, and the next try moves them', async () => {
  let refusing = false;
  const s = await setupRelocate({ add: three, expect: 3, imap: { refuse: (line) => refusing && /^SELECT "INBOX"/i.test(line) } });
  try {
    const ids = await oldMarks(s);
    refusing = true;
    await s.service.answerLegacy('move');
    await until(async () => s.imap.lines.some((l) => /^SELECT "INBOX"/i.test(l)) && !(await s.service.legacyMarks()).moving, 'the first try ended');
    assert.deepEqual(await s.service.legacyMarks(), { archived: 1, discarded: 1, answer: 'move', moving: false }, 'no mark was dropped');
    assert.equal((await s.store.mark(ids.archived))!.data.archived, true);
    assert.equal((await s.store.mark(ids.discarded))!.data.discarded, true);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 3, 'nothing moved');
    assert.equal(moves(s).length, 0);

    // The next try («Mover ahora») finds the server well and moves them.
    refusing = false;
    await s.service.answerLegacy('move');
    await until(async () => { const v = await s.service.legacyMarks(); return v.archived + v.discarded === 0 && !v.moving; }, 'the old marks moved');
    assert.ok(s.imap.mailboxes.get('Archive')!.messages.some((m) => m.raw.includes('<r1@')));
    assert.ok(s.imap.mailboxes.get('Trash')!.messages.some((m) => m.raw.includes('<r2@')));
    assert.equal(s.everywhere().length, 3, 'nothing lost');
  } finally { await s.close(); }
});

test('an old mark whose folder changed its UIDVALIDITY is found by its Message-ID, never returned to Recibidos', async () => {
  const s = await setupRelocate({ add: three, expect: 3 });
  try {
    await oldMarks(s);
    await s.service.stop();
    const inbox = s.imap.mailboxes.get('INBOX')!;
    inbox.uidValidity = 7;
    for (const m of inbox.messages) m.uid += 100;
    await s.store.saveLegacyAnswer(s.account, 'move');
    await s.restart();
    await until(async () => { const v = await s.service.legacyMarks(); return v.archived + v.discarded === 0 && !v.moving; }, 'the old marks moved');
    assert.ok(s.imap.mailboxes.get('Archive')!.messages.some((m) => m.raw.includes('<r1@')));
    assert.ok(s.imap.mailboxes.get('Trash')!.messages.some((m) => m.raw.includes('<r2@')));
    assert.ok(!inbox.messages.some((m) => m.raw.includes('<r1@') || m.raw.includes('<r2@')));
  } finally { await s.close(); }
});

test('an automatic draft follows the message it answers when it is archived, and sending it later works', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1, 'Factura de marzo')), expect: 1 });
  try {
    const [message] = await s.roots('INBOX');
    const draft = await s.drafts.insert({
      account: s.account, message: message!, thread: '<r1@example.com>', from: 'bea@example.com', fromName: 'Bea',
      to: 'bea@example.com', toName: 'Bea', replyToDiffers: false, subject: 'Factura de marzo', text: 'Te la paso hoy.', state: 'pending', createdAt: Date.now(),
    });
    const view = await s.service.relocate([message!], { kind: 'inbox' }, { kind: 'archive' });
    assert.equal(view.moved, 1);
    const archived = (await s.rows('Archive'))[0]!;
    assert.equal((await s.drafts.get(draft.id))!.message, archived.id, 'the draft points at the copy in the Archive');
    // «Deshacer» brings it back to the inbox row; and archiving again, then sending, works.
    await s.service.undoRelocate(view.id!);
    assert.equal((await s.drafts.get(draft.id))!.message, message);
    await s.service.relocate([message!], { kind: 'inbox' }, { kind: 'archive' });
    await s.service.sendDraft(draft.id);
    assert.equal(s.smtp.messages.length, 1, 'the reply went out');
    assert.match(s.smtp.messages[0]!.raw, /^In-Reply-To: <r1@example\.com>/m);
  } finally { await s.close(); }
});

test('several people: each one’s answer and «Deshacer» are their own', async () => {
  const ana = await setupRelocate({ add: three, expect: 3, principal: 'p1' });
  const luis = await setupRelocate({ add: three, expect: 3, principal: 'p2' });
  try {
    await oldMarks(ana);
    await oldMarks(luis);
    await ana.service.answerLegacy('keep');
    assert.equal((await ana.service.legacyMarks()).answer, 'keep');
    assert.equal((await luis.service.legacyMarks()).answer, null, 'Luis is still asked');
    const view = await ana.service.relocate([(await ana.roots('INBOX'))[0]!], { kind: 'inbox' }, { kind: 'trash' });
    assert.ok(view.id);
    assert.equal(await luis.service.undoRelocate(view.id!), null, 'another person cannot undo it');
    assert.equal(luis.imap.mailboxes.get('Trash')!.messages.length, 0, 'nothing moved in Luis’s account');
  } finally {
    await ana.close();
    await luis.close();
  }
});
