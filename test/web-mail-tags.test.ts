import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { button, fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailInboxView, MailTagView, MailThreadRow } from '../src/shared/mail.ts';

const tag = (id: string, name: string, color: MailTagView['color'] = 'neutral'): MailTagView => ({
  id, account: 'a1', name, color, createdAt: 1,
});

test('the column lists each common tag once, folds them, marks the chosen one and picks it', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailAccount, mailFilter, mailTag, mailTags } = await import('../web/src/mail.ts');
  const { MailFolders } = await import('../web/src/components/mail/folders.tsx');
  appState.value = stateOf({ lang: 'es' });
  mailAccount.value = 'a1';
  mailFilter.value = 'tag';
  mailTag.value = { id: 't1', name: 'Etiqueta 1' };
  mailTags.value = Array.from({ length: 15 }, (_, i) => ({
    ...tag(`t${i + 1}`, `Etiqueta ${i + 1}`, i % 3 === 0 ? 'green' : i % 3 === 1 ? 'accent' : 'neutral'),
    accounts: ['a1', 'a2'],
  }));
  const root = document.createElement('div');
  document.body.append(root);
  let picked = '';
  render(h(MailFolders, {
    accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }, { id: 'a2', name: 'Casa', address: 'ana@example.org' }],
    folders: [],
    tags: mailTags.value,
    tagged: mailTag.value.id,
    onTag: (one: MailTagView) => { picked = one.id; },
  }), root);
  await settle();
  assert.match(text(root), /Etiquetas/);
  assert.equal(root.querySelectorAll('.bt-mail-nav-tags .ds-row').length, 12, 'twelve tags at once');
  assert.ok(root.querySelector('.bt-mail-nav-tags .ds-group-heading-dot--green'), 'the colour dot, with its tone');
  assert.equal(root.querySelector('.bt-mail-nav-tags .ds-row[aria-current="true"] .ds-row-title')?.textContent, 'Etiqueta 1', 'the chosen tag is current');
  assert.equal(root.querySelectorAll('.bt-mail-nav > .ds-group-heading').length, 1, 'one group, never one per account');
  button(root, 'Ver las 15')!.click();
  await settle();
  assert.equal(root.querySelectorAll('.bt-mail-nav-tags .ds-row').length, 15, 'all of them when asked');
  (root.querySelectorAll('.bt-mail-nav-tags .ds-row')[1] as HTMLElement).click();
  assert.equal(picked, 't2');
  render(null, root);
  root.remove();
});

test('the list «Etiquetar» menu is offered with threads of several accounts and applies to all at once', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailTags } = await import('../web/src/mail.ts');
  const { MailListTagMenu } = await import('../web/src/components/mail/tags.tsx');
  appState.value = stateOf({ lang: 'es' });
  mailTags.value = [tag('t1', 'Jurídico', 'accent')];
  const server = fakeServer({
    'GET /api/mail/tags': { tags: mailTags.value },
    'POST /api/mail/tags/apply': { applied: 2, mode: 'keywords' },
  });
  const root = document.createElement('div');
  document.body.append(root);
  const rows: MailThreadRow[] = [
    { id: 'm-a', account: 'a1', tags: [{ id: 't1', name: 'Jurídico', color: 'accent' }] } as MailThreadRow,
    { id: 'm-b', account: 'a2' } as MailThreadRow,
  ];
  render(h(MailListTagMenu, { rows, cursor: null, checked: new Set(['m-a', 'm-b']), selecting: true, moving: false }), root);
  await settle();
  button(root, 'Etiquetar')!.click();
  await settle();
  const rowsShown = [...root.querySelectorAll<HTMLElement>('.bt-mail-tagmenu-list .ds-row')];
  assert.equal(rowsShown.length, 1, 'the common tag is listed once');
  assert.equal(rowsShown[0]!.getAttribute('aria-pressed'), 'false', 'not every chosen thread carries it yet');
  rowsShown[0]!.click();
  await until(() => server.to('POST /api/mail/tags/apply').length === 1, 'the tag put on across accounts');
  assert.deepEqual(server.to('POST /api/mail/tags/apply')[0]!.body, { ids: ['m-a', 'm-b'], tag: 't1', on: true });
  render(null, root);
  root.remove();
});

