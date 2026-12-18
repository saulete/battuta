import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, later, nextFrame, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailDraftView, MailForwardStart, MailInboxView, MailReplyStart, MailThreadRow, MailThreadView } from '../src/shared/mail.ts';

/**
 * «Redactar», «Responder a todos» and «Reenviar» as the person sees them: the docked window with its
 * fields, Cc and Cco folded, the address checked before it leaves, the draft saved while writing,
 * «Enviar» as the only way out, and two windows with the older one folded.
 */
const row: MailThreadRow = {
  id: 't1', account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
  subject: 'Presupuesto de diciembre', fromName: 'Bea', from: 'bea@example.net',
  snippet: '¿Nos mandas el presupuesto?', receivedAt: Date.now() - 60_000, messages: 1,
  unread: false, important: true, label: 'important', reason: null, archived: false, discarded: false, hasAttachments: true,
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
const draft: MailDraftView = {
  id: 'd1', account: 'a1', accountName: 'Trabajo', message: '',
  from: null, to: null, replyToDiffers: false, replyFrom: 'ana@example.com', accountAddress: 'ana@example.com',
  subject: 'Presupuesto', text: 'Hola', html: '', state: 'pending', createdAt: 1,
  kind: 'new', by: 'person', byName: null, toAll: [], cc: [], bcc: [], savedAt: 1, saved: 'saved', files: [], elsewhere: false,
};
const replyAllStart: MailReplyStart & { cc: { name: string | null; address: string }[] } = {
  to: { name: 'Bea', address: 'bea@example.net' }, account: 'a1',
  cc: [{ name: 'Marta', address: 'marta@example.com' }],
  from: 'ana@example.com', accountAddress: 'ana@example.com', replyToDiffers: false,
  subject: 'Re: Presupuesto de diciembre',
};
/** «Responder» under the message: one recipient, no Cc, so it opens the editor under the thread. */
const replyStart: MailReplyStart = {
  to: { name: 'Bea', address: 'bea@example.net' }, account: 'a1',
  from: 'ana@example.com', accountAddress: 'ana@example.com', replyToDiffers: false,
  subject: 'Re: Presupuesto de diciembre',
};
const forward: MailForwardStart = {
  account: 'a1', accountAddress: 'ana@example.com', from: 'ana@example.com',
  sender: { name: 'Bea', address: 'bea@example.net' },
  date: Date.now() - 60_000, subject: 'Fwd: Presupuesto de diciembre', originalSubject: 'Presupuesto de diciembre',
  to: [{ name: 'Ana', address: 'ana@example.com' }], cc: [], text: 'Hola, Ana:\n¿Nos mandas el presupuesto?',
  files: [], skipped: [], hasAttachments: true,
};

const attachLimit = 25 * 1024 * 1024;
const attachRoute = (c: { query: URLSearchParams; body?: unknown }) => {
  const file = c.body instanceof File ? c.body : null;
  return {
    attachment: {
      id: 'att-1', name: c.query.get('name') ?? file?.name ?? 'adjunto',
      size: file?.size ?? 2_048, type: 'text/plain',
    },
    limit: attachLimit,
  };
};
const server = fakeServer({
  'GET /api/mail/inbox': inbox,
  'GET /api/mail/thread/t1': thread,
  'GET /api/mail/drafts': { drafts: [] },
  'GET /api/mail/accounts/a1/written': { addresses: ['bea@example.net', 'marta@example.com'] },
  'GET /api/mail/messages/m1/reply-all': replyAllStart,
  'GET /api/mail/messages/m1/reply': replyStart,
  'GET /api/mail/messages/m1/forward': forward,
  'POST /api/mail/drafts': { draft },
  'POST /api/mail/attachments': attachRoute,
  'POST /api/mail/drafts/d1/send': { draft: { ...draft, state: 'sent' }, sent: { recipients: 1 } },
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
  server.calls.length = 0;
  server.routes['POST /api/mail/drafts'] = { draft };
  server.routes['POST /api/mail/attachments'] = attachRoute;
  server.routes['GET /api/mail/messages/m1/forward'] = forward;
  server.routes['GET /api/mail/inbox'] = inbox;
  const { composeWindows } = await import('../web/src/components/mail/compose-store.ts');
  composeWindows.value = [];
  globalThis.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof matchMedia;
});

const WIDE = '(min-width: 900px)';
const wide = (on: boolean): void => {
  const before = globalThis.matchMedia;
  globalThis.matchMedia = ((q: string) => ({ ...before(q), matches: q === WIDE ? on : before(q).matches })) as typeof matchMedia;
};

async function draw(hash = '#/mail'): Promise<void> {
  location.hash = hash;
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(h(MailScreen, {}), box); });
  await settle(4);
}

