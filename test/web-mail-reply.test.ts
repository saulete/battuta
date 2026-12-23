import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailDraftView, MailInboxView, MailReplyStart, MailThreadRow, MailThreadView } from '../src/shared/mail.ts';

/**
 * «Responder» since the reply is written in the window: the same window as «Responder a todos», with
 * the one recipient, the quote on and the signature of «Desde» inside the text; «Enviar» saves the
 * draft in the account and sends that same row. «✦ Preparar borrador» opens it and asks the model
 * without waiting for instructions, and the automatic draft's «Editar» opens it on its own row.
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
    id: 'm1', fromName: 'Bea', from: 'bea@example.net', to: [], subject: row.subject,
    receivedAt: row.receivedAt, text: 'Hola, Ana:\n¿Nos mandas el presupuesto?', snippet: '',
    hasHtml: false, hasRemote: false, attachments: [], important: true, unread: false,
  }],
  canDraft: true,
};
const inbox: MailInboxView = {
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com', aliases: ['ventas@example.com'] }],
  threads: [row],
  review: { rows: [], total: 0, failure: null },
  classifyError: null, filter: 'important', folders: [], unread: 0, unreadByAccount: {}, hasMore: false,
  updatedAt: Date.now(), model: true, criteria: true, sync: {},
};
const start: MailReplyStart = {
  to: { name: 'Presupuestos', address: 'presupuestos@example.org' }, account: 'a1',
  from: 'ana@example.com', accountAddress: 'ana@example.com',
  replyToDiffers: true, subject: 'Re: Presupuesto de diciembre',
};
const draft: MailDraftView = {
  id: 'd1', account: 'a1', accountName: 'Trabajo', message: 'm1',
  from: { name: 'Bea', address: 'bea@example.net' }, to: { name: 'Bea', address: 'bea@example.net' },
  replyToDiffers: false, replyFrom: 'ana@example.com', accountAddress: 'ana@example.com',
  subject: 'Presupuesto de diciembre', text: 'Hola, Bea: te lo mando el jueves.', html: '',
  state: 'pending', createdAt: Date.now(),
  kind: 'reply', by: 'auto', byName: null, toAll: [{ name: 'Bea', address: 'bea@example.net' }], cc: [], bcc: [],
  savedAt: Date.now(), saved: 'saved', files: [], elsewhere: false,
};
const saved: MailDraftView = { ...draft, by: 'person', state: 'pending', text: '' };
const WIDE = '(min-width: 900px)';
const server = fakeServer({
  'GET /api/mail/inbox': inbox,
  'GET /api/mail/thread/t1': thread,
  'GET /api/mail/drafts': { drafts: [] },
  'GET /api/mail/messages/m1/reply': start,
  'POST /api/mail/drafts': { draft: saved },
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
  server.routes['GET /api/mail/thread/t1'] = thread;
  server.routes['GET /api/mail/drafts'] = { drafts: [] };
  server.routes['GET /api/mail/messages/m1/reply'] = start;
  server.routes['POST /api/mail/drafts'] = { draft: saved };
  server.routes['POST /api/mail/drafts/d1/send'] = { draft: { ...draft, state: 'sent' }, sent: { recipients: 1 } };
  delete server.routes['POST /api/mail/compose/draft'];
  const { composeWindows } = await import('../web/src/components/mail/compose-store.ts');
  composeWindows.value = [];
  globalThis.matchMedia = ((q: string) => ({ matches: false, media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false })) as typeof matchMedia;
});

/** The desk's width: the window is docked at the bottom right instead of the phone's modal. */
const wide = (): void => {
  globalThis.matchMedia = ((q: string) => ({
    matches: q === WIDE, media: q, addEventListener() {}, removeEventListener() {},
    addListener() {}, removeListener() {}, onchange: null, dispatchEvent: () => false,
  })) as typeof matchMedia;
};

