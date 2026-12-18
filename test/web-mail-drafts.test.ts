import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, nextFrame, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailDraftView, MailInboxView, MailThreadRow, MailThreadView } from '../src/shared/mail.ts';

/**
 * «Borradores» in the column, as the person sees it: the drafts of the account with who prepared
 * them, a reply that opens its thread with the editor, a loose draft that opens the compose window,
 * and one written elsewhere that says so and is neither edited nor sent from here. The reply editor
 * saves itself as a draft with its opening's key.
 */
const row: MailThreadRow = {
  id: 't1', account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
  subject: 'Presupuesto de diciembre', fromName: 'Bea', from: 'bea@example.net',
  snippet: '¿Nos mandas el presupuesto?', receivedAt: Date.now() - 60_000, messages: 1,
  unread: false, important: true, label: 'important', reason: null, archived: false, discarded: false, hasAttachments: false,
};
const thread: MailThreadView = {
  thread: row,
  messages: [{
    id: 'm1', fromName: 'Bea', from: 'bea@example.net', to: [{ name: 'Ana', address: 'ana@example.com' }],
    subject: row.subject, receivedAt: row.receivedAt, text: 'Hola, Ana:\n¿Nos mandas el presupuesto?', snippet: '',
    hasHtml: false, hasRemote: false, attachments: [], important: true, unread: false,
  }],
  canDraft: true,
};
const inbox: MailInboxView = {
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com', aliases: ['ventas@example.com'] }],
  threads: [row],
  review: { rows: [], total: 0, failure: null },
  classifyError: null, filter: 'important', folders: [], unread: 1, unreadByAccount: {}, hasMore: false, updatedAt: Date.now(), model: true, criteria: true, sync: {},
};
const replyDraft: MailDraftView = {
  id: 'd1', account: 'a1', accountName: 'Trabajo', message: 'm1', kind: 'reply', by: 'session', byName: 'Redactor',
  from: { name: 'Bea', address: 'bea@example.net' }, to: { name: 'Bea', address: 'bea@example.net' },
  replyToDiffers: false, replyFrom: 'ana@example.com', accountAddress: 'ana@example.com',
  toAll: [{ name: 'Bea', address: 'bea@example.net' }], cc: [], bcc: [],
  subject: 'Re: Presupuesto de diciembre', text: 'Gracias, Bea: te lo mando el jueves.', html: '',
  state: 'pending', createdAt: 10, savedAt: 10, saved: 'saved', files: [], elsewhere: false,
};
const looseDraft: MailDraftView = {
  ...replyDraft, id: 'd2', message: '', kind: 'new', by: 'person', byName: null,
  subject: 'Presupuesto: dos dudas', text: 'Hola, Laura:\n\nMe quedan dos dudas.',
  toAll: [{ name: 'Laura', address: 'laura@norte.example' }], createdAt: 20, savedAt: 20,
};
const elsewhereReply: MailDraftView = {
  ...replyDraft, id: 'd3', by: 'account', byName: null, elsewhere: true,
  subject: 'Re: Factura de marzo', text: 'Adjunto la factura.', createdAt: 30, savedAt: 30,
};
const elsewhereNew: MailDraftView = {
  ...looseDraft, id: 'd4', elsewhere: true, subject: 'Notas de la reunión', text: 'Adjunto las notas.', createdAt: 40, savedAt: 40,
};
const staleDraft: MailDraftView = {
  ...looseDraft, id: 'd5', state: 'stale', subject: 'Notas de ayer', text: 'Esto ya no vale.', createdAt: 50, savedAt: 50,
};
const unknownDraft: MailDraftView = {
  ...looseDraft, id: 'd6', state: 'unknown', subject: 'Puede que saliera', text: 'No sabemos si salió.', createdAt: 60, savedAt: 60,
};
const staleReply: MailDraftView = {
  ...replyDraft, id: 'd7', state: 'stale', subject: 'Re: Presupuesto antiguo', text: 'Llegué tarde.', createdAt: 70, savedAt: 70,
};

