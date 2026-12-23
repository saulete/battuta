import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { act } from 'preact/test-utils';
import { fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailThreadView } from '../src/shared/mail.ts';

/**
 * «Resumir el hilo» in the reader: only a thread of five or more messages, only when the person
 * clicks, without a reply model it goes to Ajustes, and looking at the summary marks nothing read.
 */
const messageOf = (n: number) => ({
  id: `m${n}`, fromName: n % 2 ? 'Bea' : 'Ana', from: 'bea@example.net', to: [],
  subject: 'Presupuesto de diciembre', receivedAt: Date.now() - n * 60_000, text: `Mensaje ${n}`,
  snippet: `Mensaje ${n}`, hasHtml: false, hasRemote: false, attachments: [], important: false, unread: false,
});

const threadOf = (n: number, over: Partial<MailThreadView> = {}): MailThreadView => ({
  thread: {
    id: 't1', account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
    subject: 'Presupuesto de diciembre', fromName: 'Bea', from: 'bea@example.net',
    snippet: 'Mensaje 1', receivedAt: Date.now() - 60_000, messages: n,
    unread: false, important: false, label: 'normal', reason: null, archived: false, discarded: false, hasAttachments: false,
  },
  messages: Array.from({ length: n }, (_, i) => messageOf(i + 1)),
  summaryModel: true,
  ...over,
});

async function mount(thread: MailThreadView, routes: Record<string, unknown> = {}) {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const s = fakeServer({ 'GET /api/mail/thread/t1': thread, 'GET /api/mail/drafts': { drafts: [] }, ...routes });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailReader, { id: 't1', onBack: () => {} }), root);
  await settle();
  await until(() => /Presupuesto de diciembre/.test(text(root)), 'the reader');
  return { s, root, done: () => { render(null, root); root.remove(); } };
}

const summaryButton = (root: Element, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-summary button')].find((b) => b.textContent.trim() === label);

test('a thread of five shows the summary only when asked, and the text stays with the thread', async () => {
  const { s, root, done } = await mount(threadOf(5), {
    'POST /api/mail/thread/t1/summary': { summary: { text: 'Bea pide el presupuesto; falta el precio.', at: 10, messages: 5 } },
  });
  try {
    assert.ok(summaryButton(root, 'Resumir el hilo'), 'the button is there for five messages');
    assert.equal(s.to('POST /api/mail/thread/t1/summary').length, 0, 'nothing is asked before the click');
    await act(async () => { summaryButton(root, 'Resumir el hilo')!.click(); });
    await settle();
    await until(() => /falta el precio/.test(text(root)), 'the summary in the reader');
    assert.equal(s.to('POST /api/mail/thread/t1/summary').length, 1);
    assert.ok(summaryButton(root, 'Resumir otra vez'), 'the box offers to write it again');
    assert.equal(s.to('POST /api/mail/thread/t1/mark').length, 0, 'the summary marks nothing read');
  } finally { done(); }
});

test('a thread of four has no summary button', async () => {
  const { root, done } = await mount(threadOf(4));
  try {
    assert.equal(root.querySelector('.bt-mail-summary'), null);
  } finally { done(); }
});

test('without a reply model, «Resumir el hilo» offers it there, stays in the mail and asks no model', async () => {
  location.hash = '#/mail/t1';
  const { s, root, done } = await mount(threadOf(5, { summaryModel: false }));
  try {
    const button = summaryButton(root, 'Resumir el hilo');
    assert.ok(button);
    await act(async () => { button!.click(); });
    await settle();
    assert.equal(s.to('POST /api/mail/thread/t1/summary').length, 0);
    assert.match(location.hash, /^#\/mail\/t1/, 'nobody is taken to Ajustes');
    const notice = root.querySelector('.bt-mail-summary [data-mail-needs-model]');
    assert.ok(notice, 'the model, offered with the summary');
    assert.match(text(notice), /Falta elegir el modelo que resume los hilos/);
  } finally { done(); }
});
