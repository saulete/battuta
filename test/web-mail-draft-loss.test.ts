import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, later, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailDraftView, MailInboxView, MailReplyStart, MailThreadRow, MailThreadView } from '../src/shared/mail.ts';

/**
 * What the person writes in a mail window is never lost: not by asking for a draft with no model
 * chosen, nor by folding the window, going to another section, closing it or closing the tab before
 * the three quiet seconds of the autosave.
 */
const row: MailThreadRow = {
  id: 't1', account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
  subject: 'Presupuesto', fromName: 'Bea', from: 'bea@example.net', snippet: '¿Nos lo mandas?',
  receivedAt: Date.now() - 60_000, messages: 1, unread: false, important: true, label: 'important',
  reason: null, archived: false, discarded: false, hasAttachments: false,
};
const thread: MailThreadView = {
  thread: row,
  messages: [{
    id: 'm1', fromName: 'Bea', from: 'bea@example.net', to: [{ name: 'Ana', address: 'ana@example.com' }],
    subject: row.subject, receivedAt: row.receivedAt, text: 'Hola, Ana.', snippet: '',
    hasHtml: false, hasRemote: false, attachments: [], important: true, unread: false,
  }],
  canDraft: false,
};
const inbox: MailInboxView = {
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }], threads: [row],
  review: { rows: [], total: 0, failure: null }, classifyError: null, filter: 'important', folders: [],
  unread: 1, unreadByAccount: {}, hasMore: false, updatedAt: Date.now(), model: true, criteria: true, sync: {},
};
const start: MailReplyStart = {
  to: { name: 'Bea', address: 'bea@example.net' }, account: 'a1', from: 'ana@example.com',
  accountAddress: 'ana@example.com', replyToDiffers: false, subject: 'Re: Presupuesto',
};
const draft: MailDraftView = {
  id: 'd1', account: 'a1', accountName: 'Trabajo', message: 'm1', from: null, to: null, replyToDiffers: false,
  replyFrom: 'ana@example.com', accountAddress: 'ana@example.com', subject: 'Re: Presupuesto', text: '', html: '',
  state: 'pending', createdAt: 1, kind: 'reply', by: 'person', byName: null, toAll: [], cc: [], bcc: [],
  savedAt: 1, saved: 'saved', files: [], elsewhere: false,
};
let saveDraft: unknown = { draft };
const server = fakeServer({
  'GET /api/mail/inbox': inbox,
  'GET /api/mail/thread/t1': thread,
  'GET /api/mail/drafts': { drafts: [] },
  'GET /api/mail/accounts/a1/written': { addresses: [] },
  'GET /api/mail/messages/m1/reply': start,
  'POST /api/mail/drafts': () => saveDraft,
  'POST /api/mail/drafts/d1/send': { draft: { ...draft, state: 'sent' }, sent: { recipients: 1 } },
  'POST /api/mail/drafts/d1/discard': { draft: { ...draft, state: 'discarded' } },
  'POST /api/mail/compose/draft': () => failure(409, 'no-model'),
  'POST /api/mail/settings': {},
  'GET /api/providers': { providers: [] },
});

