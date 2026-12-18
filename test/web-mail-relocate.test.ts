import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { button, fakeServer, nextFrame, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailFolderView, MailInboxView, MailLegacyView, MailThreadRow } from '../src/shared/mail.ts';

/**
 * The page side of «Archivar», «Papelera» and «Mover a»: the selection bar's «Mover a» with the
 * account's folders (off for threads of several accounts), what the bar says when nothing could
 * move, and the one question about the marks earlier versions kept only in Battuta.
 */

const row = (id: string, account = 'a1'): MailThreadRow => ({
  id, account, accountName: account === 'a1' ? 'Trabajo' : 'Casa', accountAddress: `${account}@example.com`,
  subject: `Asunto ${id}`, fromName: 'Bea', from: 'bea@example.com', snippet: 'Hola.', receivedAt: Date.now() - 60_000,
  messages: 1, unread: false, important: false, label: 'normal', reason: null, archived: false, discarded: false, hasAttachments: false,
});
const folder = (name: string, role: string | null, account = 'a1'): MailFolderView => ({
  account, name, display: name, role, parent: null, depth: 0, selectable: true, synced: true, unread: 0,
});
const inbox = (threads: MailThreadRow[]): MailInboxView => ({
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'a1@example.com' }, { id: 'a2', name: 'Casa', address: 'a2@example.com' }],
  threads, review: { rows: [], total: 0, failure: null }, classifyError: null,
  filter: 'all', unread: 0, unreadByAccount: {}, hasMore: false, updatedAt: Date.now(), model: true, criteria: true, sync: {},
  folders: [folder('INBOX', 'inbox'), folder('Archive', 'archive'), folder('Trash', 'trash'), folder('Clientes', null), folder('Sent', 'sent'), folder('INBOX', 'inbox', 'a2')],
});
const legacy = (over: Partial<MailLegacyView> = {}): MailLegacyView => ({ archived: 0, discarded: 0, answer: 'keep', moving: false, ...over });

async function mount(view: MailInboxView, extra: Record<string, unknown> = {}) {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter, mailFolders } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'all';
  mailFolders.value = view.folders;
  const server = fakeServer({
    'GET /api/mail/inbox': view,
    'GET /api/mail/legacy': legacy(),
    'POST /api/mail/relocate': { id: 'rl1', moved: 1, failed: 0, skipped: 0, target: 'Clientes', created: false, expiresAt: 2 },
    ...extra,
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => root.querySelectorAll('.bt-mail-row').length === view.threads.length, 'the rows');
  return { root, server, close: () => { render(null, root); root.remove(); } };
}

async function choose(root: HTMLElement, ids: string[]): Promise<void> {
  button(root, 'Seleccionar')!.click();
  await until(() => !!root.querySelector('.bt-mail-selbar'), 'the selection bar');
  for (const id of ids) {
    root.querySelector<HTMLInputElement>(`.bt-mail-row[data-mail-id="${id}"] input[type="checkbox"]`)!.click();
    await nextFrame();
  }
}

test('«Mover a» lists the account\'s folders and moves the chosen threads there', async () => {
  const m = await mount(inbox([row('t1'), row('t2')]));
  try {
    await choose(m.root, ['t1', 't2']);
    const trigger = m.root.querySelector<HTMLButtonElement>('.bt-mail-selbar .bt-mail-move-to')!;
    assert.equal(text(trigger), 'Mover a');
    trigger.click();
    await until(() => !!document.querySelector('.bt-mail-move-menu [role="menuitem"]'), 'the folders');
    const names = [...document.querySelectorAll('.bt-mail-move-menu [role="menuitem"]')].map((b) => text(b));
    assert.deepEqual(names, ['Recibidos', 'Archive', 'Trash', 'Clientes'], 'Sent is not a target, nor the other account\'s folders');
    document.querySelector<HTMLButtonElement>('.bt-mail-move-menu [data-folder="Clientes"]')!.click();
    await until(() => m.server.to('POST /api/mail/relocate').length === 1, 'the move');
    assert.deepEqual(m.server.to('POST /api/mail/relocate')[0]!.body, { ids: ['t1', 't2'], from: { kind: 'inbox' }, to: { kind: 'folder', folder: 'Clientes' } });
    // The label menu keeps its own name.
    assert.ok(m.root.querySelector('.bt-mail-selbar select[aria-label="Clasificar como"]'));
  } finally { m.close(); }
});