let drafts: MailDraftView[] = [];
let replyAnswer: () => unknown = () => ({ to: { name: 'Bea', address: 'bea@example.net' }, sent: { recipients: 1 } });
const server = fakeServer({
  'GET /api/mail/inbox': inbox,
  'GET /api/mail/thread/t1': thread,
  'GET /api/mail/thread/m1': thread,
  'GET /api/mail/drafts': () => ({ drafts }),
  'GET /api/mail/accounts/a1/written': { addresses: ['laura@norte.example'] },
  'GET /api/mail/messages/m1/reply': {
    to: { name: 'Bea', address: 'bea@example.net' }, account: 'a1', from: 'ana@example.com', accountAddress: 'ana@example.com',
    replyToDiffers: false, subject: 'Re: Presupuesto de diciembre',
  },
  'POST /api/mail/drafts': (c: { body: Record<string, unknown> }) => {
    const body = c.body;
    const id = typeof body.id === 'string' ? body.id : 'd9';
    return { draft: { ...replyDraft, id, message: String(body.message ?? ''), kind: body.message ? 'reply' : 'new', text: String(body.text ?? ''), by: 'person', byName: null } };
  },
  'POST /api/mail/drafts/d2/send': { draft: { ...looseDraft, state: 'sent' }, sent: { recipients: 1 } },
  'POST /api/mail/drafts/d9/send': () => replyAnswer(),
  'POST /api/mail/drafts/d9/discard': { draft: { ...replyDraft, id: 'd9', state: 'discarded' } },
});

const { appState } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { MailScreen } = await import('../web/src/screens/MailScreen.tsx');
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

afterEach(async () => {
  await act(async () => { render(null, box); });
  const { mailAccount, mailDraftsView, mailFilter } = await import('../web/src/mail.ts');
  const { composeWindows } = await import('../web/src/components/mail/compose-store.ts');
  mailDraftsView.value = false;
  mailFilter.value = 'important';
  mailAccount.value = '';
  composeWindows.value = [];
  drafts = [];
  replyAnswer = () => ({ to: { name: 'Bea', address: 'bea@example.net' }, sent: { recipients: 1 } });
  server.calls.length = 0;
  location.hash = '';
  globalThis.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof matchMedia;
});