const { appState } = await import('../web/src/store.ts');
const { claudeChoices } = await import('../web/src/models.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { MailScreen } = await import('../web/src/screens/MailScreen.tsx');
const { composeWindows } = await import('../web/src/components/mail/compose-store.ts');
appState.value = stateOf({ lang: 'es' });
const narrow = globalThis.matchMedia;
globalThis.matchMedia = ((q: string) => ({ ...narrow(q), matches: q === '(min-width: 900px)' })) as typeof matchMedia;
const box = document.createElement('div');
document.body.append(box);

afterEach(async () => {
  composeWindows.value = [];
  await act(async () => { render(null, box); });
  toast.value = null;
  saveDraft = { draft };
  server.routes['POST /api/mail/compose/draft'] = () => failure(409, 'no-model');
  server.calls.length = 0;
});

const btn = (root: ParentNode, label: string): HTMLButtonElement | undefined =>
  [...root.querySelectorAll('button')].find((b) => text(b) === label);
const named = (root: ParentNode, label: string): HTMLButtonElement | null =>
  root.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
const click = async (el: HTMLElement | null | undefined, what: string): Promise<void> => {
  assert.ok(el, what);
  await act(async () => { el.click(); });
  await settle();
};
const win = (): HTMLElement | null => box.querySelector<HTMLElement>('.bt-mail-compose');
const editor = (): HTMLElement => win()!.querySelector<HTMLElement>('.bt-mail-rich-text')!;
const saves = () => server.to('POST /api/mail/drafts');
const savedHtml = (): string => String((saves().at(-1)?.body as { html?: string } | undefined)?.html ?? '');

async function write(html: string): Promise<void> {
  await act(async () => { editor().innerHTML = html; editor().dispatchEvent(new Event('input', { bubbles: true })); });
  await settle();
}
/** The reply to the mail, with a text the autosave has not taken yet. */
async function replying(html = '<p>Te lo mando el jueves.</p>'): Promise<void> {
  location.hash = '#/mail/t1';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(h(MailScreen, {}), box); });
  const reply = await until(() => box.querySelector<HTMLButtonElement>('.bt-mail-message-actions button'), 'the reader');
  await click(reply, 'Responder');
  await until(() => win(), 'the window');
  await write(html);
  assert.equal(saves().length, 0, 'the three quiet seconds have not passed');
}