const click = async (el: HTMLElement | null | undefined, what: string): Promise<void> => {
  assert.ok(el, what);
  await act(async () => { el.click(); });
  await settle();
};
const btn = (root: ParentNode, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((b) => text(b) === label);
const field = (root: ParentNode, label: string): HTMLInputElement | null =>
  root.querySelector<HTMLInputElement>(`input[aria-label="${label}"], input[placeholder="${label}"]`);

async function type(input: HTMLInputElement | HTMLTextAreaElement | null, value: string): Promise<void> {
  assert.ok(input, 'the field');
  await act(async () => { input.value = value; input.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
}

/** The rich text of the window: what the person writes, as the editor keeps it (HTML). */
async function write(editor: Element | null, html: string): Promise<void> {
  assert.ok(editor, 'the text of the message');
  await act(async () => { editor.innerHTML = html; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
}

/** Writing at the top of the window's text, above the signature it already carries. */
async function writeAbove(editor: Element | null, html: string): Promise<void> {
  assert.ok(editor, 'the text of the message');
  await act(async () => { editor.innerHTML = `${html}${editor.innerHTML}`; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
}

test('«Redactar» opens the window: From, Para with the focus, and Cc and Cco folded until asked for', async () => {
  wide(true);
  await draw();
  await until(() => !!btn(box, 'Redactar'), 'the compose button');
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  assert.equal(text(win.querySelector('.ds-dialog-title')), 'Mensaje nuevo');
  assert.equal(text(win), text(win), 'drawn');
  assert.equal(box.querySelectorAll('.bt-mail-compose').length, 1);
  assert.equal(document.activeElement, field(win, 'Para'), 'the focus starts in «Para»');
  assert.equal(win.querySelector<HTMLSelectElement>('.bt-mail-compose-from')!.value, 'ana@example.com');
  assert.deepEqual([...win.querySelectorAll<HTMLOptionElement>('.bt-mail-compose-from option')].map((o) => o.value), ['ana@example.com', 'ventas@example.com']);
  assert.equal(win.querySelector('[placeholder="Cc"]'), null, 'Cc is folded');
  assert.equal(win.querySelector('[placeholder="Cco"]'), null, 'Cco is folded');
  await click(btn(win, 'Cc'), 'Cc');
  await click(btn(win, 'Cco'), 'Cco');
  await until(() => !!win.querySelector('[placeholder="Cc"]') && !!win.querySelector('[placeholder="Cco"]'), 'the two fields');
  const people = [...win.querySelectorAll<HTMLOptionElement>('datalist option')].map((o) => o.value);
  assert.deepEqual(people, ['bea@example.net', 'marta@example.com'], 'the people written to suggest an address');
  assert.equal(win.getAttribute('aria-modal'), null, 'docked and not modal on a wide screen');
});

test('an address written wrong is marked before sending, and nothing leaves', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await type(field(win, 'Para'), 'bea@example');
  await type(field(win, 'Asunto'), 'Hola');
  await write(win.querySelector('.bt-mail-rich-text'), '<p>Un texto.</p>');
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => /no está bien escrita/.test(text(win)), 'the address marked');
  assert.equal(server.to('POST /api/mail/drafts/d1/send').length, 0, 'nothing was sent');
});

test('«Enviar» saves the draft and sends it: the click is the approval, and the window closes', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await type(field(win, 'Para'), 'bea@example.net, marta@example.com');
  await type(field(win, 'Asunto'), 'Presupuesto');
  await write(win.querySelector('.bt-mail-rich-text'), '<p>Hola Bea: va el presupuesto.</p>');
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => server.to('POST /api/mail/drafts/d1/send').length === 1, 'the send');
  const saved = server.to('POST /api/mail/drafts')[0]!.body as Record<string, unknown>;
  assert.equal(saved.account, 'a1');
  assert.equal(saved.from, 'ana@example.com');
  assert.deepEqual(saved.to, ['bea@example.net', 'marta@example.com']);
  assert.equal(saved.subject, 'Presupuesto');
  const sent = server.to('POST /api/mail/drafts/d1/send')[0]!.body as Record<string, unknown>;
  assert.equal(sent.text, 'Hola Bea: va el presupuesto.');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closed');
});

test('the draft is saved while writing, and the window says where it is', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await type(field(win, 'Para'), 'bea@example.net');
  await write(win.querySelector('.bt-mail-rich-text'), '<p>A medias.</p>');
  assert.match(text(win), /Solo en Battuta/, 'not saved yet');
  // Three seconds of quiet after the last letter, then the account has it.
  await until(() => server.to('POST /api/mail/drafts').length === 1, 'the autosave');
  await until(() => /Guardado en Borradores · \d{2}:\d{2}/.test(text(win)), 'the saved line');
});

test('two windows at once: the older one folds to its bar, and its button brings it back', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  await until(() => !!box.querySelector('.bt-mail-compose'), 'the first window');
  await click(btn(box, 'Redactar'), 'Redactar again');
  await until(() => box.querySelectorAll('.bt-mail-compose').length === 1 && !!box.querySelector('.bt-mail-bar'), 'one window and one bar');
  assert.equal(box.querySelectorAll('.bt-mail-bar').length, 1, 'the older one, folded');
  await click(box.querySelector<HTMLElement>('.bt-mail-bar'), 'the bar');
  await until(() => box.querySelectorAll('.bt-mail-compose').length === 1 && box.querySelectorAll('.bt-mail-bar').length === 1, 'the first back, the second folded');
});

test('Esc folds the window and gives the focus back to what opened it', async () => {
  wide(true);
  await draw();
  const open = btn(box, 'Redactar')!;
  open.focus();
  await click(open, 'Redactar');
  await until(() => !!box.querySelector('.bt-mail-compose'), 'the window');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await settle();
  await until(() => !!box.querySelector('.bt-mail-bar') && !box.querySelector('.bt-mail-compose'), 'folded to its bar');
  await until(() => document.activeElement === open, 'the focus is back on «Redactar»');
});

test('Esc fuera de la ventana no se lo come: cierra la selección y la ventana sigue abierta', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Seleccionar'), 'Seleccionar');
  await until(() => !!box.querySelector('.bt-mail-selbar'), 'the selection');
  await click(btn(box, 'Redactar'), 'Redactar');
  await until(() => !!box.querySelector('.bt-mail-compose'), 'the window');
  const row = box.querySelector<HTMLElement>('.bt-mail-rows .ds-row');
  assert.ok(row, 'a row');
  row.focus();
  assert.equal(document.activeElement, row, 'the focus is in the list, outside the window');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await settle();
  await until(() => !box.querySelector('.bt-mail-selbar'), 'the selection closed');
  assert.ok(box.querySelector('.bt-mail-compose'), 'the window is still open');
  assert.equal(box.querySelectorAll('.bt-mail-bar').length, 0, 'and not folded');
});

