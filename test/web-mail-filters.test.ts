import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { button, failure, fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailAccountSettings, MailFilterAppliedView, MailFilterView } from '../src/shared/mail.ts';

const account: MailAccountSettings = {
  id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
  hiddenFolders: [], keepImported: 5_000, notices: 'important', aliases: [], signatures: {}, password: 'present',
  folderCatalog: [
    { account: 'a1', name: 'INBOX', display: 'Recibidos', role: 'inbox', parent: null, depth: 0, selectable: true, synced: true, unread: 0 },
    { account: 'a1', name: 'Clientes', display: 'Clientes', role: null, parent: null, depth: 0, selectable: true, synced: true, unread: 0 },
  ],
};

const filter = (o: Partial<MailFilterView> = {}): MailFilterView => ({
  id: 'f1', name: 'De Bea', enabled: true, condition: { from: 'bea' }, actions: [{ kind: 'read' }],
  createdAt: 1, lastRunAt: Date.now() - 60_000, lastRunCount: 2, warning: null, ...o,
});

test('the filters card lists each one, what it does and when it acted last', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailFiltersCard } = await import('../web/src/components/mail/filters.tsx');
  appState.value = stateOf({ lang: 'es' });
  const server = fakeServer({ 'GET /api/mail/filters': { filters: [filter()] } });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailFiltersCard, { accounts: [account] }), root);
  await until(() => server.to('GET /api/mail/filters').length === 1, 'the filters read');
  await settle();
  assert.match(text(root), /De Bea/);
  assert.match(text(root), /De bea/);
  assert.match(text(root), /Marcar leído/);
  assert.match(text(root), /Actuó/);
  assert.ok(button(root, 'Crear filtro'));
  render(null, root);
  root.remove();
});

test('a filter is created from the card, tried against the last 50 and saved', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailFiltersCard } = await import('../web/src/components/mail/filters.tsx');
  appState.value = stateOf({ lang: 'es' });
  const saved = filter({ id: 'f2', name: 'Facturas', condition: { from: 'facturas' }, actions: [{ kind: 'read' }] });
  const server = fakeServer({
    'GET /api/mail/filters': { filters: [] },
    'GET /api/mail/tags': { tags: [] },
    'POST /api/mail/filters/test': { affected: 3, of: 50 },
    'POST /api/mail/filters': { filter: saved },
  });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailFiltersCard, { accounts: [account] }), root);
  await until(() => server.to('GET /api/mail/filters').length === 1, 'the card read');
  await settle();
  button(root, 'Crear filtro')!.click();
  await settle();
  const inputs = [...root.querySelectorAll<HTMLInputElement>('input')];
  const name = inputs.find((i) => i.type === 'text' && i.maxLength === 100)!;
  name.value = 'Facturas';
  name.dispatchEvent(new Event('input', { bubbles: true }));
  const from = inputs.filter((i) => i.type === 'text')[1]!;
  from.value = 'facturas@example.com';
  from.dispatchEvent(new Event('input', { bubbles: true }));
  const checks = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  checks[2]!.click();
  await settle();
  button(root, 'Probar')!.click();
  await until(() => server.to('POST /api/mail/filters/test').length === 1, 'the test');
  await settle();
  assert.match(text(root), /Afectaría a 3 de los últimos 50/);
  button(root, 'Guardar')!.click();
  await until(() => server.to('POST /api/mail/filters').length === 1, 'the save');
  const body = server.to('POST /api/mail/filters')[0]!.body as { name: string; condition: { from: string }; actions: unknown[] };
  assert.equal(body.name, 'Facturas');
  assert.equal(body.condition.from, 'facturas@example.com');
  assert.deepEqual(body.actions, [{ kind: 'read' }]);
  render(null, root);
  root.remove();
});