test('«Preparar borrador» without a model keeps the window and its text, saves it and offers the model there', async () => {
  await replying();
  await click(btn(win()!, 'Preparar borrador'), 'Preparar borrador');
  const notice = await until(() => win()?.querySelector<HTMLElement>('[data-mail-needs-model]'), 'the notice, in the window');
  assert.match(location.hash, /^#\/mail\/t1/, 'nobody is taken to Ajustes');
  assert.match(text(notice), /Falta elegir/);
  assert.match(text(notice), /Qué sale de Battuta/, 'what leaves is said before choosing');
  assert.match(editor().innerHTML, /Te lo mando el jueves/, 'the text is still there');
  await until(() => saves().length === 1, 'saved at once, without waiting for the autosave');
  assert.match(savedHtml(), /Te lo mando el jueves/);

  // Chosen right there: only the drafts one asks for; the automatic ones are not switched on by it.
  await click(notice.querySelector<HTMLButtonElement>('button[aria-haspopup="dialog"]'), 'the model menu');
  const choice = claudeChoices.value.at(-1)!;
  const option = await until(() => [...box.querySelectorAll<HTMLButtonElement>('.model-item')].at(-1), 'a model');
  await click(option, 'the model');
  const saved = await until(() => server.to('POST /api/mail/settings')[0], 'the choice, saved');
  const patch = saved.body as { reply: { model: string; auto: boolean } };
  assert.equal(typeof patch.reply.model, 'string');
  assert.ok(choice, 'the catalogue has models');
  assert.equal(patch.reply.auto, false, 'automatic drafts stay off: that is another choice');
  assert.match(editor().innerHTML, /Te lo mando el jueves/);

  // And the same button writes now; what was written comes back with «Deshacer».
  server.routes['POST /api/mail/compose/draft'] = { text: 'Hola, Bea: el jueves lo tienes.' };
  await click(btn(win()!, 'Preparar borrador'), 'Preparar borrador, with a model');
  await until(() => /el jueves lo tienes/.test(editor().innerHTML), 'the text of the model');
  assert.equal(win()!.querySelector('[data-mail-needs-model]'), null, 'the notice has gone');
  const undo = await until(() => toast.value?.undo, '«Deshacer» for the text it replaced');
  await act(async () => { await undo(); });
  await until(() => /Te lo mando el jueves/.test(editor().innerHTML), 'what the person had written');
});

test('«Preparar borrador» over an empty window replaces nothing and says nothing', async () => {
  await replying('');
  server.routes['POST /api/mail/compose/draft'] = { text: 'Hola, Bea.' };
  await click(btn(win()!, 'Preparar borrador'), 'Preparar borrador');
  await until(() => /Hola, Bea/.test(editor().innerHTML), 'the text of the model');
  assert.equal(toast.value, null);
});

test('folding the window before the autosave saves the text', async () => {
  await replying();
  await click(named(win()!, 'Plegar'), 'Plegar');
  await until(() => saves().length === 1, 'the draft');
  assert.match(savedHtml(), /Te lo mando el jueves/);
  await click(box.querySelector<HTMLElement>('.bt-mail-bar'), 'the bar');
  assert.match(editor().innerHTML, /Te lo mando el jueves/, 'and the window comes back with it');
});

test('going to another section before the autosave saves the text, and coming back finds it', async () => {
  await replying();
  await act(async () => { render(null, box); });
  await until(() => saves().length === 1, 'the draft');
  assert.match(savedHtml(), /Te lo mando el jueves/);
  await act(async () => { render(h(MailScreen, {}), box); });
  await until(() => win(), 'the window again');
  assert.match(editor().innerHTML, /Te lo mando el jueves/);
});

test('the way to Ajustes › Correo from the notice closes nothing: the window waits in Correo', async () => {
  await replying();
  await click(btn(win()!, 'Preparar borrador'), 'Preparar borrador');
  const notice = await until(() => win()?.querySelector<HTMLElement>('[data-mail-needs-model]'), 'the notice');
  await click(btn(notice, 'Abrir Ajustes › Correo'), 'Ajustes › Correo');
  assert.match(location.hash, /^#\/settings\/mail/);
  assert.match(composeWindows.value[0]!.html, /Te lo mando el jueves/);
  assert.match(savedHtml(), /Te lo mando el jueves/);
});

test('the X does not close a window whose text could not be saved', async () => {
  await replying();
  saveDraft = failure(500, 'failed');
  await click(named(win()!, 'Cerrar'), 'the X');
  await until(() => /No se pudo guardar en Borradores/.test(text(win()!)), 'it says why it is still there');
  assert.match(editor().innerHTML, /Te lo mando el jueves/);
  saveDraft = { draft };
  await click(named(win()!, 'Cerrar'), 'the X again');
  await until(() => !win(), 'closed once saved');
  assert.match(savedHtml(), /Te lo mando el jueves/);
});

test('the X during a save waits for it and saves what was written after', async () => {
  await replying();
  const slow = later<unknown>();
  saveDraft = slow.promise;
  await click(btn(win()!, 'Preparar borrador'), 'a save begins');
  await until(() => saves().length === 1, 'the first save, on its way');
  await write('<p>Te lo mando el jueves, con el IVA.</p>');
  await click(named(win()!, 'Cerrar'), 'the X');
  saveDraft = { draft };
  await act(async () => { slow.resolve({ draft }); });
  await until(() => !win(), 'closed');
  assert.equal(saves().length, 2);
  assert.match(savedHtml(), /con el IVA/, 'the last words too');
});

test('closing or reloading the tab before the autosave sends the text with the page', async () => {
  await replying();
  window.dispatchEvent(new Event('pagehide'));
  await until(() => saves().length === 1, 'the draft');
  assert.match(savedHtml(), /Te lo mando el jueves/);
});

test('discarding or sending before the autosave leaves no draft behind', async () => {
  await replying();
  await click(btn(win()!, 'Descartar'), 'Descartar');
  await until(() => !win(), 'closed');
  await settle(4);
  assert.equal(saves().length, 0, 'what was discarded is not saved on the way out');

  await click(box.querySelector<HTMLButtonElement>('.bt-mail-message-actions button'), 'Responder');
  await until(() => win(), 'the window');
  await write('<p>Hecho.</p>');
  await click(btn(win()!, 'Enviar'), 'Enviar');
  await until(() => !win(), 'sent');
  await settle(4);
  assert.equal(saves().length, 1, 'only the save of the send');
});
