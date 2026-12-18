import assert from 'node:assert/strict';
import test from 'node:test';
import type { Actor } from '../src/core/access.ts';
import { MailActionRefused } from '../src/core/mail/action-list/index.ts';
import { connectorStep, NEEDS_CONFIRMATION } from '../src/core/flows/index.ts';
import { flowTools } from '../src/wiring/flow-tools.ts';
import { setupRelocate, raw, type RelocateSetup } from './support/mail-relocate.ts';
import { until } from './until.ts';

/**
 * `battuta__accion_correo`, the mailbox actions of a flow's step (flow-tools.ts): the default ask
 * lets it, an ask the person set by hand needs the click on the case, a no refuses, the trash asks
 * for `delete`, one message of another person is not found, and the caps hold.
 */
const FLOW: Actor = { kind: 'flow', id: 'r1', for: 'p1' };

function toolsOf(s: RelocateSetup, actor: Actor = FLOW) {
  return flowTools({
    connectors: () => null, project: '/tmp/p', caller: 'flow:r1',
    mailAction: {
      apply: (request, confirmed) => s.service.filtersApi.flow(request, { actor, confirmed, name: 'Facturas del día' }),
      decision: () => s.service.filtersApi.decision(actor),
    },
  });
}

const step = { id: 'correo', explica: 'Actúa en el correo', tipo: 'conector' as const, herramienta: 'battuta__accion_correo' };

test('a flow step labels and moves with the default ask, and a trial leaves nothing', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1)), expect: 1 });
  try {
    const tag = await s.service.createTag(s.account, 'Facturas', 'accent');
    const id = (await s.rows('INBOX'))[0]!.id;
    const tools = toolsOf(s);
    const info = await tools.describe('battuta', 'accion_correo');
    assert.equal(info?.readOnly, false);
    assert.equal(info?.decision, 'yes', 'the default ask lets it');
    const trial = await connectorStep(tools, { trial: true })({ step, input: { action: 'label', message: id, tag: 'Facturas' }, confirmed: true, caseKey: 'c1' });
    assert.deepEqual(trial, { ok: true, output: { ensayo: true } });
    const labelled = await connectorStep(tools)({ step, input: { action: 'label', message: id, tag: tag.name }, confirmed: false, caseKey: 'c1' });
    assert.equal(labelled.ok, true);
    await until(async () => (await s.service.mailInbox('all', s.account)).threads[0]?.tags?.some((t) => t.name === 'Facturas') === true, 'the tag');
    const moved = await connectorStep(tools)({ step, input: { action: 'move', message: id, folder: 'Clientes' }, confirmed: false, caseKey: 'c2' });
    assert.equal(moved.ok, true);
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) === 1, 'moved');
  } finally { await s.close(); }
});

test('a flow step writes the same record as a filter, and the same «Deshacer» takes it back', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1)), expect: 1 });
  try {
    const id = (await s.rows('INBOX'))[0]!.id;
    const tools = toolsOf(s);
    const done = await connectorStep(tools)({ step, input: { action: 'move', message: id, folder: 'Clientes' }, confirmed: false, caseKey: 'c1' });
    assert.equal(done.ok, true);
    await until(() => (s.imap.mailboxes.get('Clientes')?.messages.length ?? 0) === 1, 'moved');
    const moved = (await s.rows('Clientes'))[0]!;
    const view = await s.service.mailThread(moved.id);
    assert.equal(view?.thread.filter?.by, 'flow');
    assert.equal(view?.thread.filter?.name, 'Facturas del día');
    assert.equal(view?.thread.filter?.actions[0]?.kind, 'move');
    assert.equal(view?.messages[0]?.filter?.by, 'flow');
    const undo = await s.service.filtersApi.undo(moved.id);
    assert.deepEqual(undo, { undone: 1 });
    await until(() => s.imap.mailboxes.get('INBOX')!.messages.length === 1, 'back in the inbox');
    assert.equal(s.imap.mailboxes.get('Clientes')!.messages.length, 0);
    const back = (await s.rows('INBOX'))[0]!;
    assert.equal((await s.store.mark(back.id))?.data.filterAt ?? 0, 0, 'the line is gone');
    // The read and the star as they were go in the record too: the same undo puts them back.
    const marked = await connectorStep(tools)({ step, input: { action: 'read', message: back.id }, confirmed: false, caseKey: 'c2' });
    assert.equal(marked.ok, true);
    await until(async () => (await s.store.mark(back.id))?.data.seen === true, 'read');
    assert.equal((await s.service.mailThread(back.id))?.thread.filter?.actions[0]?.kind, 'read');
    await s.service.filtersApi.undo(back.id);
    await until(async () => (await s.store.mark(back.id))?.data.seen !== true, 'unread again');
    const starred = await connectorStep(tools)({ step, input: { action: 'star', message: back.id }, confirmed: false, caseKey: 'c3' });
    assert.equal(starred.ok, true);
    await until(async () => (await s.store.mark(back.id))?.data.flagged === true, 'starred');
    await s.service.filtersApi.undo(back.id);
    await until(async () => (await s.store.mark(back.id))?.data.flagged !== true, 'unstarred again');
  } finally { await s.close(); }
});