test('a filter that sends mail to the trash asks first and saves on the second click', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailFilterDialog } = await import('../web/src/components/mail/filters.tsx');
  appState.value = stateOf({ lang: 'es' });
  let saves = 0;
  const server = fakeServer({
    'GET /api/mail/tags': { tags: [] },
    'POST /api/mail/filters': (call: { body: { confirmed?: boolean } }) => {
      saves++;
      return call.body?.confirmed ? { filter: filter({ id: 'f3', actions: [{ kind: 'trash' }] }) } : failure(409, 'confirmation', { affected: 4, of: 50 });
    },
  });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailFilterDialog, { open: true, accounts: [account], onClose: () => {}, onSaved: () => {} }), root);
  await settle();
  const inputs = [...root.querySelectorAll<HTMLInputElement>('input')];
  const name = inputs.find((i) => i.type === 'text' && i.maxLength === 100)!;
  name.value = 'A la papelera';
  name.dispatchEvent(new Event('input', { bubbles: true }));
  const from = inputs.filter((i) => i.type === 'text')[1]!;
  from.value = 'bea';
  from.dispatchEvent(new Event('input', { bubbles: true }));
  const checks = [...root.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')];
  checks[3]!.click();
  await settle();
  button(root, 'Guardar')!.click();
  await until(() => saves === 1, 'the first save');
  await settle();
  assert.match(text(root), /pondría 4 correos en la Papelera/);
  button(root, 'Sí, guardar')!.click();
  await until(() => saves === 2, 'the confirmed save');
  assert.equal((server.to('POST /api/mail/filters')[1]!.body as { confirmed?: boolean }).confirmed, true);
  render(null, root);
  root.remove();
});

test('turning a filter off goes direct, and turning a trash one on asks with its count', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailFiltersCard } = await import('../web/src/components/mail/filters.tsx');
  appState.value = stateOf({ lang: 'es' });
  const trash = filter({ id: 'f9', name: 'A la Papelera', enabled: true, actions: [{ kind: 'trash' }] });
  let current = { ...trash };
  let saves = 0;
  const server = fakeServer({
    'GET /api/mail/filters': () => ({ filters: [current] }),
    'POST /api/mail/filters': (call: { body: { enabled?: boolean; confirmed?: boolean } }) => {
      saves++;
      if (call.body?.enabled === false) { current = { ...trash, enabled: false }; return { filter: current }; }
      if (call.body?.confirmed) { current = { ...trash, enabled: true }; return { filter: current }; }
      return failure(409, 'confirmation', { affected: 6, of: 50 });
    },
  });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailFiltersCard, { accounts: [account] }), root);
  await until(() => server.to('GET /api/mail/filters').length === 1, 'the card read');
  await settle();
  // Off: one save, no question.
  root.querySelector<HTMLButtonElement>('button[role="switch"]')!.click();
  await until(() => saves === 1, 'the off save');
  assert.equal((server.to('POST /api/mail/filters')[0]!.body as { enabled?: boolean }).enabled, false);
  assert.equal(root.querySelector('.ds-dialog'), null, 'no question to turn it off');
  await settle();
  // On: the server answers with how many it would touch, and the card asks before the second save.
  root.querySelector<HTMLButtonElement>('button[role="switch"]')!.click();
  await until(() => saves === 2, 'the first on save');
  await settle();
  assert.match(text(root), /pondría 6 correos en la Papelera/);
  button(root, 'Sí, guardar')!.click();
  await until(() => saves === 3, 'the confirmed on save');
  assert.equal((server.to('POST /api/mail/filters')[2]!.body as { confirmed?: boolean }).confirmed, true);
  render(null, root);
  root.remove();
});

test('a flow says «el flujo» in the touched line', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailFilterLine } = await import('../web/src/components/mail/filters.tsx');
  appState.value = stateOf({ lang: 'es' });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailFilterLine, {
    applied: { id: 'r1', name: 'Facturas del día', at: 1, undone: false, by: 'flow', actions: [{ kind: 'move', folder: 'Clientes' }] },
    message: 'm1',
  }), root);
  await settle();
  assert.match(text(root), /Movido a Clientes por el flujo «Facturas del día»/);
  render(null, root);
  root.remove();
});

test('a touched message says what the filter did and «Deshacer» asks the server', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { MailFilterLine } = await import('../web/src/components/mail/filters.tsx');
  appState.value = stateOf({ lang: 'es' });
  const applied: MailFilterAppliedView = {
    id: 'f1', name: 'Facturas', at: 1, undone: false,
    actions: [{ kind: 'move', folder: 'Clientes' }, { kind: 'star' }],
  };
  const server = fakeServer({ 'POST /api/mail/filters/undo/m1': { undone: 1 } });
  const root = document.createElement('div');
  document.body.append(root);
  let undone = 0;
  render(h(MailFilterLine, { applied, message: 'm1', onUndone: () => { undone++; } }), root);
  await settle();
  assert.match(text(root), /Movido a Clientes por el filtro «Facturas»/);
  button(root, 'Deshacer')!.click();
  await until(() => server.to('POST /api/mail/filters/undo/m1').length === 1, 'the undo');
  await until(() => undone === 1, 'the reader told');
  render(null, root);
  root.remove();
});