test('«Mover a» is off for threads of two accounts, and says why', async () => {
  const m = await mount(inbox([row('t1'), row('t3', 'a2')]));
  try {
    await choose(m.root, ['t1', 't3']);
    const trigger = m.root.querySelector<HTMLButtonElement>('.bt-mail-selbar .bt-mail-move-to')!;
    assert.equal(trigger.getAttribute('aria-disabled'), 'true');
    trigger.click();
    await settle();
    assert.equal(document.querySelector('.bt-mail-move-menu [role="menuitem"]'), null, 'no folder list');
    const { toast } = await import('../web/src/toast.ts');
    await until(() => toast.value?.text === 'Elige correos de una sola cuenta para moverlos a una carpeta.', 'why it is off');
  } finally { m.close(); }
});

test('Papelera without a Trash says so, and nothing offers «Deshacer»', async () => {
  const m = await mount(inbox([row('t1')]), {
    'POST /api/mail/relocate': { id: null, moved: 0, failed: 1, skipped: 0, target: null, created: false, error: 'no-trash', expiresAt: 0 },
  });
  try {
    await choose(m.root, ['t1']);
    button(m.root.querySelector('.bt-mail-selbar')!, 'Papelera')!.click();
    const { toast } = await import('../web/src/toast.ts');
    await until(() => toast.value?.text === 'Tu cuenta no tiene Papelera: puedes archivarlo.', 'the reason');
    assert.equal(toast.value?.undo, undefined, 'nothing to undo');
  } finally { m.close(); }
});

test('the old marks: one question with «Moverlos» and «Dejarlos así»; kept, the column has «Archivados en Battuta»', async () => {
  const asked = legacy({ archived: 3, discarded: 2, answer: null });
  const m = await mount(inbox([row('t1')]), {
    'GET /api/mail/legacy': asked,
    'POST /api/mail/legacy': (c: { body: unknown }) => legacy({ archived: 3, discarded: 2, answer: (c.body as { answer: 'move' | 'keep' }).answer }),
  });
  try {
    const { loadMailLegacy, mailLegacy } = await import('../web/src/components/mail/legacy.tsx');
    await loadMailLegacy();
    await until(() => !!m.root.querySelector('[data-mail-legacy="ask"]'), 'the question');
    assert.match(text(m.root.querySelector('[data-mail-legacy="ask"]')!), /Tienes 3 correos archivados y 2 descartados solo en Battuta\. ¿Moverlos también en tu cuenta\?/);
    button(m.root.querySelector('[data-mail-legacy="ask"]')!, 'Dejarlos así')!.click();
    await until(() => m.server.to('POST /api/mail/legacy').length === 1, 'the answer');
    assert.deepEqual(m.server.to('POST /api/mail/legacy')[0]!.body, { answer: 'keep' });
    await until(() => !m.root.querySelector('[data-mail-legacy="ask"]'), 'asked once');
    assert.equal(mailLegacy.value?.answer, 'keep');

    // The column's entry, while some are left; in it, «Mover ahora».
    const { MailFolders } = await import('../web/src/components/mail/folders.tsx');
    const nav = document.createElement('div');
    document.body.append(nav);
    const view = inbox([]);
    render(h(MailFolders, { accounts: view.accounts, folders: view.folders }), nav);
    await settle();
    const entry = [...nav.querySelectorAll<HTMLElement>('.ds-row')].find((r) => /Archivados en Battuta/.test(text(r)));
    assert.ok(entry, 'the entry');
    assert.match(text(entry), /5/);
    assert.equal([...nav.querySelectorAll('.ds-row')].filter((r) => /^Papelera/.test(text(r))).length, 1, 'one Papelera: the account\'s Trash is not a second row');
    entry.click();
    await until(() => !!m.root.querySelector('[data-mail-legacy="keep"]'), 'what they are, and «Mover ahora»');
    button(m.root.querySelector('[data-mail-legacy="keep"]')!, 'Mover ahora')!.click();
    await until(() => m.server.to('POST /api/mail/legacy').length === 2, 'moved later');
    assert.deepEqual(m.server.to('POST /api/mail/legacy')[1]!.body, { answer: 'move' });
    // While they move, no button; a «Moverlos» that stopped (the server failed) offers «Mover ahora» again.
    await settle();
    const { mailFilter } = await import('../web/src/mail.ts');
    mailFilter.value = 'archived';
    mailLegacy.value = legacy({ archived: 3, discarded: 2, answer: 'move', moving: true });
    await until(() => !!m.root.querySelector('[data-mail-legacy="move"]'), 'moving');
    assert.equal(m.root.querySelector('[data-mail-legacy="move"]')!.querySelectorAll('button').length, 0, 'no «Mover ahora» while moving');
    mailLegacy.value = legacy({ archived: 3, discarded: 2, answer: 'move', moving: false });
    await until(() => !!m.root.querySelector('[data-mail-legacy="keep"]'), 'stopped');
    assert.ok(button(m.root.querySelector('[data-mail-legacy="keep"]')!, 'Mover ahora'));
    render(null, nav);
    nav.remove();
  } finally { m.close(); }
});