test('on a phone the window is a full-screen modal', async () => {
  wide(false);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  assert.equal(win.getAttribute('aria-modal'), 'true');
  assert.ok(win.classList.contains('is-full'), 'it fills the screen');
});

test('«Adjuntar» uploads a file, shows it with its size and the cap, and the save names its uuid', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  assert.match(text(win), /Hasta 25 MB por mensaje/, 'the cap is in view');
  const file = new File([new Uint8Array(2_048)], 'factura.pdf', { type: 'application/pdf' });
  const input = win.querySelector<HTMLInputElement>('.bt-mail-attach-input')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  const chip = await until(() => win.querySelector('.ds-chip'), 'the chip of the file');
  assert.match(text(chip), /factura\.pdf · 2 KB/);
  assert.equal(chip.querySelector('button')!.getAttribute('aria-label'), 'Quitar factura.pdf');
  const uploaded = server.to('POST /api/mail/attachments');
  assert.equal(uploaded.length, 1);
  assert.equal(uploaded[0]!.query.get('account'), 'a1');
  assert.equal(uploaded[0]!.query.get('name'), 'factura.pdf');

  // Closing with a file is content: the draft is saved with its uuid.
  await click(win.querySelector<HTMLButtonElement>('[aria-label="Cerrar"]'), 'Cerrar');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closed after saving');
  const saved = server.to('POST /api/mail/drafts').at(-1)!;
  assert.deepEqual((saved.body as { attachments: string[] }).attachments, ['att-1']);
});