test('an ask the person set by hand needs the click on the case', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1)), expect: 1 });
  try {
    await s.service.createTag(s.account, 'Facturas', 'accent');
    const id = (await s.rows('INBOX'))[0]!.id;
    await s.access.grant({ actor: FLOW, subject: { kind: 'mailbox', id: s.account }, actions: ['change'], decision: 'ask' });
    const tools = toolsOf(s);
    assert.equal((await tools.describe('battuta', 'accion_correo'))?.decision, 'ask');
    const held = await connectorStep(tools)({ step, input: { action: 'label', message: id, tag: 'Facturas' }, confirmed: false, caseKey: 'c1' });
    assert.equal(held.ok, false);
    assert.ok(held.ok === false && held.error.startsWith(NEEDS_CONFIRMATION));
    const done = await connectorStep(tools)({ step, input: { action: 'label', message: id, tag: 'Facturas' }, confirmed: true, caseKey: 'c1' });
    assert.equal(done.ok, true);
  } finally { await s.close(); }
});

test('the trash asks for delete, and a no on it refuses without touching the message', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1)), expect: 1 });
  try {
    const id = (await s.rows('INBOX'))[0]!.id;
    await s.access.grant({ actor: FLOW, subject: { kind: 'mailbox', id: s.account }, actions: ['delete'], decision: 'ask' });
    const tools = toolsOf(s);
    assert.equal((await tools.describe('battuta', 'accion_correo'))?.decision, 'ask');
    const held = await connectorStep(tools)({ step, input: { action: 'trash', message: id }, confirmed: false, caseKey: 'c1' });
    assert.ok(held.ok === false && held.error.startsWith(NEEDS_CONFIRMATION));
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
    await s.access.grant({ actor: FLOW, subject: { kind: 'mailbox', id: s.account }, actions: ['delete'], decision: 'no' });
    const refused = await connectorStep(tools)({ step, input: { action: 'trash', message: id }, confirmed: true, caseKey: 'c2' });
    assert.equal(refused.ok, false);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
    assert.equal(s.imap.mailboxes.get('Trash')!.messages.length, 0);
  } finally { await s.close(); }
});

test('a no on change refuses the action and changes nothing', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1)), expect: 1 });
  try {
    await s.service.createTag(s.account, 'Facturas', 'accent');
    const id = (await s.rows('INBOX'))[0]!.id;
    await s.access.grant({ actor: FLOW, subject: { kind: 'mailbox', id: s.account }, actions: ['change'], decision: 'no' });
    const tools = toolsOf(s);
    assert.equal((await tools.describe('battuta', 'accion_correo'))?.decision, 'no');
    const refused = await connectorStep(tools)({ step, input: { action: 'label', message: id, tag: 'Facturas' }, confirmed: true, caseKey: 'c1' });
    assert.equal(refused.ok, false);
    assert.equal((await s.service.mailInbox('all', s.account)).threads[0]?.tags?.length ?? 0, 0);
  } finally { await s.close(); }
});