const click = async (el: HTMLElement | null | undefined, what: string): Promise<void> => {
  assert.ok(el, what);
  await act(async () => { el.click(); });
  await settle();
};
const btn = (root: ParentNode, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((b) => text(b) === label);
const field = (root: ParentNode, label: string): HTMLInputElement | null =>
  root.querySelector<HTMLInputElement>(`input[aria-label="${label}"], input[placeholder="${label}"]`);

/** The thread open, and nothing else: every test starts from the same screen. */
async function draw(): Promise<void> {
  wide();
  location.hash = '#/mail/t1';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(h(MailScreen, {}), box); });
  await settle(4);
  await until(() => /Presupuesto de diciembre/.test(text(box)), 'the thread');
}

async function openReply(label = 'Responder'): Promise<HTMLElement> {
  await draw();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, label), label);
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the reply window');
  await settle(2);
  return win;
}

test('«Responder» opens the window with the reply\'s recipient and subject, the quote on and the text focused; «Enviar» sends that draft', async () => {
  const win = await openReply();
  assert.equal(text(win.querySelector('.ds-dialog-title')), 'Responder', 'the window is a reply');
  assert.equal(field(win, 'Para')!.value, 'presupuestos@example.org', 'the Reply-To is the recipient');
  assert.equal(field(win, 'Asunto')!.value, 'Re: Presupuesto de diciembre');
  assert.match(text(win), /ana@example\.com/, 'it says from where it goes out');
  assert.match(text(win), /Va a otra dirección/, 'it says the answer goes to the Reply-To, not to who wrote it');
  const editor = await until(() => win.querySelector('.bt-mail-rich-text'), 'the text of the message');
  await until(() => document.activeElement === editor, 'the focus goes to the text');
  const include = win.querySelector<HTMLInputElement>('.bt-mail-compose-quote input[type=checkbox]')!;
  assert.equal(include.checked, true, 'the quote is on by default');
  assert.match(text(win), /¿Nos mandas el presupuesto\?/, 'and the original is there, folded');

  await act(async () => { editor.innerHTML = '<p>Hola, Bea: te lo mando el jueves.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  assert.match(editor.innerHTML, /Hola, Bea: te lo mando el jueves\./, 'the text is in the editor');
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => server.to('POST /api/mail/drafts/d1/send').length === 1, 'the send');
  const saves = server.to('POST /api/mail/drafts').map((c) => c.body as { key?: string; id?: string; message?: string; text: string; html?: string });
  assert.equal(saves.length, 1, 'the draft was saved once');
  assert.equal(saves[0]!.message, 'm1', 'the draft answers the message');
  assert.match(saves[0]!.key ?? '', /^[0-9a-f]{32}$/, 'one key for this opening');
  const sent = server.to('POST /api/mail/drafts/d1/send')[0]!.body as { text: string; html: string; seen?: string };
  assert.match(sent.text, /^Hola, Bea: te lo mando el jueves\./);
  assert.match(sent.text, /> ¿Nos mandas el presupuesto\?/, 'the quote goes inside what is sent');
  assert.match(sent.html, /<blockquote>/, 'and as a blockquote in the HTML');
  assert.equal(sent.seen, 'm1', 'the send names the newest message the person had in front of them');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closes once sent');
});

test('a message that arrived while writing stops the send with a question, and «Enviar igualmente» sends it', async () => {
  let first = true;
  server.routes['POST /api/mail/drafts/d1/send'] = () => {
    if (first) { first = false; return failure(409, 'newer'); }
    return { draft: { ...draft, state: 'sent' }, sent: { recipients: 1 } };
  };
  const win = await openReply();
  const editor = win.querySelector<HTMLElement>('.bt-mail-rich-text')!;
  await act(async () => { editor.innerHTML = '<p>Hola, Bea: te lo mando el jueves.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  assert.match(editor.innerHTML, /Hola, Bea: te lo mando el jueves\./, 'the text is in the editor');
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => /Llegó otro mensaje al hilo mientras escribías\./.test(text(win)), 'the warning the editor had');
  assert.equal(btn(win, 'Enviar'), undefined, 'the plain send gives way to the question');
  assert.match(text(win), /Hola, Bea: te lo mando el jueves\./, 'the text is still there');
  await click(btn(win, 'Enviar igualmente'), 'Enviar igualmente');
  await until(() => server.to('POST /api/mail/drafts/d1/send').length === 2, 'the second click sends');
  const bodies = server.to('POST /api/mail/drafts/d1/send').map((c) => c.body as { anyway?: boolean; seen?: string });
  assert.equal(bodies[0]!.seen, 'm1', 'the first try names the message seen');
  assert.equal(bodies[0]!.anyway, undefined, 'and does not send over a newer one by itself');
  assert.equal(bodies[1]!.anyway, true, 'the second click is the person saying so');
  assert.equal(bodies[1]!.seen, 'm1');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closes once sent');
});

test('«Responder» twice on the same mail brings its window back in front, with what was written', async () => {
  const win = await openReply();
  const editor = win.querySelector<HTMLElement>('.bt-mail-rich-text')!;
  await act(async () => { editor.innerHTML = '<p>Hola, Bea: lo miro.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  // Folded to its bar, as a second window would leave it.
  await click(win.querySelector<HTMLButtonElement>('button[aria-label="Plegar"]'), 'Plegar');
  await until(() => !box.querySelector('.bt-mail-compose') && !!box.querySelector('.bt-mail-bar'), 'folded to its bar');
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Responder'), 'Responder again');
  const again = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the same window, in front');
  await settle(2);
  assert.equal(box.querySelectorAll('.bt-mail-compose').length, 1, 'one window, not two');
  assert.equal(box.querySelector('.bt-mail-bar'), null, 'and nothing folded behind it');
  assert.match(again.querySelector<HTMLElement>('.bt-mail-rich-text')!.innerHTML, /Hola, Bea: lo miro\./, 'with the text already written');
  assert.equal(server.to('GET /api/mail/messages/m1/reply').length, 1, 'the recipient was not asked for twice');
  // Folding saved what was written, once: the same window goes on with that same draft.
  assert.equal(server.to('POST /api/mail/drafts').length, 1, 'and no second draft was opened for it');
});

test('«✦ Preparar borrador» under the message opens the window and asks the model without instructions', async () => {
  let asked: unknown = null;
  server.routes['POST /api/mail/compose/draft'] = (call: { body?: unknown }) => {
    asked = call.body;
    return { text: 'Hola, Bea: te lo mando el jueves.' };
  };
  await draw();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Preparar borrador'), 'Preparar borrador');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  const editor = await until(() => {
    const el = win.querySelector<HTMLElement>('.bt-mail-rich-text');
    return el && /te lo mando el jueves/.test(el.innerHTML) ? el : null;
  }, 'the text of the model');
  assert.equal((asked as { instruction?: string }).instruction, '', 'no instructions are needed');
  assert.equal((asked as { message?: string }).message, 'm1', 'the model answers the thread');
  assert.equal((asked as { account?: string }).account, 'a1');
  assert.match(editor.innerHTML, /te lo mando el jueves\./);
  await until(() => !btn(win, 'Preparando el borrador…'), 'the window is ready again');
});

test('a refusal of the model is said on the window, and the person can still write it', async () => {
  server.routes['POST /api/mail/compose/draft'] = () => failure(429, 'budget');
  await draw();
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Preparar borrador'), 'Preparar borrador');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await until(() => /tope diario de tokens/.test(text(win)), 'the budget is said');
  assert.equal(win.querySelector<HTMLElement>('.bt-mail-rich-text')!.getAttribute('contenteditable'), 'true', 'the person can still write it');
});

test('without a reply model, «Preparar borrador» opens the reply and offers the model in it', async () => {
  server.routes['GET /api/mail/thread/t1'] = { ...thread, canDraft: false };
  server.routes['POST /api/mail/compose/draft'] = () => failure(409, 'no-model');
  await draw();
  const before = location.hash;
  await click(btn(box.querySelector('.bt-mail-message-actions')!, 'Preparar borrador'), 'Preparar borrador');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await until(() => win.querySelector('[data-mail-needs-model]'), 'the model, offered in the window');
  assert.equal(location.hash, before, 'nobody is taken to Ajustes');
  assert.equal(win.querySelector<HTMLElement>('.bt-mail-rich-text')!.getAttribute('contenteditable'), 'true', 'the person can still write it');
});

test('an earlier reply to the same message is said on the window', async () => {
  server.routes['GET /api/mail/messages/m1/reply'] = { ...start, previous: 'sent' };
  const win = await openReply();
  await until(() => /Ya respondiste a este correo desde Battuta/.test(text(win)), 'the earlier reply is said');
});

test('«Editar» on the automatic draft opens the window on that same row of the account', async () => {
  server.routes['GET /api/mail/drafts'] = { drafts: [draft] };
  await draw();
  await until(() => !!box.querySelector('.bt-mail-draft'), 'the draft card');
  await click(btn(box.querySelector('.bt-mail-draft')!, 'Editar'), 'Editar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await settle(2);
  assert.equal(box.querySelector('.bt-mail-draft'), null, 'the card gives way to the window');
  const editor = win.querySelector('.bt-mail-rich-text')!;
  assert.match(editor.innerHTML, /te lo mando el jueves/);
  await act(async () => { editor.innerHTML = '<p>Hola, Bea: te lo mando el miércoles.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => server.to('POST /api/mail/drafts/d1/send').length === 1, 'the send');
  const saves = server.to('POST /api/mail/drafts').map((c) => c.body as { key?: string; id?: string });
  assert.equal(saves.at(-1)!.id, 'd1', 'the window keeps the draft\'s own row');
  assert.equal(saves.every((one) => one.key === undefined), true, 'and never opens a second one');
  assert.equal(server.to('GET /api/mail/messages/m1/reply').length, 0, 'the draft keeps its stored recipient');
});

test('«Descartar» on the window of the automatic draft takes it out of Borradores too', async () => {
  server.routes['GET /api/mail/drafts'] = { drafts: [draft] };
  server.routes['POST /api/mail/drafts/d1/discard'] = { draft: { ...draft, state: 'discarded' } };
  await draw();
  await until(() => !!box.querySelector('.bt-mail-draft'), 'the draft card');
  await click(btn(box.querySelector('.bt-mail-draft')!, 'Editar'), 'Editar');
  const win = await until(() => box.querySelector<HTMLElement>('.bt-mail-compose'), 'the window');
  await click(btn(win, 'Descartar'), 'Descartar');
  await until(() => !box.querySelector('.bt-mail-compose'), 'the window closes');
  assert.equal(server.to('POST /api/mail/drafts/d1/discard').length, 1, 'the draft leaves the account too');
});

test('the alias refused is offered with the main address, and the window sends that same draft with it', async () => {
  server.routes['GET /api/mail/messages/m1/reply'] = { ...start, from: 'ventas@example.com' };
  let refused = true;
  server.routes['POST /api/mail/drafts/d1/send'] = () => {
    if (refused) { refused = false; return failure(502, 'alias-refused'); }
    return { draft: { ...draft, state: 'sent' }, sent: { recipients: 1 } };
  };
  const win = await openReply();
  assert.match(text(win), /ventas@example\.com/, 'the reply goes out from the alias it came to');
  const editor = win.querySelector('.bt-mail-rich-text')!;
  await act(async () => { editor.innerHTML = '<p>Hola, Bea.</p>'; editor.dispatchEvent(new Event('input', { bubbles: true })); });
  await settle(2);
  await click(btn(win, 'Enviar'), 'Enviar');
  await until(() => /Battuta no puede enviar desde ventas@example\.com/.test(text(win)), 'the refusal is said plainly');
  await click(btn(win, 'Enviar con ana@example.com'), 'Enviar con la principal');
  await until(() => server.to('POST /api/mail/drafts/d1/send').length === 2, 'the second send');
  const posts = server.to('POST /api/mail/drafts/d1/send').map((c) => c.body as { main?: boolean });
  assert.equal(posts[1]!.main, true, 'the second click says to use the main address');
});

test('the draft of the thread says from where it goes out and offers the main address when the alias is refused', async () => {
  let current: MailDraftView | null = { ...draft, replyFrom: 'ventas@example.com' };
  let refused = true;
  server.routes['GET /api/mail/drafts'] = () => ({ drafts: current ? [current] : [] });
  server.routes['POST /api/mail/drafts/d1/send'] = () => {
    if (refused) { refused = false; return failure(502, 'alias-refused'); }
    current = null;
    return { draft: { ...draft, state: 'sent' } };
  };
  await draw();
  await until(() => !!box.querySelector('.bt-mail-draft'), 'the draft card');
  assert.match(text(box.querySelector('.bt-mail-draft')!), /Desde: ?ventas@example\.com/);
  await click(btn(box.querySelector('.bt-mail-draft')!, 'Enviar'), 'Enviar');
  await until(() => /Battuta no puede enviar desde ventas@example\.com/.test(text(box)), 'the refusal said plainly');
  assert.equal(btn(box.querySelector('.bt-mail-draft')!, 'Enviar con ana@example.com') !== undefined, true, 'the main address is offered');
  assert.equal(btn(box.querySelector('.bt-mail-draft')!, 'Editar') !== undefined, true, 'the draft can still be edited');
  await click(btn(box.querySelector('.bt-mail-draft')!, 'Enviar con ana@example.com'), 'Enviar con la principal');
  await until(() => !box.querySelector('.bt-mail-draft'), 'the card goes once sent');
  const posts = server.to('POST /api/mail/drafts/d1/send').map((c) => c.body as { main?: boolean });
  assert.deepEqual(posts, [{}, { main: true }]);
});

test('a draft written in Gmail with attachments or a Bcc says to send it from there, with no «Enviar»; a plain one is sent', async () => {
  const outside: MailDraftView = { ...draft, by: 'account', elsewhere: true, bcc: [{ name: null, address: 'ojo@example.net' }] };
  server.routes['GET /api/mail/drafts'] = { drafts: [outside] };
  await draw();
  await until(() => !!box.querySelector('.bt-mail-draft [data-mail-draft="elsewhere"]'), 'the notice on the card');
  assert.equal(text(box.querySelector('[data-mail-draft="elsewhere"]')!), 'Tiene adjuntos (o Cco): envíalo desde tu programa de correo.');
  for (const label of ['Enviar', 'Editar', 'Lo contesto yo', 'Descartar']) assert.equal(btn(box.querySelector('.bt-mail-draft')!, label), undefined, `no «${label}»`);
  assert.equal(server.to('POST /api/mail/drafts/d1/send').length, 0, 'nothing sent');

  server.routes['GET /api/mail/drafts'] = { drafts: [{ ...outside, elsewhere: false, bcc: [] }] };
  await act(async () => { render(null, box); });
  await draw();
  await until(() => btn(box.querySelector('.bt-mail-draft') ?? box, 'Enviar') !== undefined, 'a plain Gmail draft offers «Enviar»');
  assert.ok(!box.querySelector('[data-mail-draft="elsewhere"]'), 'and no notice');
  assert.equal(btn(box.querySelector('.bt-mail-draft')!, 'Lo contesto yo'), undefined, 'not automatic: no «Lo contesto yo»');
});

test('a draft a session or a flow left says who prepared it on its card, and is sent only by «Enviar»', async () => {
  server.routes['GET /api/mail/drafts'] = { drafts: [{ ...draft, by: 'session', byName: 'Preparar facturas' }] };
  await draw();
  await until(() => !!box.querySelector('.bt-mail-draft [data-mail-draft-by="session"]'), 'the mark on the card');
  assert.equal(text(box.querySelector('[data-mail-draft-by]')!), 'Lo preparó la sesión «Preparar facturas»');
  assert.equal(btn(box.querySelector('.bt-mail-draft')!, 'Enviar') !== undefined, true);
  assert.equal(server.to('POST /api/mail/drafts/d1/send').length, 0, 'nothing sent by itself');

  server.routes['GET /api/mail/drafts'] = { drafts: [{ ...draft, by: 'flow', byName: 'Facturas · cobros' }] };
  await act(async () => { render(null, box); });
  await draw();
  await until(() => !!box.querySelector('.bt-mail-draft [data-mail-draft-by="flow"]'), 'the flow\'s mark');
  assert.equal(text(box.querySelector('[data-mail-draft-by]')!), 'Lo preparó la rutina «Facturas · cobros»');
});