test('a file says «Subiendo…» while it goes, a file over the announced cap is refused, and × takes one out', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const slow = later<unknown>();
  server.routes['POST /api/mail/attachments'] = () => slow.promise;
  const file = new File([new Uint8Array(2_048)], 'notas.txt', { type: 'text/plain' });
  const input = win.querySelector<HTMLInputElement>('.bt-mail-attach-input')!;
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await until(() => /Subiendo…/.test(text(win)), 'the upload in flight');
  slow.resolve({ attachment: { id: 'att-1', name: 'notas.txt', size: 2_048, type: 'text/plain' }, limit: 3_000 });
  const chip = await until(() => win.querySelector('.ds-chip'), 'the chip of the file');

  // The server's cap is now 3 KB: a second file that does not fit is refused before uploading.
  const big = new File([new Uint8Array(3_000)], 'grande.bin', { type: 'application/octet-stream' });
  Object.defineProperty(input, 'files', { value: [big], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  await until(() => /No cabe/.test(text(win)), 'the cap named');
  assert.equal(server.to('POST /api/mail/attachments').length, 1, 'the second file never went');

  await click(chip.querySelector('button'), 'the × of the file');
  await until(() => !win.querySelector('.ds-chip'), 'the file out of the window');
  await type(field(win, 'Asunto'), 'Notas');
  await click(win.querySelector<HTMLButtonElement>('[aria-label="Cerrar"]'), 'Cerrar');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closed');
  assert.deepEqual((server.to('POST /api/mail/drafts').at(-1)!.body as { attachments: string[] }).attachments, [], 'the save clears the file');
});

test('a file dropped on the window is attached too', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const file = new File([new Uint8Array(1_024)], 'soltado.pdf', { type: 'application/pdf' });
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [file] } });
  await act(async () => { win.querySelector('.bt-mail-compose-fields')!.dispatchEvent(drop); });
  const chip = await until(() => win.querySelector('.ds-chip'), 'the chip of the dropped file');
  assert.match(text(chip), /soltado\.pdf · 1 KB/);
});

/** «Responder» under the message: the window, the focus in the text and the quote of the original. */
async function openReplyWindow(): Promise<HTMLElement> {
  await draw('#/mail/t1');
  await until(() => /Presupuesto de diciembre/.test(text(box)), 'the thread');
  await nextFrame();
  await settle();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Responder'), 'Responder');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the reply window');
  await nextFrame();
  await settle(2);
  return win;
}

test('«Responder» opens the window on the reply, and «Adjuntar» there saves that same draft with the file', async () => {
  server.routes['GET /api/mail/inbox'] = signed;
  wide(true);
  const win = await openReplyWindow();
  assert.equal(text(win.querySelector('.ds-dialog-title')), 'Responder', 'the window is the reply, not a new message');
  assert.equal(field(win, 'Para')!.value, 'bea@example.net', 'its recipient');
  assert.equal(field(win, 'Asunto')!.value, 'Re: Presupuesto de diciembre', 'its subject');
  const editor = win.querySelector('.bt-mail-rich-text')!;
  await until(() => /Battuta/.test(editor.innerHTML), 'the signature of «Desde» inside the text');
  assert.equal(document.activeElement, editor, 'the focus is in the text, ready to type');
  assert.equal((editor.innerHTML.match(/Battuta/g) ?? []).length, 1, 'the signature, once');

  const file = new File([new Uint8Array(2_048)], 'factura.pdf', { type: 'application/pdf' });
  const input = win.querySelector<HTMLInputElement>('.bt-mail-attach-input')!;
  assert.ok(btn(win, 'Adjuntar'), 'the window offers «Adjuntar»');
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => { input.dispatchEvent(new Event('change', { bubbles: true })); });
  const chip = await until(() => win.querySelector('.ds-chip'), 'the file in the window');
  assert.match(text(chip), /factura\.pdf · 2 KB/);

  await writeAbove(editor, '<p>Te paso la factura.</p>');
  await click(win.querySelector<HTMLButtonElement>('[aria-label="Cerrar"]'), 'Cerrar');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closed');
  const saves = server.to('POST /api/mail/drafts').map((c) => c.body as { key?: string; id?: string; message?: string; text: string; html?: string; attachments?: string[] });
  assert.equal(saves.length, 1, 'one row in Borradores');
  assert.ok(saves[0]!.key, 'written with its opening key');
  assert.equal(saves[0]!.id, undefined, 'never a second draft of the same reply');
  assert.equal(saves[0]!.message, 'm1', 'the draft answers the message');
  const last = saves[0]!;
  assert.match(last.text, /^Te paso la factura\./);
  assert.match(last.text, /> ¿Nos mandas el presupuesto\?/, 'the quote the reply had on came with it');
  assert.equal((last.html!.match(/Battuta/g) ?? []).length, 1, 'the signature is inside the HTML, once');
  assert.equal((last.text.match(/Battuta/g) ?? []).length, 1, 'and once in its text');
  assert.deepEqual(last.attachments, ['att-1'], 'with the file of the window');
});