test('a message of another person is not found, and one call takes at most fifty', async () => {
  const s = await setupRelocate({ add: (imap) => { for (let n = 1; n <= 51; n++) imap.add('INBOX', raw(n)); }, expect: 51 });
  try {
    const tools = toolsOf(s);
    const foreign = await connectorStep(tools)({ step, input: { action: 'read', message: 'a-message-that-is-not-here' }, confirmed: false, caseKey: 'c1' });
    assert.equal(foreign.ok, false);
    assert.ok(foreign.ok === false && /no message/.test(foreign.error));
    const ids = (await s.rows('INBOX')).map((r) => r.id);
    await assert.rejects(
      () => s.service.filtersApi.flow({ messages: ids, action: 'read' }, { actor: FLOW, confirmed: false }),
      (e: unknown) => e instanceof MailActionRefused && e.code === 'too-many',
    );
  } finally { await s.close(); }
});

test('a hundred messages to the trash an hour across the flows is the cap', async () => {
  const s = await setupRelocate({ add: (imap) => { for (let n = 1; n <= 101; n++) imap.add('INBOX', raw(n)); }, expect: 101 });
  try {
    const rows = await s.rows('INBOX');
    const now = Date.now();
    await s.store.markMany(rows.slice(0, 100).map((r) => ({ id: r.id, data: { actionBy: 'flow', actionAt: now, trashedAt: now } })));
    await assert.rejects(
      () => s.service.filtersApi.flow({ messages: [rows[100]!.id], action: 'trash' }, { actor: FLOW, confirmed: false }),
      (e: unknown) => e instanceof MailActionRefused && e.code === 'capped',
    );
    assert.equal(s.imap.mailboxes.get('Trash')!.messages.length, 0);
  } finally { await s.close(); }
});

test('two flow calls at once cannot both pass the trash cap', async () => {
  const s = await setupRelocate({ add: (imap) => { for (let n = 1; n <= 101; n++) imap.add('INBOX', raw(n)); }, expect: 101 });
  try {
    const rows = await s.rows('INBOX');
    const now = Date.now();
    await s.store.markMany(rows.slice(0, 99).map((r) => ({ id: r.id, data: { actionBy: 'flow', actionAt: now, trashedAt: now } })));
    const results = await Promise.allSettled([
      s.service.filtersApi.flow({ messages: [rows[99]!.id], action: 'trash' }, { actor: FLOW, confirmed: false }),
      s.service.filtersApi.flow({ messages: [rows[100]!.id], action: 'trash' }, { actor: FLOW, confirmed: false }),
    ]);
    const done = results.filter((r) => r.status === 'fulfilled');
    const refused = results.filter((r) => r.status === 'rejected') as PromiseRejectedResult[];
    assert.equal(done.length, 1, 'one gets the hundredth place');
    assert.equal(refused.length, 1);
    assert.equal((refused[0]!.reason as { code?: string }).code, 'capped');
    assert.equal(s.imap.mailboxes.get('Trash')!.messages.length, 1, 'only one was moved');
  } finally { await s.close(); }
});

test('a trial and a card describe the tool without changing anything', async () => {
  const s = await setupRelocate({ add: (imap) => imap.add('INBOX', raw(1)), expect: 1 });
  try {
    const only = flowTools({ connectors: () => null, project: '/tmp/p', caller: 'card', mailAction: 'describe-only' });
    assert.equal((await only.describe('battuta', 'accion_correo'))?.decision, 'yes');
    assert.equal((await only.call({ connector: 'battuta', tool: 'accion_correo', input: { action: 'read', message: 'x'.repeat(20) }, confirmed: true })).ok, false);
    assert.equal(s.imap.mailboxes.get('INBOX')!.messages.length, 1);
  } finally { await s.close(); }
});