test('the menu puts a tag on, takes it off and makes one at the moment', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailTags } = await import('../web/src/mail.ts');
  const { MailTagMenu } = await import('../web/src/components/mail/tags.tsx');
  appState.value = stateOf({ lang: 'es' });
  const created = tag('t3', 'Nueva', 'green');
  const server = fakeServer({
    'GET /api/mail/tags': { tags: [tag('t1', 'Clientes', 'accent'), created] },
    'POST /api/mail/tags/apply': { applied: 1, mode: 'keywords' },
    'POST /api/mail/tags': { tag: created },
  });
  mailTags.value = [tag('t1', 'Clientes', 'accent'), tag('t2', 'Facturas', 'green')];
  const root = document.createElement('div');
  document.body.append(root);
  let changed = 0;
  render(h(MailTagMenu, {
    threads: [{ id: 't1', tags: [{ id: 't1', name: 'Clientes', color: 'accent' }] }],
    onChanged: () => { changed++; },
  }), root);
  await settle();
  button(root, 'Etiquetar')!.click();
  await settle();
  const rows = [...root.querySelectorAll<HTMLElement>('.bt-mail-tagmenu-list .ds-row')];
  assert.equal(rows.length, 2);
  assert.equal(rows[0]!.getAttribute('aria-pressed'), 'true', 'the tag the thread already has is on');
  assert.ok(rows[0]!.querySelector('.ds-group-heading-dot--accent'), 'the tag’s own tone before its name');
  rows[1]!.click();
  await until(() => server.to('POST /api/mail/tags/apply').length === 1, 'the tag put on');
  assert.deepEqual(server.to('POST /api/mail/tags/apply')[0]!.body, { ids: ['t1'], tag: 't2', on: true });

  const input = root.querySelector<HTMLInputElement>('.bt-mail-tagmenu-new input')!;
  input.value = 'Nueva';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  button(root, 'Crear')!.click();
  await until(() => server.to('POST /api/mail/tags').length === 1, 'the tag made');
  assert.deepEqual(server.to('POST /api/mail/tags')[0]!.body, { name: 'Nueva', color: 'neutral' });
  await until(() => server.to('POST /api/mail/tags/apply').length === 2, 'the new tag put on');
  assert.equal(changed, 2, 'the screen is told each time');
  render(null, root);
  root.remove();
});

test('undo of a multi-account selection puts back only the threads it changed', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailTags } = await import('../web/src/mail.ts');
  const { MailTagMenu } = await import('../web/src/components/mail/tags.tsx');
  const { toast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  mailTags.value = [tag('t1', 'Jurídico', 'accent')];
  const server = fakeServer({
    'GET /api/mail/tags': { tags: mailTags.value },
    'POST /api/mail/tags/apply': { applied: 1, mode: 'keywords' },
  });
  const root = document.createElement('div');
  document.body.append(root);
  await act(async () => { toast.value = null; });
  render(h(MailTagMenu, {
    threads: [
      { id: 'm-a', tags: [{ id: 't1', name: 'Jurídico', color: 'accent' }] },
      { id: 'm-b' },
    ],
  }), root);
  await settle();
  button(root, 'Etiquetar')!.click();
  await settle();
  const row = root.querySelector<HTMLElement>('.bt-mail-tagmenu-list .ds-row')!;
  await act(async () => { row.click(); });
  await until(() => server.to('POST /api/mail/tags/apply').length === 1, 'the common tag put on both threads');
  assert.deepEqual(server.to('POST /api/mail/tags/apply')[0]!.body, { ids: ['m-a', 'm-b'], tag: 't1', on: true });
  await until(() => !!toast.value?.undo, 'the undo of the selection');
  await act(async () => { await toast.value!.undo!(); });
  await until(() => server.to('POST /api/mail/tags/apply').length === 2, 'the undo');
  assert.deepEqual(server.to('POST /api/mail/tags/apply')[1]!.body, { ids: ['m-b'], tag: 't1', on: false }, 'only the thread it had just tagged is taken back');
  render(null, root);
  root.remove();
});