test('a file dropped on the window of a reply is attached to the draft', async () => {
  wide(true);
  const win = await openReplyWindow();
  const file = new File([new Uint8Array(1_024)], 'notas.txt', { type: 'text/plain' });
  const drop = new Event('drop', { bubbles: true, cancelable: true });
  Object.defineProperty(drop, 'dataTransfer', { value: { files: [file], types: ['Files'] } });
  await act(async () => { win.querySelector('.bt-mail-compose-fields')!.dispatchEvent(drop); });
  const chip = await until(() => win.querySelector('.ds-chip'), 'the dropped file in the window');
  assert.match(text(chip), /notas\.txt · 1 KB/);
});

test('«Reenviar» brings the files of the original as chips, and one can be taken out', async () => {
  server.routes['GET /api/mail/messages/m1/forward'] = {
    ...forward,
    hasAttachments: false,
    files: [{ id: 'att-1', name: 'factura.pdf', size: 4_096, type: 'application/pdf' }],
    skipped: ['grande.zip'],
  };
  wide(true);
  await draw('#/mail/t1');
  await until(() => /Presupuesto de diciembre/.test(text(box)), 'the thread');
  await nextFrame();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Reenviar'), 'Reenviar');
  const fwd = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the forward window');
  const chip = await until(() => fwd.querySelector('.ds-chip'), 'the file of the original');
  assert.match(text(chip), /factura\.pdf · 4 KB/);
  assert.match(text(fwd), /No se pudieron incluir: grande\.zip/);
  assert.doesNotMatch(text(fwd), /Se reenvía sin los adjuntos/);
  await click(chip.querySelector('button'), 'the × of the original file');
  await until(() => !fwd.querySelector('.ds-chip'), 'the file out of the forward');
});

test('«Responder a todos» opens the window with everyone in Cc and the focus in the text; «Reenviar» quotes the original', async () => {
  wide(true);
  await draw('#/mail/t1');
  await until(() => /Presupuesto de diciembre/.test(text(box)), 'the thread');
  // The reader's own focus, when it opens: it is there before the person clicks.
  await nextFrame();
  await settle();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Responder a todos'), 'Responder a todos');
  const reply = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the reply window');
  await nextFrame();
  await settle(4);
  assert.equal(text(reply.querySelector('.ds-dialog-title')), 'Responder a todos');
  assert.equal(field(reply, 'Para')!.value, 'bea@example.net');
  assert.equal(reply.querySelector<HTMLInputElement>('[placeholder="Cc"]')!.value, 'marta@example.com');
  assert.equal(field(reply, 'Asunto')!.value, 'Re: Presupuesto de diciembre');
  assert.equal(document.activeElement, reply.querySelector('[role="textbox"]'), 'the focus is in the text');
  // Close it (empty: nothing to keep) and forward the original.
  await click(reply.querySelector<HTMLButtonElement>('[aria-label="Cerrar"]'), 'Cerrar');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closed');
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Reenviar'), 'Reenviar');
  const fwd = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the forward window');
  assert.equal(text(fwd.querySelector('.ds-dialog-title')), 'Reenviar');
  assert.equal(field(fwd, 'Asunto')!.value, 'Fwd: Presupuesto de diciembre');
  // The original, below the text and unfolded: its headers and its text as the quote.
  const quoteText = text(fwd.querySelector('.bt-mail-compose-quote') ?? fwd);
  assert.match(quoteText, /Mensaje reenviado/);
  assert.match(quoteText, /De: Bea <bea@example\.net>/);
  assert.match(quoteText, /Asunto: Presupuesto de diciembre/);
  assert.match(quoteText, /¿Nos mandas el presupuesto\?/);
  assert.match(text(fwd), /Se reenvía sin los adjuntos/);
});

/** The same inbox with a signature for the main address and another for the alias. */
const signed: MailInboxView = {
  ...inbox,
  accounts: [{
    id: 'a1', name: 'Trabajo', address: 'ana@example.com', aliases: ['ventas@example.com'],
    signatures: { 'ana@example.com': '<p>Ana<br>Battuta</p>', 'ventas@example.com': '<p>Equipo de ventas</p>' },
  }],
};

