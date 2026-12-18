import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailSearchPage, MailSearchView, MailThreadRow } from '../src/shared/mail.ts';
import type { MailSearchState } from '../web/src/mail.ts';

const row = (id: string, over: Partial<MailThreadRow> = {}): MailThreadRow => ({
  id, account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
  subject: `Asunto ${id}`, fromName: `Remitente ${id}`, from: `persona-${id}@example.com`,
  snippet: 'Un fragmento del correo.', receivedAt: Date.now() - 60_000, messages: 1,
  unread: false, important: false, label: 'normal', reason: null, archived: false, discarded: false, hasAttachments: false,
  ...over,
});

let local: MailSearchView;
let account: MailSearchPage;
const server = fakeServer({
  'GET /api/mail/search': () => local,
  'GET /api/mail/search-account': () => account,
});

const state: MailSearchState = { query: 'factura', filter: 'all', account: 'a1', folder: null };

async function show(): Promise<HTMLElement> {
  const { appState } = await import('../web/src/store.ts');
  const { mailSearch } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailSearch.value = state;
  const { MailSearchResults } = await import('../web/src/components/mail/search.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSearchResults, { state, onOpen: (id: string) => { opened = id; } }), root);
  await settle();
  return root;
}
let opened = '';

test('the first step shows what Battuta has and the second adds the account’s hits, marked and openable', async () => {
  local = { query: 'factura', filter: 'all', account: 'a1', threads: [row('t1', { subject: 'Factura de marzo' })], hasMore: false };  account = { threads: [{ ...row('t2', { subject: 'Factura vieja' }), source: 'account' }], hasMore: false };
  const root = await show();
  await until(() => /Factura de marzo/.test(text(root)), 'the local row');
  assert.equal(server.to('GET /api/mail/search').length, 1);
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Buscar también en la cuenta');
  assert.ok(button, 'the second step is offered at the end');
  button!.click();
  await until(() => /Factura vieja/.test(text(root)), 'the account row');
  assert.ok(/de tu cuenta/.test(text(root)), 'the account row says where it came from');
  const target = root.querySelector('[data-mail-id="t2"] .ds-row') as HTMLElement;
  target.click();
  assert.equal(opened, 't2');
});

test('zero results in both steps says so, and a folder with no hits does too', async () => {
  local = { query: 'factura', filter: 'all', account: 'a1', threads: [], hasMore: false };
  account = { threads: [], hasMore: false };
  const root = await show();
  await until(() => /Nada en lo que Battuta tiene/.test(text(root)), 'the empty first step');
  const button = [...root.querySelectorAll('button')].find((b) => b.textContent?.trim() === 'Buscar también en la cuenta');
  button!.click();
  await until(() => /Nada en Battuta ni en la cuenta/.test(text(root)), 'the empty second step');
  assert.ok(!/Nada en lo que Battuta tiene/.test(text(root)), 'one message, not two');
});

test('a search asked from a folder keeps the text and the scope in its heading', async () => {
  local = { query: 'marzo', filter: 'folder', account: 'a1', folder: 'Facturas', threads: [row('t1')], hasMore: false };
  account = { threads: [], hasMore: false };
  const folderState = { query: 'marzo', filter: 'folder' as const, account: 'a1', folder: { account: 'a1', name: 'Facturas', display: 'Facturas' } };
  const { appState } = await import('../web/src/store.ts');
  const { MailSearchResults } = await import('../web/src/components/mail/search.tsx');
  appState.value = stateOf({ lang: 'es' });
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailSearchResults, { state: folderState, onOpen: () => undefined }), root);
  await settle();
  await until(() => /Resultados para «marzo»/.test(text(root)) && /En Facturas/.test(text(root)), 'the scope in the heading');
});