test('an account that keeps no keywords shows the local note once in «Etiquetar»', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailTags } = await import('../web/src/mail.ts');
  const { MailTagMenu } = await import('../web/src/components/mail/tags.tsx');
  appState.value = stateOf({ lang: 'es' });
  mailTags.value = [tag('t1', 'Jurídico', 'green')];
  const server = fakeServer({
    'GET /api/mail/tags': { tags: mailTags.value },
    'POST /api/mail/tags/apply': { applied: 1, mode: 'local', local: ['a1'] },
  });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailTagMenu, { threads: [{ id: 'm1' }] }), root);
  await settle();
  button(root, 'Etiquetar')!.click();
  await settle();
  root.querySelector<HTMLElement>('.bt-mail-tagmenu-list .ds-row')!.click();
  await until(() => server.to('POST /api/mail/tags/apply').length === 1, 'the tag applied');
  await settle();
  assert.equal(root.querySelectorAll('.bt-mail-tagmenu-note').length, 1, 'the local note, once');
  assert.match(text(root), /Esta cuenta no guarda palabras clave/);
  render(null, root);
  root.remove();
});

test('the filter form offers common tags for any chosen account', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailFilterDialog } = await import('../web/src/components/mail/filters.tsx');
  appState.value = stateOf({ lang: 'es' });
  const account = (id: string, name: string) => ({
    id, name, address: `${id}@example.com`, user: id, provider: 'custom',
    hiddenFolders: [], keepImported: 5_000, notices: 'important' as const, aliases: [], signatures: {}, password: 'present' as const,
  });
  const server = fakeServer({
    'GET /api/mail/tags': { tags: [{ ...tag('t1', 'Jurídico', 'accent'), account: '' }] },
    'POST /api/mail/filters': { filter: { id: 'f1', name: 'Tema', condition: { from: 'bea' }, actions: [{ kind: 'label', tag: 't1' }], createdAt: 1, lastRunAt: 0, lastRunCount: 0, warning: null } },
  });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailFilterDialog, { open: true, accounts: [account('a1', 'Trabajo'), account('a2', 'Casa')], onClose: () => {}, onSaved: () => {} }), root);
  await settle();
  await until(() => server.to('GET /api/mail/tags').length === 1, 'the tags read');
  const accountSelect = [...root.querySelectorAll<HTMLSelectElement>('select')].find((s) => [...s.options].some((o) => o.value === 'a2'))!;
  accountSelect.value = 'a2';
  accountSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  const name = [...root.querySelectorAll<HTMLInputElement>('input')].find((i) => i.maxLength === 100)!;
  name.value = 'Tema';
  name.dispatchEvent(new Event('input', { bubbles: true }));
  const from = [...root.querySelectorAll<HTMLInputElement>('input')].filter((i) => i.type === 'text')[1]!;
  from.value = 'bea';
  from.dispatchEvent(new Event('input', { bubbles: true }));
  const actionSelect = [...root.querySelectorAll<HTMLSelectElement>('select')].find((s) => [...s.options].some((o) => o.value === 'label'))!;
  actionSelect.value = 'label';
  actionSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  const tagSelect = await until(() => [...root.querySelectorAll<HTMLSelectElement>('select')].find((s) => [...s.options].some((o) => o.value === 't1')), 'the common tag in the filter form');
  tagSelect.value = 't1';
  tagSelect.dispatchEvent(new Event('change', { bubbles: true }));
  await settle();
  button(root, 'Guardar')!.click();
  await until(() => server.to('POST /api/mail/filters').length === 1, 'the filter saved');
  const body = server.to('POST /api/mail/filters')[0]!.body as { condition: { account: string }; actions: unknown[] };
  assert.equal(body.condition.account, 'a2');
  assert.deepEqual(body.actions, [{ kind: 'label', tag: 't1' }]);
  render(null, root);
  root.remove();
});