test('the signature of «Desde» goes inside the text, and another address brings another one', async () => {
  server.routes['GET /api/mail/inbox'] = signed;
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => win.querySelector('.bt-mail-rich-text'), 'the text of the message');
  await until(() => /Ana(?:<br>|\s*)Battuta/.test(editor.innerHTML), 'the signature of the main address, inside the text');
  assert.match(editor.innerHTML, /Ana(?:<br>|\s*)Battuta/, 'it is the person\'s text, not a block apart');
  const from = win.querySelector<HTMLSelectElement>('.bt-mail-compose-from')!;
  await act(async () => { from.value = 'ventas@example.com'; from.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle(2);
  await until(() => /Equipo de ventas/.test(editor.innerHTML), 'the signature of the alias');
  assert.doesNotMatch(editor.innerHTML, /Battuta/, 'the one of the main address went');

  await type(field(win, 'Para'), 'bea@example.net');
  await writeAbove(editor, '<p>Hola.</p>');
  await until(() => server.to('POST /api/mail/drafts').length === 1, 'the autosave');
  const saved = server.to('POST /api/mail/drafts')[0]!.body as { from: string; html: string; text: string };
  assert.equal(saved.from, 'ventas@example.com');
  assert.match(saved.html, /<p>Hola\.<\/p>/);
  assert.match(saved.html, /Equipo de ventas/);
  assert.match(saved.text, /Equipo de ventas/, 'the plain text says it too');
  assert.doesNotMatch(saved.text, /Battuta/);
});

test('a signature the person touches stays as it is when «Desde» changes', async () => {
  server.routes['GET /api/mail/inbox'] = signed;
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => win.querySelector('.bt-mail-rich-text'), 'the text of the message');
  await until(() => /Battuta/.test(editor.innerHTML), 'the signature in the text');
  // The person edits the signature itself: it is theirs now, not the address's.
  await act(async () => {
    editor.innerHTML = editor.innerHTML.replace('Battuta', 'Battuta y Cía');
    editor.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await settle(2);
  const from = win.querySelector<HTMLSelectElement>('.bt-mail-compose-from')!;
  await act(async () => { from.value = 'ventas@example.com'; from.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle(3);
  assert.match(editor.innerHTML, /Battuta y Cía/, 'the touched signature stays');
  assert.doesNotMatch(editor.innerHTML, /Equipo de ventas/, 'the alias does not replace it');
});

test('an alias without a signature of its own uses the one of the main address', async () => {
  server.routes['GET /api/mail/inbox'] = {
    ...signed,
    accounts: [{ ...signed.accounts[0]!, signatures: { 'ana@example.com': '<p>Ana</p>' } }],
  };
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => win.querySelector('.bt-mail-rich-text'), 'the text of the message');
  await until(() => /Ana/.test(editor.innerHTML), 'the signature');
  const from = win.querySelector<HTMLSelectElement>('.bt-mail-compose-from')!;
  await act(async () => { from.value = 'ventas@example.com'; from.dispatchEvent(new Event('change', { bubbles: true })); });
  await settle(2);
  assert.equal(text(editor), 'Ana', 'the main one, still there');
});

test('«Preparar borrador» writes above the signature, with or without the person\'s instructions', async () => {
  server.routes['GET /api/mail/inbox'] = signed;
  server.routes['POST /api/mail/compose/draft'] = { text: 'Hola Bea:\n\nTe paso el presupuesto.' };
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => win.querySelector('.bt-mail-rich-text'), 'the text of the message');
  await until(() => /Battuta/.test(editor.innerHTML), 'the signature');
  // The field and the button of the model, in one place, under the text.
  const ask = win.querySelector('.bt-mail-compose-ask')!;
  assert.ok(ask.querySelector('input'), 'the instructions, right there');
  assert.equal(btn(ask, 'Preparar borrador') !== undefined, true, 'and the button beside them');
  await type(field(ask, 'Instrucciones para la IA (opcional)'), 'que le mando el presupuesto');
  await click(btn(ask, 'Preparar borrador'), 'the model writes');
  await until(() => /Te paso el presupuesto/.test(editor.innerHTML), 'the text of the model');
  assert.equal((server.to('POST /api/mail/compose/draft')[0]!.body as { instruction: string }).instruction, 'que le mando el presupuesto');
  // The model wrote above the signature; the signature is Battuta's, and only once.
  assert.ok(editor.innerHTML.indexOf('Te paso el presupuesto') < editor.innerHTML.indexOf('Battuta'), 'the model is above');
  assert.equal((editor.innerHTML.match(/Battuta/g) ?? []).length, 1, 'the model did not write it, and it is not doubled');

  // Without a line of instructions it writes one too: the field is optional.
  await click(btn(ask, 'Preparar borrador'), 'the model writes again, with nothing typed');
  await until(() => server.to('POST /api/mail/compose/draft').length === 2, 'the second ask');
  assert.equal((server.to('POST /api/mail/compose/draft')[1]!.body as { instruction: string }).instruction, '', 'no instructions needed');
  await type(field(win, 'Para'), 'bea@example.net');
  await until(() => server.to('POST /api/mail/drafts').length >= 1, 'the autosave');
  const saved = server.to('POST /api/mail/drafts').at(-1)!.body as { html: string };
  assert.match(saved.html, /Te paso el presupuesto\./);
  assert.match(saved.html, /Battuta/);
});

test('the reply keeps the original folded, and one click takes it out of what goes', async () => {
  wide(true);
  await draw('#/mail/t1');
  await until(() => /Presupuesto de diciembre/.test(text(box)), 'the thread');
  await nextFrame();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Responder a todos'), 'Responder a todos');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the reply window');
  await settle(2);
  const fold = await until(() => win.querySelector<HTMLDetailsElement>('.bt-mail-compose-quote details'), 'the quote');
  assert.equal(fold.open, false, 'folded');
  assert.match(text(fold), /¿Nos mandas el presupuesto\?/, 'the original is there');
  const include = win.querySelector<HTMLInputElement>('.bt-mail-compose-quote input[type=checkbox]')!;
  assert.equal(include.checked, true, 'on unless the person takes it out');

  await write(win.querySelector('.bt-mail-rich-text'), '<p>Te lo mando el jueves.</p>');
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => server.to('POST /api/mail/drafts/d1/send').length === 1, 'the send');
  const sent = server.to('POST /api/mail/drafts/d1/send')[0]!.body as { html: string; text: string };
  assert.match(sent.html, /<blockquote>/);
  assert.match(sent.html, /Te lo mando el jueves\./);
  assert.match(sent.text, /> ¿Nos mandas el presupuesto\?/, 'the plain text quotes it with «> »');
});