const wide = (on: boolean): void => {
  const before = globalThis.matchMedia;
  globalThis.matchMedia = ((q: string) => ({ ...before(q), matches: q === '(min-width: 900px)' ? on : before(q).matches })) as typeof matchMedia;
};
async function draw(): Promise<void> {
  location.hash = '#/mail';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(h(MailScreen, {}), box); });
  await settle(4);
}
const click = async (el: HTMLElement | null | undefined, what: string): Promise<void> => {
  assert.ok(el, what);
  await act(async () => { el.click(); });
  await settle();
};
const button = (root: ParentNode, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((b) => text(b) === label);
const rowOf = (root: ParentNode, needle: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-rows .ds-row')].find((b) => text(b).includes(needle));

async function openDrafts(): Promise<void> {
  wide(true);
  await draw();
  const nav = await until(() => [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-nav .ds-row')].find((b) => text(b).startsWith('Borradores')), 'the drafts entry');
  await click(nav, 'Borradores');
  await until(() => !!box.querySelector('.bt-mail-drafts'), 'the drafts list');
}

test('«Borradores» in the column lists the drafts with who prepared them and those written elsewhere', async () => {
  drafts = [replyDraft, looseDraft, elsewhereReply, elsewhereNew];
  await openDrafts();
  await until(() => box.querySelectorAll('.bt-mail-rows .ds-row').length === 4, 'the four drafts');
  const listed = text(box.querySelector('.bt-mail-rows')!);
  assert.match(listed, /Presupuesto: dos dudas/);
  assert.match(listed, /Lo preparó la sesión «Redactor»/, 'the session that left it is named');
  assert.match(listed, /Tiene adjuntos \(o Cco\): envíalo desde tu programa de correo/, 'a draft from elsewhere says so');
  assert.match(text(box), /Borradores\s*4/, 'the list says how many');
  assert.match(text(box.querySelector('.bt-mail-nav')!), /Borradores\s+4/, 'the column counts them');
});

test('a reply draft opens its thread with the window on its own row and its text', async () => {
  drafts = [replyDraft];
  await openDrafts();
  await click(rowOf(box, 'Re: Presupuesto de diciembre'), 'the reply draft');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await nextFrame();
  await settle(2);
  assert.equal(win.querySelector<HTMLInputElement>('input[placeholder="Para"]')!.value, 'bea@example.net');
  assert.equal(win.querySelector<HTMLInputElement>('input[placeholder="Asunto"]')!.value, 'Re: Presupuesto de diciembre');
  assert.match(win.querySelector<HTMLElement>('[role="textbox"]')!.innerHTML, /Gracias, Bea: te lo mando el jueves/);
  assert.equal(box.querySelector('.bt-mail-draft'), null, 'its card gives way to the window that has it');
});

test('a loose draft opens the compose window with its fields, and its saves name its id', async () => {
  drafts = [looseDraft];
  await openDrafts();
  await click(rowOf(box, 'Presupuesto: dos dudas'), 'the loose draft');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the compose window');
  assert.equal(win.querySelector<HTMLInputElement>('input[placeholder="Asunto"]')!.value, 'Presupuesto: dos dudas');
  assert.equal(win.querySelector<HTMLInputElement>('input[placeholder="Para"]')!.value, 'laura@norte.example', 'the field takes the address, not the name');
  await nextFrame();
  await settle(2);
  assert.match(win.querySelector<HTMLElement>('[role="textbox"]')!.innerHTML, /Me quedan dos dudas/);
  await click(button(win, 'Enviar'), 'Enviar');
  await until(() => server.to('POST /api/mail/drafts').length === 1, 'the save before sending');
  const saved = server.to('POST /api/mail/drafts')[0]!.body as { id?: string; key?: string };
  assert.equal(saved.id, 'd2', 'it edits the draft it opened');
  assert.equal(saved.key, undefined, 'not another row under a new key');
});

test('un borrador con adjuntos abre la ventana con sus ficheros, aunque sea una respuesta', async () => {
  drafts = [{ ...replyDraft, id: 'd8', files: [{ id: 'att-1', name: 'presupuesto.pdf', size: 2_048, type: 'application/pdf' }] }];
  await openDrafts();
  await click(rowOf(box, 'Re: Presupuesto de diciembre'), 'the reply draft with files');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the compose window');
  const chip = await until(() => win.querySelector('.ds-chip'), 'the file of the draft');
  assert.match(text(chip), /presupuesto\.pdf · 2 KB/);
  assert.equal(win.querySelector('[placeholder="Para"]') !== null, true);
});

test('a draft written elsewhere with attachments is shown whole, with no «Enviar» nor «Editar»', async () => {
  drafts = [elsewhereNew];
  await openDrafts();
  await click(rowOf(box, 'Notas de la reunión'), 'the draft from elsewhere');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the compose window');
  assert.match(text(win), /Tiene adjuntos \(o Cco\): envíalo desde tu programa de correo/, 'the warning');
  assert.equal(button(win, 'Enviar'), undefined, 'no send');
  assert.equal(button(win, 'Redactar'), undefined, 'no AI edit');
  assert.equal(win.querySelector<HTMLElement>('[role="textbox"]')!.getAttribute('aria-readonly'), 'true', 'the text is read, not edited');
  assert.equal(win.querySelector<HTMLInputElement>('input[placeholder="Para"]')!.disabled, true);
  assert.ok(button(win, 'Descartar'), 'it can still leave Battuta');
});

test('the window of a reply saves its text as a draft with the same key it sends with', async () => {
  await wide(true);
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
  await click(rowOf(box, 'Presupuesto de diciembre'), 'the thread');
  await until(() => !!box.querySelector('.bt-mail-message'), 'the reader');
  await click(button(box.querySelector<HTMLElement>('.bt-mail-message')!, 'Responder'), 'Responder');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => win.querySelector<HTMLElement>('.bt-mail-rich-text'), 'the text of the message');
  await act(async () => { editor.innerHTML = '<p>Vale, te lo mando.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  await click(button(win, 'Enviar'), 'Enviar');
  await until(() => server.to('POST /api/mail/drafts/d9/send').length === 1, 'the reply leaves');
  const draftBody = server.to('POST /api/mail/drafts')[0]!.body as { key: string; message: string; text: string };
  assert.equal(draftBody.message, 'm1');
  assert.match(draftBody.key, /^[0-9a-f]{32}$/);
  assert.match(draftBody.text, /^Vale, te lo mando\./);
  assert.equal((server.to('POST /api/mail/drafts')[0]!.body as { id?: string }).id, undefined, 'written under its opening key, not under an id');
});

test('«Descartar» in the window of a reply leaves the account’s Drafts folder without it', async () => {
  drafts = [replyDraft];
  server.routes['POST /api/mail/drafts/d1/discard'] = { draft: { ...replyDraft, state: 'discarded' } };
  await openDrafts();
  await click(rowOf(box, 'Re: Presupuesto de diciembre'), 'the reply draft');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await settle(2);
  await click(button(win, 'Descartar'), 'Descartar');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closes');
  assert.equal(server.to('POST /api/mail/drafts/d1/discard').length, 1, 'the draft leaves the account too');
});

test('the X of a reply\'s window saves the text before closing it', async () => {
  await wide(true);
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
  await click(rowOf(box, 'Presupuesto de diciembre'), 'the thread');
  await until(() => !!box.querySelector('.bt-mail-message'), 'the reader');
  await click(button(box.querySelector<HTMLElement>('.bt-mail-message')!, 'Responder'), 'Responder');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => win.querySelector<HTMLElement>('.bt-mail-rich-text'), 'the text of the message');
  await act(async () => { editor.innerHTML = '<p>Hola, Bea: lo miro y te digo.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  // No quiet three seconds: the X itself waits for the save.
  await click(win.querySelector<HTMLButtonElement>('button[aria-label="Cerrar"]'), 'the X');
  await until(() => server.to('POST /api/mail/drafts').length === 1, 'the save on close');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closes');
  const saved = server.to('POST /api/mail/drafts')[0]!.body as { text: string; message: string };
  assert.match(saved.text, /^Hola, Bea: lo miro y te digo\./);
  assert.equal(saved.message, 'm1');
});

test('un borrador obsoleto o con resultado desconocido se abre solo para leer, con su aviso', async () => {
  drafts = [staleDraft, unknownDraft, staleReply];
  await openDrafts();
  await until(() => box.querySelectorAll('.bt-mail-rows .ds-row').length === 3, 'the three drafts');

  await click(rowOf(box, 'Notas de ayer'), 'the stale draft');
  let win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the compose window');
  assert.match(text(win), /Este borrador se escribió antes de que llegara el último mensaje del hilo/, 'the stale warning');
  assert.equal(button(win, 'Enviar'), undefined, 'no send');
  assert.equal(win.querySelector<HTMLElement>('[role="textbox"]')!.getAttribute('aria-readonly'), 'true', 'the text is read only');
  await click(win.querySelector<HTMLButtonElement>('button[aria-label="Cerrar"]'), 'the window X');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the stale window closed');

  await click(rowOf(box, 'Puede que saliera'), 'the unknown draft');
  win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the compose window');
  assert.match(text(win), /El servidor no confirmó el envío/, 'the unknown warning');
  assert.equal(button(win, 'Enviar'), undefined, 'no send');
  await until(() => box.querySelector<HTMLInputElement>('input[placeholder="Para"]')?.disabled === true, 'the fields read only');
  await click(win.querySelector<HTMLButtonElement>('button[aria-label="Cerrar"]'), 'the window X');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the unknown window closed');

  await click(rowOf(box, 'Re: Presupuesto antiguo'), 'the stale reply');
  const stale = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'its window');
  assert.match(text(stale), /Este borrador se escribió antes de que llegara el último mensaje del hilo/, 'the window says why');
  assert.equal(button(stale, 'Enviar'), undefined, 'a stale reply is not sent from here');
  assert.equal(button(stale, 'Preparar borrador'), undefined, 'nor written again by the model');
});

test('a reply that may have gone out says so and offers no retry', async () => {
  await wide(true);
  await draw();
  await until(() => !!box.querySelector('.bt-mail-rows .ds-row'), 'the rows');
  await click(rowOf(box, 'Presupuesto de diciembre'), 'the thread');
  await until(() => !!box.querySelector('.bt-mail-message'), 'the reader');
  await click(button(box.querySelector<HTMLElement>('.bt-mail-message')!, 'Responder'), 'Responder');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => win.querySelector<HTMLElement>('.bt-mail-rich-text'), 'the text of the message');
  await act(async () => { editor.innerHTML = '<p>Hola, Bea: lo miro.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  replyAnswer = () => failure(502, 'unknown');
  await click(button(win, 'Enviar'), 'Enviar');
  await until(() => /No sabemos si salió/.test(text(win)), 'the unknown state');
  assert.equal(button(win, 'Reintentar'), undefined, 'no retry');
  assert.equal(server.to('POST /api/mail/drafts/d9/send').length, 1, 'it is not sent twice');
});