test('a tag filter asks the server for that tag and says so in the heading', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailAccount, mailFilter, mailTag, mailTags } = await import('../web/src/mail.ts');
  const { MailList } = await import('../web/src/components/mail/index.ts');
  appState.value = stateOf({ lang: 'es' });
  mailAccount.value = '';
  mailFilter.value = 'tag';
  mailTag.value = { id: 't1', name: 'Clientes' };
  mailTags.value = [tag('t1', 'Clientes', 'accent')];
  const view: MailInboxView = {
    accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }],
    threads: [], review: { rows: [], total: 0, failure: null }, classifyError: null,
    filter: 'tag', tag: 't1', folders: [], tags: mailTags.value,
    unread: 0, unreadByAccount: {}, hasMore: false, updatedAt: Date.now(), model: false, criteria: false, sync: {},
  };
  const server = fakeServer({ 'GET /api/mail/inbox': view });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await until(() => server.to('GET /api/mail/inbox').length === 1, 'the tag filter read');
  assert.equal(server.to('GET /api/mail/inbox')[0]!.query.get('tag'), 't1');
  assert.match(text(root), /Clientes/);
  render(null, root);
  root.remove();
});

test('Ajustes › Correo manages the common tags in one place: create, rename, recolour and remove', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailTagsCard } = await import('../web/src/screens/settings-mail-tags.tsx');
  appState.value = stateOf({ lang: 'es' });
  const created = { ...tag('t2', 'Jurídico', 'neutral'), account: '' };
  const server = fakeServer({
    'GET /api/mail/tags': { tags: [{ ...tag('t1', 'Clientes', 'accent'), accounts: ['a1', 'a2'] }] },
    'POST /api/mail/tags': { tag: created },
    'POST /api/mail/tags/t1': { tag: tag('t1', 'Facturas', 'green') },
    'POST /api/mail/tags/t1/remove': { removed: 2 },
  });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailTagsCard, { readOnly: false }), root);
  await settle();
  await until(() => /Clientes/.test(text(root)), 'the common tag');
  assert.match(text(root), /Etiquetas \(1\)/);
  const newInput = root.querySelector<HTMLInputElement>('.mst-actions input')!;
  newInput.value = 'Jurídico';
  newInput.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  button(root, 'Crear')!.click();
  await until(() => server.to('POST /api/mail/tags').length === 1, 'the common tag created');
  assert.deepEqual(server.to('POST /api/mail/tags')[0]!.body, { name: 'Jurídico', color: 'neutral' });
  await until(() => button(root, 'Renombrar')?.disabled === false, 'the create settled');
  await settle();

  button(root, 'Renombrar')!.click();
  await settle();
  const input = document.querySelector<HTMLInputElement>('.ds-dialog input')!;
  input.value = 'Facturas';
  input.dispatchEvent(new Event('input', { bubbles: true }));
  await settle();
  button(document.body, 'Guardar')!.click();
  await until(() => server.to('POST /api/mail/tags/t1').length === 1, 'the rename saved');
  assert.deepEqual(server.to('POST /api/mail/tags/t1')[0]!.body, { name: 'Facturas' });
  await settle();
  button(root, 'Borrar')!.click();
  await settle();
  assert.match(text(document.body), /¿Borrar «Clientes»\?/);
  const confirm = [...document.querySelectorAll<HTMLButtonElement>('.ds-dialog button')].find((b) => b.textContent?.trim() === 'Borrar')!;
  confirm.click();
  await until(() => server.to('POST /api/mail/tags/t1/remove').length === 1, 'the tag removed');
  assert.deepEqual(server.to('POST /api/mail/tags/t1/remove')[0]!.body, {});
  render(null, root);
  root.remove();
});