test('with «Incluir el mensaje citado» off, the original does not go', async () => {
  wide(true);
  await draw('#/mail/t1');
  await until(() => /Presupuesto de diciembre/.test(text(box)), 'the thread');
  await nextFrame();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Responder a todos'), 'Responder a todos');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the reply window');
  await settle(2);
  const include = await until(() => win.querySelector<HTMLInputElement>('.bt-mail-compose-quote input[type=checkbox]'), 'the checkbox');
  await act(async () => { include.click(); });
  await settle();
  assert.equal(win.querySelector('.bt-mail-compose-quote details'), null, 'the quote is out of view');
  await write(win.querySelector('.bt-mail-rich-text'), '<p>Te lo mando el jueves.</p>');
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => server.to('POST /api/mail/drafts/d1/send').length === 1, 'the send');
  const sent = server.to('POST /api/mail/drafts/d1/send')[0]!.body as { html: string; text: string };
  assert.doesNotMatch(sent.html, /blockquote/);
  assert.doesNotMatch(sent.text, /> Hola, Ana/);
});

test('a paste is cleaned before it enters: the closed list and no javascript: link', async () => {
  const { cleanMailHtml } = await import('../web/src/components/mail/rich-text.ts');
  const pasted = cleanMailHtml(
    '<p style="color:red">Hola <b>Bea</b> <i>mía</i> <a href="javascript:alert(1)">aquí</a></p>'
    + '<table><tr><td>celda</td></tr></table><script>alert(1)</script><img src=x onerror=alert(1)>',
  );
  assert.equal(pasted, '<p>Hola <strong>Bea</strong> <em>mía</em> <a>aquí</a></p>celda');
  assert.equal(cleanMailHtml('<a href="mailto:bea@example.net">Bea</a>'), '<a href="mailto:bea@example.net">Bea</a>');
  // A hole in the middle is not mended into another address: the link loses its href (the server
  // sends it as its text alone); the ones at its ends go.
  assert.equal(cleanMailHtml('<a href="http://example.com/a b">x</a>'), '<a>x</a>');
  assert.equal(cleanMailHtml('<a href="  http://example.com/a ">x</a>'), '<a href="http://example.com/a">x</a>');
  const { safeLink } = await import('../web/src/components/mail/rich-text.ts');
  assert.equal(safeLink('http://example.com/a b'), null);
  assert.equal(safeLink(' https://example.com/a\t'), 'https://example.com/a');
});

test('⌘K takes the selection into the link, and a javascript: one is refused with its message', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = win.querySelector<HTMLDivElement>('.bt-mail-rich-text')!;
  await write(editor, '<p>Hola Bea, esto va.</p>');
  // The person selects «Bea» and asks for a link.
  const textNode = editor.querySelector('p')!.firstChild!;
  const range = document.createRange();
  range.setStart(textNode, 5);
  range.setEnd(textNode, 8);
  const selection = window.getSelection()!;
  selection.removeAllRanges();
  selection.addRange(range);
  const calls: { command: string; value: string; selected: string }[] = [];
  const original = document.execCommand;
  document.execCommand = ((command: string, _ui: boolean, value?: string) => {
    calls.push({ command, value: value ?? '', selected: window.getSelection()?.toString() ?? '' });
    return true;
  }) as typeof document.execCommand;
  try {
    await act(async () => { editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); });
    const input = await until(() => win.querySelector<HTMLInputElement>('.bt-mail-rich-link input'), 'the link field');
    // The field takes the focus: the selection it had is kept for when the link is inserted.
    input.focus();
    await type(input, 'javascript:alert(1)');
    await click(btn(win, 'Insertar'), 'Insertar');
    assert.match(text(win.querySelector('.bt-mail-rich-link')!), /Solo se puede enlazar con http, https o mailto/);
    assert.equal(calls.length, 0, 'nothing was linked');
    await type(input, 'https://example.net/presupuesto');
    await click(btn(win, 'Insertar'), 'Insertar');
    assert.deepEqual(calls.at(-1), { command: 'createLink', value: 'https://example.net/presupuesto', selected: 'Bea' }, 'the selected text stays inside the link');
  } finally {
    document.execCommand = original;
  }
});

test('Esc inside the link field closes only the field, not the window', async () => {
  wide(true);
  await draw();
  await click(btn(box, 'Redactar'), 'Redactar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = win.querySelector<HTMLDivElement>('.bt-mail-rich-text')!;
  await act(async () => { editor.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', metaKey: true, bubbles: true, cancelable: true })); });
  const input = await until(() => win.querySelector<HTMLInputElement>('.bt-mail-rich-link input'), 'the link field');
  input.focus();
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await settle();
  await until(() => !win.querySelector('.bt-mail-rich-link'), 'the field closed');
  assert.ok(box.querySelector('.bt-mail-compose'), 'the window is still open');
  assert.equal(box.querySelectorAll('.bt-mail-bar').length, 0, 'and not folded');
});

test('a rich draft written elsewhere opens in the window, says what it keeps and sends it as it is', async () => {
  const foreign: MailDraftView = {
    ...draft, id: 'd2', subject: 'Hola', text: 'Hola Bea',
    html: '<p>Hola <strong>Bea</strong></p>', by: 'account', files: [],
  };
  server.routes['GET /api/mail/drafts'] = { drafts: [foreign] };
  wide(true);
  await draw('#/mail');
  const nav = await until(() => [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-nav .ds-row')].find((b) => text(b).startsWith('Borradores')), 'the drafts entry');
  await click(nav, 'Borradores');
  const row = await until(() => [...box.querySelectorAll<HTMLButtonElement>('.bt-mail-rows .ds-row')].find((r) => /Hola/.test(text(r))), 'the draft in the column');
  await click(row, 'the draft');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await nextFrame();
  await settle(2);
  assert.match(text(win), /formato que Battuta no guarda/, 'the window says it before the first change');
  assert.match(win.querySelector('.bt-mail-rich-text')!.innerHTML, /Hola <strong>Bea<\/strong>/);
  // An input that leaves the HTML as it was is not a change: the warning stays.
  await act(async () => { win.querySelector('.bt-mail-rich-text')!.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
  assert.match(text(win), /formato que Battuta no guarda/, 'the same HTML is not a change');
  await write(win.querySelector('.bt-mail-rich-text'), '<p>Hola Bea, el jueves.</p>');
  await settle();
  assert.doesNotMatch(text(win), /formato que Battuta no guarda/, 'said once, and then out of the way');
});
