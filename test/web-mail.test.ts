import { test } from 'node:test';
import assert from 'node:assert/strict';
import { h, render } from 'preact';
import { button, failure, fakeServer, later, nextFrame, settle, stateOf, text } from './web-dom.ts';
import { until } from './until.ts';
import type { MailInboxView, MailThreadRow, MailThreadView } from '../src/shared/mail.ts';

const inbox: MailInboxView = {
  accounts: [{ id: 'a1', name: 'Trabajo', address: 'ana@example.com' }],
  threads: [{
    id: 't1', account: 'a1', accountName: 'Trabajo', accountAddress: 'ana@example.com',
    subject: 'Factura de noviembre', fromName: 'Estudio Norte', from: 'facturas@example.com',
    snippet: 'Adjunto la factura.', receivedAt: Date.now() - 60_000, messages: 2,
    unread: true, important: true, label: 'important', reason: 'criteria', archived: false, discarded: false, hasAttachments: true,
  }],
  review: { rows: [], total: 0, failure: null },
  classifyError: null,
  filter: 'important', folders: [], unread: 1, unreadByAccount: {}, hasMore: false, updatedAt: Date.now(), model: true, criteria: true, sync: {},
};
const thread: MailThreadView = {
  thread: inbox.threads[0]!,
  messages: [{
    id: 'm1', fromName: 'Estudio Norte', from: 'facturas@example.com', to: [], subject: 'Factura de noviembre',
    receivedAt: Date.now() - 60_000, text: 'Hola', snippet: 'Hola',
    hasHtml: true, hasRemote: true,
    attachments: [], important: true, unread: true,
  }],
};
const RELOCATED = { id: 'rl1', moved: 1, failed: 0, skipped: 0, target: 'Archive', created: false, expiresAt: 2 };
const server = fakeServer({
  'GET /api/mail/inbox': inbox,
  'GET /api/mail/thread/t1': thread,
  'POST /api/mail/thread/t1/mark': { ok: true },
  'POST /api/mail/relocate': RELOCATED,
  'POST /api/mail/body-token': (c: { body: unknown }) => {
    const b = c.body as { id: string; images: boolean };
    return { url: `/api/mail/body/${encodeURIComponent(b.id)}?images=${b.images ? 1 : 0}&token=${b.images ? 'shown' : 'hidden'}` };
  },
});

test('the mail list shows the important threads and opens one', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  let opened = '';
  render(h(MailList, { selected: null, onOpen: (id: string) => { opened = id; } }), root);
  await settle();
  await until(() => /Factura de noviembre/.test(text(root)), 'the mail rows');
  assert.match(text(root), /Estudio Norte/);
  assert.equal(root.querySelector('.bt-mail-rows .bt-mail-chip'), null, 'one account: no account chip in the row');
  assert.equal(root.querySelector('.bt-mail-rows .ds-badge'), null, 'the tab already says these are important');
  assert.match(text(root), /por tus criterios/);
  assert.equal(root.querySelector('.bt-mail-count')?.textContent, '2', 'the thread count, in its own badge');
  (root.querySelector('.bt-mail-rows .ds-row') as HTMLElement | null)?.click();
  assert.equal(opened, 't1');
  assert.deepEqual(server.to('GET /api/mail/inbox').map((c) => c.query.get('filter')), ['important']);
  render(null, root);
  root.remove();
});

test('«Por revisar» shows three rows with its budget, and the chosen row is one in the whole list', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const reviewRow = (n: number, review: 'doubtful' | 'budget'): MailThreadRow => ({
    ...inbox.threads[0]!, id: `r${n}`, subject: `Dudoso ${n}`, fromName: `Marta ${n}`,
    label: 'normal', reason: null, important: false, unread: true, messages: 1, hasAttachments: false, review,
  });
  const rows = [reviewRow(1, 'doubtful'), reviewRow(2, 'budget'), reviewRow(3, 'doubtful'), reviewRow(4, 'doubtful'), reviewRow(5, 'doubtful')];
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, review: { rows, total: 5, failure: 'budget' } } satisfies MailInboxView,
    'POST /api/mail/move': { id: 'mv1', label: 'normal', threads: 2, at: 1, expiresAt: 2 },
    'POST /api/mail/move/mv1/undo': { ok: true },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const { toast, hideToast } = await import('../web/src/toast.ts');
  const root = document.createElement('div');
  document.body.append(root);
  let opened = '';
  render(h(MailList, { selected: null, onOpen: (id: string) => { opened = id; } }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-review'), 'the review block');
  assert.match(text(root), /Por revisar/);
  assert.match(text(root), /Ver los 5/);
  const fold = root.querySelector('.bt-mail-review-toggle') as HTMLButtonElement;
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(root.querySelectorAll('.bt-mail-review-row').length, 0, 'one line at first, as in the sketch');
  assert.doesNotMatch(text(root), /Subir el tope/, 'the folded line says nothing more');

  // «Ver los 5» unfolds it: the same rows and budget as before.
  ([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-review .ds-btn')].find((b) => text(b) === 'Ver los 5'))!.click();
  await settle();
  assert.equal(fold.getAttribute('aria-expanded'), 'true');
  assert.match(text(root), /Se acabó el tope de hoy/);
  assert.match(text(root), /Subir el tope/);
  assert.equal(root.querySelectorAll('.bt-mail-review-row').length, 3, 'three rows at most');
  assert.match(text(root), /Los otros 2 son normales/);
  assert.equal(root.querySelector('.bt-mail-review-count')?.textContent, '5');

  // The block folds: the rows and their links go, and the header says it is folded.
  fold.click();
  await settle();
  assert.equal(fold.getAttribute('aria-expanded'), 'false');
  assert.equal(root.querySelectorAll('.bt-mail-review-row').length, 0);
  assert.doesNotMatch(text(root), /Los otros 2 son normales/);
  assert.match(text(root), /Ver los 5/, 'the folded line still offers them');
  fold.click();
  await settle();
  assert.equal(root.querySelectorAll('.bt-mail-review-row').length, 3, 'it opens again with its three rows');

  // J walks the block first and then the list; only one row carries the ring.
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  assert.equal(document.activeElement?.closest('[data-mail-id]')?.getAttribute('data-mail-id'), 'r1');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  assert.equal(document.activeElement?.closest('[data-mail-id]')?.getAttribute('data-mail-id'), 't1', 'after the third, the important list');
  assert.equal(root.querySelectorAll('.bt-mail-row.is-cursor').length, 1, 'one chosen row in the whole list');
  assert.equal(root.querySelector('.bt-mail-review-row.is-cursor'), null, 'the block lets go of the ring');

  // «Los otros» moves only the hidden rows, in a bulk move with its own undo bar.
  const others = [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-review-link')].find((b) => text(b) === 'Los otros 2 son normales')!;
  others.click();
  await until(() => local.to('POST /api/mail/move').length === 1, 'the quiet move');
  const moved = local.to('POST /api/mail/move')[0]!.body as { ids: string[]; label: string; bulk?: boolean };
  assert.deepEqual(moved, { ids: ['r4', 'r5'], label: 'normal', bulk: true }, 'the mark says it was a bulk decision');
  assert.equal(opened, '', 'nothing was opened');
  await until(() => toast.value?.text === '2 movidos a Normal.', 'the one undo bar');
  await nextFrame();
  assert.equal(document.activeElement, root.querySelector('.bt-mail-review-toggle'), 'the focus goes to the block header');
  const undo = toast.value?.undo;
  assert.ok(undo, 'the bulk move can be undone');
  await undo!();
  await until(() => local.to('POST /api/mail/move/mv1/undo').length === 1, 'the undo of the bulk move');
  await until(() => local.to('GET /api/mail/inbox').length >= 2, 'the refresh after the undo');
  await settle();
  hideToast(toast.value?.id ?? null);

  // «Ver los N» opens the rest; the fourth row is the first that was hidden and takes the focus.
  ([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-review-link')].find((b) => text(b) === 'Ver los 5'))!.click();
  await settle();
  await nextFrame();
  assert.equal(root.querySelectorAll('.bt-mail-review-row').length, 5);
  assert.equal(document.activeElement?.closest('[data-mail-id]')?.getAttribute('data-mail-id'), 'r4');
  assert.equal([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-review-link')].some((b) => /^Los otros/.test(text(b))), false);

  (root.querySelector('.bt-mail-review-row .ds-row') as HTMLElement).click();
  assert.equal(opened, 'r1', 'a review row opens the reader');
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('a model failure says why in the block and offers its way out', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const failed: MailThreadRow = {
    ...inbox.threads[0]!, id: 'r1', subject: 'Sin clave', fromName: 'Marta',
    label: 'normal', reason: null, important: false, unread: true, messages: 1, hasAttachments: false, review: 'key',
  };
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, review: { rows: [failed], total: 1, failure: 'key' } } satisfies MailInboxView,
    'POST /api/mail/review/retry': { queued: 1 },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-review-toggle'), 'the review strip');
  (root.querySelector('.bt-mail-review-toggle') as HTMLButtonElement).click();
  await settle();
  await until(() => !!root.querySelector('[data-mail-review-failure="key"]'), 'the key failure notice');
  assert.match(text(root), /El proveedor rechaza la clave/);
  assert.match(text(root), /Revisar la clave/);
  assert.match(text(root), /Reintentar/);
  assert.match(text(root), /falta la clave/);
  button(root, 'Reintentar').click();
  await until(() => local.to('POST /api/mail/review/retry').length === 1, 'the retry');
  await until(() => local.to('GET /api/mail/inbox').length >= 2, 'the refresh after the retry');
  await settle();
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('deciding a review row leaves the next one chosen, also when it was one of the hidden rows', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const reviewRow = (n: number): MailThreadRow => ({
    ...inbox.threads[0]!, id: `r${n}`, subject: `Dudoso ${n}`, fromName: `Marta ${n}`,
    label: 'normal', reason: null, important: false, unread: true, messages: 1, hasAttachments: false,
    review: 'doubtful',
  });
  let left = [reviewRow(1), reviewRow(2), reviewRow(3), reviewRow(4)];
  const local = fakeServer({
    'GET /api/mail/inbox': () => ({ ...inbox, review: { rows: left, total: left.length, failure: null } }) satisfies MailInboxView,
    'POST /api/mail/move': (c: { body: { ids: string[] } }) => {
      left = left.filter((row) => !c.body.ids.includes(row.id));
      return { id: 'mv1', label: 'normal', threads: 1, at: 1, expiresAt: 2 };
    },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const { toast, hideToast } = await import('../web/src/toast.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-review-toggle'), 'the review strip');
  (root.querySelector('.bt-mail-review-toggle') as HTMLButtonElement).click();
  await settle();
  await until(() => !!root.querySelector('.bt-mail-review-row'), 'the review block');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
  await until(() => local.to('POST /api/mail/move').length === 1, 'the move');
  await until(() => !root.querySelector('[data-mail-id="r1"]'), 'the decided row gone');
  await nextFrame();
  assert.ok(root.querySelector('[data-mail-id="r2"].is-cursor'), 'the next review row is chosen');
  assert.equal(document.activeElement?.closest('[data-mail-id]')?.getAttribute('data-mail-id'), 'r2', 'and has the focus');
  assert.equal(root.querySelectorAll('.bt-mail-review-row').length, 3, 'the hidden row came in');

  // Emptying the block says «Nada por revisar» out loud.
  for (const size of [2, 1, 0]) {
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
    await until(() => left.length === size, `the review list down to ${size}`);
    await settle();
    await nextFrame();
  }
  await until(() => root.querySelector('.bt-mail-listbody [role="status"]')?.textContent === 'Nada por revisar.', 'the empty review announcement');
  assert.equal(root.querySelector('.bt-mail-review'), null, 'the block is gone');
  hideToast(toast.value?.id ?? null);
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('the old mail in Todo says the cost before classifying it, and «Ahora no» puts it away', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailAccount, mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'all';
  mailAccount.value = '';
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': {
      ...inbox, filter: 'all',
      previous: { count: 212, total: 212, tokens: 46_000, maxTokens: 200_000, left: 200_000 },
    } satisfies MailInboxView,
    'POST /api/mail/classify-previous': { queued: 212 },
    'POST /api/mail/settings': {},
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-previous'), 'the old mail notice');
  assert.match(text(root), /212 correos de antes de conectar la cuenta/);
  assert.match(text(root), /46\.000 tokens/);
  assert.match(text(root), /23 % del tope de hoy/);
  button(root, 'Clasificarlos ahora').click();
  await until(() => local.to('POST /api/mail/classify-previous').length === 1, 'the queue request');
  await settle();
  const later = button(root, 'Ahora no') as HTMLButtonElement;
  assert.equal(later.disabled, false, 'the answer came back');
  later.click();
  await settle();
  assert.equal(root.querySelector('.bt-mail-previous'), null, 'the line goes without classifying');
  const saved = local.to('POST /api/mail/settings')[0]!.body as { classify: { previousUntil: number } };
  assert.ok(saved.classify.previousUntil > Date.now(), '«Not now» is remembered in the settings');
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('the old mail compares the cost with what is left today and offers only what fits', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailAccount, mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'all';
  mailAccount.value = '';
  const shared = globalThis.fetch;
  fakeServer({
    'GET /api/mail/inbox': {
      ...inbox, filter: 'all',
      previous: { count: 1_000, total: 1_200, tokens: 50_000, maxTokens: 200_000, left: 10_000 },
    } satisfies MailInboxView,
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-previous'), 'the old mail notice');
  assert.match(text(root), /1000 de 1200 correos de antes de conectar la cuenta/);
  assert.match(text(root), /No cabe en lo que queda hoy/);
  assert.match(text(root), /Clasificar lo que quepa/);
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('each account says its real reason with its way out, and a model without criteria asks for them', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const accounts = [
    { id: 'a1', name: 'Trabajo', address: 'ana@example.com' },
    { id: 'a2', name: 'Casa', address: 'ana@example.org' },
    { id: 'a3', name: 'Club', address: 'ana@example.net' },
    { id: 'a4', name: 'Antigua', address: 'ana@example.es' },
  ];
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': {
      ...inbox, accounts, model: true, criteria: false,
      sync: {
        a1: { state: 'needs-action', reason: 'rejected' },
        a2: { state: 'waiting', reason: 'unreachable' },
        a3: { state: 'needs-action', reason: 'missing' },
        a4: { state: 'needs-action', reason: 'pop' },
      },
    } satisfies MailInboxView,
    'POST /api/mail/accounts/a2/retry': { ok: true },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('[data-mail-reason="rejected"]'), 'the reasons');
  const banner = (reason: string): HTMLElement => root.querySelector(`[data-mail-reason="${reason}"]`) as HTMLElement;
  assert.match(text(banner('rejected')), /El servidor rechazó la entrada a Trabajo\./);
  assert.match(text(banner('rejected')), /La contraseña está guardada\. Revisa el usuario, el servidor o el proveedor\./);
  assert.match(text(banner('rejected')), /Revisar la cuenta/);
  assert.doesNotMatch(text(banner('rejected')), /no tiene la contraseña|Poner la contraseña/);
  assert.match(text(banner('unreachable')), /El servidor de Casa no responde\./);
  assert.match(text(banner('missing')), /La cuenta Club no tiene la contraseña guardada\./);
  assert.match(text(banner('missing')), /Poner la contraseña/);
  // An account an earlier version read by POP: said plainly, and the way out is «Pasar a IMAP».
  assert.match(text(banner('pop')), /Antigua: esta cuenta usa POP, que ya no se admite\./);
  assert.deepEqual([...banner('pop').querySelectorAll('button')].map((b) => text(b)), ['Pasar a IMAP']);
  // Its button leads to Ajustes › Correo, where the account's card offers the dialog.
  location.hash = '#/inbox';
  (banner('pop').querySelector('button') as HTMLButtonElement).click();
  await until(() => location.hash === '#/settings/mail', 'Ajustes › Correo');
  assert.match(text(root), /Escribe qué es importante para ti/);
  assert.doesNotMatch(text(root), /Solo reglas/, 'a model is chosen: it is not «rules only, no model»');
  const retry = [...banner('unreachable').querySelectorAll('button')].find((b) => text(b) === 'Reintentar') as HTMLButtonElement;
  retry.click();
  await until(() => local.to('POST /api/mail/accounts/a2/retry').length === 1, 'the retry');
  render(null, root);
  root.remove();
  globalThis.fetch = shared;
});

test('notices from the server become one quiet read, and an answer for another filter is dropped', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter, mailLive } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  let gate: (() => void) | null = null;
  const local = fakeServer({
    'GET /api/mail/inbox': async (c: { query: URLSearchParams }) => {
      // The first quiet read waits until the test lets it go, after the filter changed.
      if (c.query.get('filter') === 'important' && local.to('GET /api/mail/inbox').length === 2) await new Promise<void>((r) => { gate = r; });
      return { ...inbox, filter: c.query.get('filter'), sync: c.query.get('filter') === 'important' ? { a1: { state: 'needs-action', reason: 'rejected' } } : {} };
    },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  try {
    render(h(MailList, { selected: null, onOpen: () => {} }), root);
    await settle();
    await until(() => local.to('GET /api/mail/inbox').length === 1, 'the first read');
    for (let i = 0; i < 5; i++) mailLive.value++;
    await until(() => local.to('GET /api/mail/inbox').length === 2, 'one read for the burst');
    await new Promise((r) => setTimeout(r, 400));
    assert.equal(local.to('GET /api/mail/inbox').length, 2, 'five notices, one read');
    mailFilter.value = 'all';
    await until(() => local.to('GET /api/mail/inbox').some((c) => c.query.get('filter') === 'all'), 'the read of the new filter');
    await settle();
    (gate as (() => void) | null)?.();
    await settle();
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(root.querySelector('[data-mail-reason="rejected"]'), null, 'the late answer of the old filter was dropped');
  } finally {
    render(null, root);
    root.remove();
    mailFilter.value = 'important';
    globalThis.fetch = shared;
  }
});

test('«Entrar con la cuenta» from the inbox opens Microsoft and leaves its link on the notice, in case the tab was blocked', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  const open = globalThis.open;
  const opened: string[] = [];
  globalThis.open = ((u: string) => { opened.push(u); return null; }) as typeof globalThis.open;
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, accounts: [{ id: 'm1', name: 'Trabajo', address: 'ana@example.com', oauth: true }], sync: { m1: { state: 'needs-action', reason: 'needs-sign-in' } } } satisfies MailInboxView,
    'POST /api/mail/accounts/m1/sign-in': { url: 'https://login.example.com/authorize?state=y' },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  try {
    render(h(MailList, { selected: null, onOpen: () => {} }), root);
    await settle();
    await until(() => !!root.querySelector('[data-mail-reason="needs-sign-in"]'), 'the sign-in notice');
    const go = [...root.querySelectorAll('[data-mail-reason="needs-sign-in"] button')].find((b) => text(b) === 'Entrar con la cuenta') as HTMLButtonElement;
    go.click();
    await until(() => local.to('POST /api/mail/accounts/m1/sign-in').length === 1 && opened.length === 1, 'Microsoft opened');
    await until(() => !!root.querySelector('[data-mail-reason="needs-sign-in"] a[href="https://login.example.com/authorize?state=y"]'), 'the fallback link');
  } finally {
    render(null, root);
    root.remove();
    globalThis.open = open;
    globalThis.fetch = shared;
  }
});

test('the inbox has four tabs and each one filters by label', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const bulletin: MailThreadRow = {
    ...inbox.threads[0]!,
    id: 't2', subject: 'Boletín de diseño', fromName: 'Boletín de diseño', from: 'boletin@example.com',
    label: 'bulletin', reason: 'list', important: false, unread: false, hasAttachments: false, messages: 1,
  };
  const local = fakeServer({
    'GET /api/mail/inbox': (c: { query: URLSearchParams }) => {
      const filter = c.query.get('filter') ?? 'important';
      const threads = filter === 'bulletin' ? [bulletin] : [inbox.threads[0]!, bulletin];
      return { ...inbox, filter: filter as MailInboxView['filter'], threads };
    },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => /Importantes/.test(text(root)) && /Todos/.test(text(root)) && /Normales/.test(text(root)) && /Boletines/.test(text(root)), 'the four tabs');
  await until(() => /por tus criterios/.test(text(root)), 'the important row with its reason');
  const activeTab = (): HTMLElement => root.querySelector('.bt-mail-tabs .ds-page-tab.is-active') as HTMLElement;
  assert.match(text(activeTab()), /Importantes/, 'the chosen tab has the active state');
  assert.equal(activeTab().getAttribute('aria-selected'), 'true');
  assert.match(activeTab().getAttribute('aria-label') ?? '', /1 sin leer/, 'the tab says what its number counts');
  const all = [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-tabs button')].find((b) => text(b).startsWith('Todos'))!;
  all.click();
  await settle();
  await until(() => local.to('GET /api/mail/inbox').some((c) => c.query.get('filter') === 'all'), 'the Todos tab read');
  assert.match(text(activeTab()), /Todos/, 'the active state follows the choice');
  const bulletins = [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-tabs button')].find((b) => text(b).startsWith('Boletines'))!;
  bulletins.click();
  await settle();
  await until(() => local.to('GET /api/mail/inbox').some((c) => c.query.get('filter') === 'bulletin'), 'the newsletter tab read');
  await until(() => /Boletín/.test(text(root)) && /lista de correo/.test(text(root)), 'the newsletter row');
  assert.equal(local.to('GET /api/mail/inbox').every((c) => c.query.get('account') === null), true);
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('the Sent filter shows who it went to, and a replied row says so', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailAccount, mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  mailAccount.value = '';
  const shared = globalThis.fetch;
  const replied: MailThreadRow = { ...inbox.threads[0]!, repliedAt: Date.now() - 60_000 };
  const sent: MailThreadRow = {
    ...inbox.threads[0]!, id: 's1', subject: 'Te mando la factura',
    fromName: 'Ana', from: 'ana@example.com',
    to: [{ name: 'Estudio Norte', address: 'facturas@example.com' }],
    snippet: 'Adjunto la factura de marzo.', sent: true, label: 'normal', reason: null,
    important: false, unread: false, messages: 1, hasAttachments: false,
  };
  const local = fakeServer({
    'GET /api/mail/inbox': (c: { query: URLSearchParams }) => {
      const filter = (c.query.get('filter') ?? 'important') as MailInboxView['filter'];
      return { ...inbox, filter, threads: filter === 'sent' ? [sent] : [replied], unread: 0 };
    },
    'POST /api/mail/check-now': { checks: [{ account: 'a1', state: 'ok', fetched: 1 }] },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  let opened = '';
  render(h(MailList, { selected: null, onOpen: (id: string) => { opened = id; } }), root);
  await settle();
  await until(() => /Respondido/.test(text(root)), 'the replied mark in the row');
  mailFilter.value = 'sent';
  await settle();
  await until(() => /Te mando la factura/.test(text(root)), 'the sent row');
  assert.match(text(root), /Para Estudio Norte/, 'the sent row says who it went to');
  assert.match(text(root), /Enviado/, 'the sent row says it is sent');
  const check = button(root, 'Comprobar');
  assert.ok(check, 'the check button is in the tools');
  check.click();
  await until(() => local.to('POST /api/mail/check-now').length === 1, 'the check of every account');
  (root.querySelector('.bt-mail-rows .ds-row') as HTMLElement | null)?.click();
  assert.equal(opened, 's1');

  assert.equal(root.querySelector('.bt-mail-toolrow select'), null, 'the account picker lives in the folders column, not here');
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('Check now keeps the focus, sends one request and says one result', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailAccount, mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  mailAccount.value = '';
  const shared = globalThis.fetch;
  let release: (() => void) | null = null;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, threads: [], unread: 0 },
    'POST /api/mail/check-now': async () => { await gate; return { checks: [{ account: 'a1', state: 'ok', fetched: 1 }] }; },
  });
  const { toast } = await import('../web/src/toast.ts');
  toast.value = null;
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!button(root, 'Comprobar'), 'the check button');
  await until(() => /No hay correo importante/.test(text(root)), 'the empty inbox loaded');
  const check = button(root, 'Comprobar') as HTMLButtonElement;
  check.focus();
  check.click();
  check.click();
  await settle();
  assert.equal(local.to('POST /api/mail/check-now').length, 1, 'two clicks are one request');
  assert.equal(check.getAttribute('aria-busy'), 'true');
  assert.equal(check.getAttribute('aria-disabled'), 'true');
  assert.equal(document.activeElement, check, 'the focus stays on the button');
  release!();
  await until(() => toast.value?.text === 'Llegó 1 mensaje nuevo.', 'the one result notice');
  assert.equal(local.to('POST /api/mail/check-now').length, 1, 'still one request');
  render(null, root);
  root.remove();
  toast.value = null;
  globalThis.fetch = shared;
});

test('Check now says what arrived when another account fails', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailAccount, mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  mailAccount.value = '';
  const shared = globalThis.fetch;
  const two = {
    ...inbox,
    accounts: [...inbox.accounts, { id: 'a2', name: 'Casa', address: 'ana@example.org' }],
    threads: [], unread: 0,
  };
  fakeServer({
    'GET /api/mail/inbox': two,
    'POST /api/mail/check-now': { checks: [
      { account: 'a1', state: 'ok', fetched: 2 },
      { account: 'a2', state: 'failed', fetched: 0, reason: 'unreachable' },
    ] },
  });
  const { toast } = await import('../web/src/toast.ts');
  toast.value = null;
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => /No hay correo importante/.test(text(root)), 'the empty inbox loaded');
  button(root, 'Comprobar').click();
  await until(() => toast.value?.text === 'Llegaron 2 mensajes; 1 cuenta no se pudo comprobar.', 'the partial result');
  render(null, root);
  root.remove();
  toast.value = null;
  globalThis.fetch = shared;
});

test('the reader says when I replied, opens that answer, and a sent message has no reply buttons', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  const first = { ...thread.messages[0]!, hasHtml: false, hasRemote: false, subject: 'Factura de noviembre' };
  const answeredAt = Date.now() - 3 * 864e5;
  const answer = {
    ...first, id: 'm2', fromName: 'Ana', from: 'ana@example.com',
    to: [{ name: 'Estudio Norte', address: 'facturas@example.com' }],
    text: 'Te la mando en cuanto la tenga.', snippet: 'Te la mando…', sent: true, sentByName: 'Ana',
    important: false, unread: false, receivedAt: answeredAt,
  };
  const last = { ...first, id: 'm3', subject: 'Re: Factura de noviembre', text: 'Gracias.', receivedAt: Date.now() - 10_000 };
  const view: MailThreadView = {
    thread: { ...inbox.threads[0]!, repliedAt: answeredAt },
    messages: [first, answer, last], repliedAt: answeredAt, replyId: 'm2',
  };
  const local = fakeServer({
    'GET /api/mail/thread/t1': view,
    'GET /api/mail/drafts': { drafts: [] },
    'POST /api/mail/thread/t1/mark': { ok: true },
  });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailReader, { id: 't1', onBack: () => {} }), root);
  await settle();
  await until(() => /Respondiste el/.test(text(root)), 'the reply line with its day');
  assert.match(text(root), /Respondiste el .* a las /);
  assert.match(text(root), /Ver respuesta/);
  const answerSection = root.querySelector('#mail-message-m2') as HTMLElement;
  assert.ok(answerSection, 'the sent answer is in the thread');
  assert.match(text(answerSection), /Enviado/);
  assert.match(text(answerSection), /Para Estudio Norte/);
  assert.equal(answerSection.querySelectorAll('.bt-mail-message-actions').length, 0, 'a sent copy is not answered');
  assert.equal(root.querySelector('#mail-message-m3 .bt-mail-message-actions') !== null, true, 'a received message is');

  const see = button(root, 'Ver respuesta');
  assert.ok(see);
  const scrolls: ScrollIntoViewOptions[] = [];
  const originalScroll = HTMLElement.prototype.scrollIntoView;
  const originalMatch = globalThis.matchMedia;
  HTMLElement.prototype.scrollIntoView = function (options?: ScrollIntoViewOptions) { scrolls.push(options ?? {}); };
  globalThis.matchMedia = ((query: string) => ({ matches: query.includes('reduced-motion') })) as typeof matchMedia;
  see.click();
  await settle();
  await nextFrame();
  const shown = root.querySelector('#mail-message-m2') as HTMLElement;
  assert.equal(shown.classList.contains('is-reply'), true, 'the reply is brought into view');
  assert.equal(shown.closest('details')?.open, true, 'the folded answer is opened');
  assert.equal(document.activeElement, shown, 'the focus moves to the answer');
  assert.equal(scrolls.at(-1)?.behavior, 'auto', 'reduced motion skips the smooth scroll');
  HTMLElement.prototype.scrollIntoView = originalScroll;
  globalThis.matchMedia = originalMatch;
  shown.dispatchEvent(new FocusEvent('blur', { relatedTarget: document.body }));
  await settle();
  assert.equal(shown.classList.contains('is-reply'), false, 'the highlight goes when the focus leaves');
  render(null, root);
  root.remove();
  globalThis.fetch = shared;
});

test('the reader of a review message says «Por revisar» and leaves all four moves open', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  const reviewThread: MailThreadView = {
    thread: { ...inbox.threads[0]!, id: 'r1', review: 'doubtful', label: 'normal', reason: null },
    messages: thread.messages,
  };
  fakeServer({
    'GET /api/mail/thread/r1': reviewThread,
    'GET /api/mail/drafts': { drafts: [] },
  });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailReader, { id: 'r1', onBack: () => {} }), root);
  await settle();
  await until(() => /Por revisar/.test(text(root)), 'the review label');
  assert.match(text(root), /· no está claro/, 'the short reason of the rule, on the selector line');
  const normal = [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-movestrip-actions button')].find((b) => text(b) === 'Normal');
  assert.ok(normal, 'the four moves are there');
  assert.equal(normal.disabled, false, 'Normal is not the label it already has: it has none yet');
  render(null, root);
  root.remove();
  globalThis.fetch = shared;
});

test('a reply from today says «hoy a las», never a bare hour', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  const one = { ...thread.messages[0]!, hasHtml: false, hasRemote: false };
  const view: MailThreadView = {
    thread: { ...inbox.threads[0]!, repliedAt: Date.now() - 60_000 },
    messages: [one], repliedAt: Date.now() - 60_000,
  };
  fakeServer({
    'GET /api/mail/thread/t1': view,
    'GET /api/mail/drafts': { drafts: [] },
  });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailReader, { id: 't1', onBack: () => {} }), root);
  await settle();
  await until(() => /Respondiste hoy a las \d/.test(text(root)), 'the reply line with «hoy»');
  assert.match(text(root.querySelector('.bt-mail-reader-replied') as HTMLElement), /Respondiste hoy a las \d{2}:\d{2}\./);
  render(null, root);
  root.remove();
  globalThis.fetch = shared;
});

test('a sent-only thread reads «Para» and does not say it is Normal', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  const sent = {
    id: 's1', fromName: 'Ana', from: 'ana@example.com', to: [{ name: 'Bea', address: 'bea@example.com' }],
    subject: 'Te mando la factura', receivedAt: Date.now(), text: 'Adjunta.', snippet: 'Adjunta.',
    hasHtml: false, hasRemote: false, attachments: [], important: false, unread: false, sent: true, sentByName: 'Ana',
  };
  const view: MailThreadView = {
    thread: { ...inbox.threads[0]!, id: 's1', subject: 'Te mando la factura', sent: true, to: sent.to, label: 'normal', reason: null },
    messages: [sent],
  };
  fakeServer({
    'GET /api/mail/thread/s1': view,
    'GET /api/mail/drafts': { drafts: [] },
  });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailReader, { id: 's1', onBack: () => {} }), root);
  await settle();
  await until(() => /Te mando la factura/.test(text(root)), 'the sent reader');
  assert.match(text(root), /Para Bea/);
  assert.doesNotMatch(text(root), /Está en Normal/);
  assert.equal([...root.querySelectorAll('button')].some((b) => text(b) === 'Archivar'), false);
  render(null, root);
  root.remove();
  globalThis.fetch = shared;
});

test('an archived or discarded row keeps its label and shows the grey mark', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'all';
  const shared = globalThis.fetch;
  const archived: MailThreadRow = {
    ...inbox.threads[0]!, id: 't2', subject: 'Factura archivada', label: 'normal', reason: null,
    important: false, unread: false, archived: true, discarded: false, messages: 1,
  };
  const discarded: MailThreadRow = {
    ...inbox.threads[0]!, id: 't3', subject: 'Oferta descartada', label: 'bulletin', reason: 'list',
    important: false, unread: false, archived: false, discarded: true, messages: 1,
  };
  const archivedThread: MailThreadView = { ...thread, thread: archived };
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, filter: 'all', threads: [archived, discarded] } satisfies MailInboxView,
    'GET /api/mail/thread/t2': archivedThread,
    'POST /api/mail/body-token': { url: '/api/mail/body/m1?images=0&token=hidden' },
    'GET /api/mail/drafts': { drafts: [] },
  });
  const { MailList, MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => /Factura archivada/.test(text(root)), 'the archived row');
  const row = (subject: string): HTMLElement => [...root.querySelectorAll<HTMLElement>('.bt-mail-row')].find((r) => text(r).includes(subject))!;
  // «Normal» is what a mail is when nothing says otherwise: the row does not repeat it, the thread does.
  assert.equal([...row('Factura archivada').querySelectorAll('.ds-badge, .ds-status')].filter((b) => text(b) === 'Normal').length, 0);
  assert.match(text(row('Factura archivada').querySelector('.bt-mail-row-actions')!), /Importante/, 'and it changes from the row too');
  assert.match(text(row('Factura archivada')), /Archivado/);
  assert.match(text(row('Oferta descartada')), /Boletín/);
  assert.match(text(row('Oferta descartada')), /Descartado/);
  render(null, root);

  const readerRoot = document.createElement('div');
  document.body.append(readerRoot);
  render(h(MailReader, { id: 't2', onBack: () => {} }), readerRoot);
  await settle();
  await until(() => !!readerRoot.querySelector('.bt-mail-reader'), 'the archived reader');
  await until(() => !!readerRoot.querySelector('.bt-mail-reader .ds-detail-head'), 'its header');
  assert.match(text(readerRoot.querySelector('.bt-mail-reader .ds-detail-head') as HTMLElement), /Archivado/);
  assert.match(text(readerRoot.querySelector('.bt-mail-reader .ds-detail-head') as HTMLElement), /Normal/);
  render(null, readerRoot);
  readerRoot.remove();
  root.remove();
  assert.equal(local.to('GET /api/mail/inbox').length, 1);
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('the chosen row moves with a quick button; the one bar pauses and undoes it', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { toast } = await import('../web/src/toast.ts');
  const { ToastBar } = await import('../web/src/components/Toast.tsx');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': inbox,
    'POST /api/mail/move': { id: 'mv1', label: 'normal', threads: 1, at: 1, expiresAt: 2 },
    'POST /api/mail/move/mv1/hold': { ok: true },
    'POST /api/mail/move/mv1/resume': { ok: true },
    'POST /api/mail/move/mv1/undo': { ok: true },
    'POST /api/mail/body-token': { url: '/api/mail/body/m1?images=0&token=hidden' },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-row-actions'), 'the row actions');
  const normal = [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-row-actions button')].find((b) => text(b).includes('Normal'))!;
  normal.click();
  await until(() => local.to('POST /api/mail/move').length === 1, 'the move request');
  assert.deepEqual(local.to('POST /api/mail/move')[0]!.body, { ids: ['t1'], label: 'normal' });
  await until(() => toast.value?.text === 'Movido a Normal.', 'the undo bar');

  const barRoot = document.createElement('div');
  document.body.append(barRoot);
  render(h(ToastBar, {}), barRoot);
  await settle();
  const bar = barRoot.querySelector('.toast')!;
  bar.dispatchEvent(new Event('pointerenter'));
  await until(() => local.to('POST /api/mail/move/mv1/hold').length === 1, 'the held window');
  bar.dispatchEvent(new Event('pointerleave'));
  await until(() => local.to('POST /api/mail/move/mv1/resume').length === 1, 'the resumed window');
  const undo = [...barRoot.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Deshacer')!;
  undo.click();
  await until(() => local.to('POST /api/mail/move/mv1/undo').length === 1, 'the undo request');
  assert.equal(toast.value, null);
  render(null, barRoot);
  barRoot.remove();
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('several rows are selected and moved together from the fixed bar', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const second: MailThreadRow = {
    ...inbox.threads[0]!, id: 't2', subject: 'Informe del trimestre', fromName: 'Bea', from: 'bea@example.com',
    label: 'normal', reason: null, important: false, unread: false, hasAttachments: false, messages: 1,
  };
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, threads: [inbox.threads[0]!, second] },
    'POST /api/mail/move': { id: 'mv2', label: 'bulletin', threads: 2, at: 1, expiresAt: 2 },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => root.querySelectorAll('.bt-mail-row').length === 2, 'the two rows');
  ([...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Seleccionar'))!.click();
  await settle();
  const rows = [...root.querySelectorAll<HTMLElement>('.bt-mail-row .ds-row')];
  rows[0]!.click();
  rows[1]!.click();
  await settle();
  assert.match(text(root.querySelector('.bt-mail-selbar') as HTMLElement), /2 seleccionados/);
  const move = root.querySelector<HTMLSelectElement>('.bt-mail-selbar select')!;
  move.value = 'bulletin';
  move.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => local.to('POST /api/mail/move').length === 1, 'the group move');
  assert.deepEqual(local.to('POST /api/mail/move')[0]!.body, { ids: ['t1', 't2'], label: 'bulletin' });
  await until(() => !root.querySelector('.bt-mail-selbar'), 'the bar closes with the selection');
  const { toast, hideToast } = await import('../web/src/toast.ts');
  hideToast(toast.value?.id ?? null);
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('Deshacer of two moves of the same thread goes from the newest to the oldest', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { toast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  let made = 0;
  const local = fakeServer({
    'GET /api/mail/inbox': inbox,
    'POST /api/mail/move': () => ({ id: `mv${++made}`, label: made === 1 ? 'normal' : 'spam', threads: 1, at: 1, expiresAt: 2 }),
    'POST /api/mail/move/mv1/keep': { ok: true },
    'POST /api/mail/move/mv1/undo': { ok: true },
    'POST /api/mail/move/mv2/undo': { ok: true },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-row-actions'), 'the row');
  const click = (label: string): void => {
    ([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-row-actions button')].find((b) => text(b).includes(label)))!.click();
  };
  click('Normal');
  await until(() => made === 1, 'the first move');
  await until(() => toast.value?.text === 'Movido a Normal.', 'the first bar');
  click('Es spam');
  await until(() => made === 2 && toast.value?.text === '2 movidos.', 'the joined bar');
  await toast.value!.undo!();
  await until(() => local.to('POST /api/mail/move/mv1/undo').length === 1 && local.to('POST /api/mail/move/mv2/undo').length === 1, 'both undone');
  const order = local.calls.filter((c) => c.path.endsWith('/undo')).map((c) => c.path);
  assert.deepEqual(order, ['/api/mail/move/mv2/undo', '/api/mail/move/mv1/undo'], 'the newest first');
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('consecutive moves join one bar and its Deshacer undoes them all', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { toast } = await import('../web/src/toast.ts');
  const { ToastBar } = await import('../web/src/components/Toast.tsx');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const second: MailThreadRow = {
    ...inbox.threads[0]!, id: 't2', subject: 'Informe del trimestre', fromName: 'Bea', from: 'bea@example.com',
    label: 'important', reason: null, important: true, unread: false, hasAttachments: false, messages: 1,
  };
  const shared = globalThis.fetch;
  let made = 0;
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, threads: [inbox.threads[0]!, second] },
    'POST /api/mail/move': () => {
      made++;
      return { id: `mv${made}`, label: 'normal', threads: 1, at: 1, expiresAt: 2 };
    },
    'POST /api/mail/move/mv1/keep': { ok: true },
    'POST /api/mail/move/mv1/undo': { ok: true },
    'POST /api/mail/move/mv2/undo': { ok: true },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => root.querySelectorAll('.bt-mail-row').length === 2, 'the two rows');
  const barRoot = document.createElement('div');
  document.body.append(barRoot);
  const clickNormal = (id: string): void => {
    const row = root.querySelector(`.bt-mail-row[data-mail-id="${id}"]`)!;
    ([...row.querySelectorAll<HTMLButtonElement>('.bt-mail-row-actions button')].find((b) => text(b).includes('Normal')))!.click();
  };
  clickNormal('t1');
  await until(() => made === 1, 'the first move');
  render(h(ToastBar, {}), barRoot);
  await settle();
  await until(() => toast.value?.text === 'Movido a Normal.', 'the first bar');
  clickNormal('t2');
  await until(() => made === 2, 'the second move');
  await until(() => toast.value?.text === '2 movidos a Normal.', 'the bar joined them');
  assert.equal(local.to('POST /api/mail/move/mv1/keep').length, 1, 'the first move gets the window again');
  const undo = [...barRoot.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Deshacer')!;
  undo.click();
  await until(() => local.to('POST /api/mail/move/mv1/undo').length === 1 && local.to('POST /api/mail/move/mv2/undo').length === 1, 'both undone');
  render(null, barRoot);
  barRoot.remove();
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('the reader has its own «Mover a» strip and returns to the list after moving', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/thread/t1': thread,
    'GET /api/mail/drafts': { drafts: [] },
    'POST /api/mail/body-token': { url: '/api/mail/body/m1?images=0&token=hidden' },
    'POST /api/mail/move': { id: 'mv3', label: 'spam', threads: 1, at: 1, expiresAt: 2 },
  });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  let back = 0;
  render(h(MailReader, { id: 't1', onBack: () => { back++; } }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-movestrip'), 'the move strip');
  const spam = [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-movestrip button')].find((b) => text(b) === 'Spam')!;
  spam.click();
  await until(() => local.to('POST /api/mail/move').length === 1, 'the reader move');
  assert.deepEqual(local.to('POST /api/mail/move')[0]!.body, { ids: ['t1'], label: 'spam' });
  const { toast, hideToast } = await import('../web/src/toast.ts');
  await until(() => toast.value?.text === 'Movido a Spam.', 'the label name, not the button name');
  await until(() => back === 1, 'back to the list after the move');
  hideToast(toast.value?.id ?? null);
  render(null, root);
  root.remove();
  globalThis.fetch = shared;
});

test('a covering toast pauses the move bar, and Ctrl+Z does not undo it blindly', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { showToast, hideToast, toast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': inbox,
    'POST /api/mail/move': { id: 'mv6', label: 'normal', threads: 1, at: 1, expiresAt: 2 },
    'POST /api/mail/move/mv6/hold': { ok: true },
    'POST /api/mail/move/mv6/resume': { ok: true },
    'POST /api/mail/move/mv6/undo': { ok: true },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-row-actions'), 'the row');
  ([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-row-actions button')].find((b) => text(b).includes('Normal')))!.click();
  await until(() => toast.value?.text === 'Movido a Normal.', 'the move bar');
  const covering = showToast('Otra cosa.');
  await until(() => local.to('POST /api/mail/move/mv6/hold').length === 1, 'the covered bar holds its window');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  await settle();
  assert.equal(local.to('POST /api/mail/move/mv6/undo').length, 0, 'Ctrl+Z does not undo the hidden bar');
  hideToast(covering);
  await until(() => local.to('POST /api/mail/move/mv6/resume').length === 1, 'the bar goes on when it comes back');
  hideToast(toast.value?.id ?? null);
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('closing the bar in pause lets its move go on, never leaves it held', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { toast } = await import('../web/src/toast.ts');
  const { ToastBar } = await import('../web/src/components/Toast.tsx');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': inbox,
    'POST /api/mail/move': { id: 'mv7', label: 'normal', threads: 1, at: 1, expiresAt: 2 },
    'POST /api/mail/move/mv7/hold': { ok: true },
    'POST /api/mail/move/mv7/resume': { ok: true },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-row-actions'), 'the row');
  ([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-row-actions button')].find((b) => text(b).includes('Normal')))!.click();
  await until(() => toast.value?.text === 'Movido a Normal.', 'the move bar');
  const barRoot = document.createElement('div');
  document.body.append(barRoot);
  render(h(ToastBar, {}), barRoot);
  await settle();
  const bar = barRoot.querySelector('.toast')!;
  bar.dispatchEvent(new Event('pointerenter'));
  await until(() => local.to('POST /api/mail/move/mv7/hold').length === 1, 'the pause');
  (barRoot.querySelector('.toast-actions .ds-icon-btn--on-dark') as HTMLButtonElement).click();
  await until(() => local.to('POST /api/mail/move/mv7/resume').length === 1, 'closing resumes the window');
  render(null, barRoot);
  barRoot.remove();
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('a selection over 100 rows moves in batches and stays in one undo bar', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { toast, hideToast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const threads: MailThreadRow[] = Array.from({ length: 101 }, (_, i) => ({
    ...inbox.threads[0]!,
    id: `t${i + 1}`,
    subject: `Correo ${i + 1}`,
  }));
  const shared = globalThis.fetch;
  let made = 0;
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, threads },
    'POST /api/mail/move': (c: { body: unknown }) => {
      const ids = (c.body as { ids: string[] }).ids;
      return { id: `mv${++made}`, label: 'bulletin', threads: ids.length, at: 1, expiresAt: 2 };
    },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => root.querySelectorAll('.bt-mail-row').length === 101, 'the 101 rows');
  ([...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Seleccionar'))!.click();
  await settle();
  ([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-selbar button')].find((b) => text(b) === 'Seleccionar los 101'))!.click();
  await settle();
  const move = root.querySelector<HTMLSelectElement>('.bt-mail-selbar select')!;
  move.value = 'bulletin';
  move.dispatchEvent(new Event('change', { bubbles: true }));
  await until(() => made === 2, 'the two batches');
  assert.deepEqual(local.to('POST /api/mail/move').map((c) => (c.body as { ids: string[] }).ids.length), [100, 1]);
  await until(() => toast.value?.text === '101 movidos a Boletín.', 'one bar for both batches');
  hideToast(toast.value?.id ?? null);
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('changing the filter clears the selection instead of counting rows that are gone', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const second: MailThreadRow = {
    ...inbox.threads[0]!, id: 't2', subject: 'Otro', label: 'normal', reason: null, important: false, messages: 1,
  };
  const local = fakeServer({ 'GET /api/mail/inbox': { ...inbox, threads: [inbox.threads[0]!, second] } });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => root.querySelectorAll('.bt-mail-row').length === 2, 'the rows');
  ([...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Seleccionar'))!.click();
  await settle();
  (root.querySelector('.bt-mail-row .ds-row') as HTMLElement).click();
  await until(() => !!root.querySelector('.bt-mail-selbar'), 'the selection bar');
  mailFilter.value = 'all';
  await until(() => !root.querySelector('.bt-mail-selbar'), 'the selection cleared with the filter');
  render(null, root);
  root.remove();
  assert.equal(local.to('GET /api/mail/inbox').length > 0, true);
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('the mail keys act, their hints follow the switch and a field keeps its keys', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': inbox,
    'POST /api/mail/thread/t1/mark': { ok: true },
    'POST /api/mail/relocate': RELOCATED,
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-row'), 'the row');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  assert.ok(root.querySelector('.bt-mail-row.is-cursor'), 'J chooses the first row');
  assert.ok(root.querySelector('.bt-mail-move-key'), 'the chosen row shows its key hints');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
  await until(() => local.to('POST /api/mail/relocate').length === 1, 'D puts the chosen row in the Trash');
  assert.deepEqual(local.to('POST /api/mail/relocate')[0]!.body, { ids: ['t1'], from: { kind: 'inbox' }, to: { kind: 'trash' } });

  appState.value = stateOf({ lang: 'es', ui: { ...stateOf().ui, keys: { letters: false } } });
  await nextFrame();
  assert.equal(root.querySelector('.bt-mail-move-key'), null, 'the switch hides the hints');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
  await settle();
  assert.equal(local.to('POST /api/mail/relocate').length, 1, 'the switch turns the one-letter keys off');
  ([...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Seleccionar'))!.click();
  await until(() => !!root.querySelector('.bt-mail-selbar'), 'the selection with the switch off');
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await nextFrame();
  assert.equal(root.querySelector('.bt-mail-selbar'), null, 'Esc closes the selection without the one-letter switch');

  const field = document.createElement('input');
  document.body.append(field);
  field.focus();
  field.dispatchEvent(new KeyboardEvent('keydown', { key: 'a', bubbles: true }));
  await settle();
  assert.equal(local.to('POST /api/mail/relocate').length, 1, 'a letter in a field is text, not a shortcut');
  field.remove();

  const { toast, hideToast } = await import('../web/src/toast.ts');
  hideToast(toast.value?.id ?? null);
  appState.value = stateOf({ lang: 'es' });
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('Ctrl+Z undoes the move bar on screen and follows the shared switch', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { toast, hideToast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  let made = 0;
  const local = fakeServer({
    'GET /api/mail/inbox': inbox,
    'POST /api/mail/move': () => ({ id: `mv${++made}`, label: 'normal', threads: 1, at: 1, expiresAt: 2 }),
    'POST /api/mail/move/mv1/undo': { ok: true },
    'POST /api/mail/move/mv2/undo': { ok: true },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-row'), 'the row');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
  await until(() => made === 1 && toast.value?.text === 'Movido a Normal.', 'the move bar');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  await until(() => local.to('POST /api/mail/move/mv1/undo').length === 1, 'Ctrl+Z undoes the visible move');

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
  await until(() => made === 2 && toast.value?.text === 'Movido a Normal.', 'a second move bar');
  appState.value = stateOf({ lang: 'es', ui: { ...stateOf().ui, keys: { letters: false } } });
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'z', ctrlKey: true }));
  await settle();
  assert.equal(local.to('POST /api/mail/move/mv2/undo').length, 0, 'the switch turns Ctrl+Z off too');
  hideToast(toast.value?.id ?? null);
  appState.value = stateOf({ lang: 'es' });
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('X marks the row, Esc closes the selection and the focus comes back', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  const { toast, hideToast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const second: MailThreadRow = {
    ...inbox.threads[0]!, id: 't2', subject: 'Informe del trimestre', fromName: 'Bea', from: 'bea@example.com',
    label: 'important', reason: null, important: true, unread: false, hasAttachments: false, messages: 1,
  };
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': { ...inbox, threads: [inbox.threads[0]!, second] },
    'POST /api/mail/thread/t1/mark': { ok: true },
    'POST /api/mail/relocate': RELOCATED,
    'POST /api/mail/move': { id: 'mvx', label: 'bulletin', threads: 1, at: 1, expiresAt: 2 },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => root.querySelectorAll('.bt-mail-row').length === 2, 'the two rows');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
  await nextFrame();
  assert.ok(root.querySelector('.bt-mail-selbar'), 'X opens the selection');
  const first = root.querySelector('.bt-mail-row[data-mail-id="t1"] .ds-row')!;
  assert.equal(first.getAttribute('aria-pressed'), 'true', 'the row says it is selected');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
  await nextFrame();
  assert.equal(first.getAttribute('aria-pressed'), 'false', 'X marks it off again');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'd' }));
  await until(() => local.to('POST /api/mail/relocate').length === 1, 'D acts on the selected row');
  await nextFrame();
  assert.notEqual(document.activeElement, document.body, 'the focus comes back to the list');

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
  await nextFrame();
  assert.equal(root.querySelector('.bt-mail-selbar'), null, 'Esc closes the selection');
  assert.notEqual(document.activeElement, document.body, 'and does not leave the focus on the body');

  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
  await until(() => local.to('POST /api/mail/move').length === 1, 'a number acts on the selected row');
  await nextFrame();
  hideToast(toast.value?.id ?? null);
  render(null, root);
  root.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('the mail keys work with the card open on a desk, but not with a session beside', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailFilter } = await import('../web/src/mail.ts');
  appState.value = stateOf({ lang: 'es' });
  mailFilter.value = 'important';
  const shared = globalThis.fetch;
  const local = fakeServer({
    'GET /api/mail/inbox': inbox,
    'POST /api/mail/move': { id: 'mv5', label: 'normal', threads: 1, at: 1, expiresAt: 2 },
  });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: 't1', onOpen: () => {} }), root);
  await settle();
  await until(() => !!root.querySelector('.bt-mail-row'), 'the row');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
  await until(() => local.to('POST /api/mail/move').length === 1, 'the card open still moves');
  render(null, root);
  root.remove();

  const beside = document.createElement('div');
  document.body.append(beside);
  render(h(MailList, { selected: null, onOpen: () => {}, keysActive: false }), beside);
  await settle();
  await until(() => !!beside.querySelector('.bt-mail-row'), 'the row beside a session');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'j' }));
  await nextFrame();
  window.dispatchEvent(new KeyboardEvent('keydown', { key: '2' }));
  await settle();
  assert.equal(local.to('POST /api/mail/move').length, 1, 'a session beside keeps its keys');
  const { toast, hideToast } = await import('../web/src/toast.ts');
  hideToast(toast.value?.id ?? null);
  render(null, beside);
  beside.remove();
  mailFilter.value = 'important';
  globalThis.fetch = shared;
});

test('a move to Normal, Boletín or Spam keeps its own sentence, and an unverified one the warning', async () => {
  const { mailBecauseKey } = await import('../web/src/mail-labels.ts');
  assert.equal(mailBecauseKey('important', 'moved'), 'mail.because.moved');
  assert.equal(mailBecauseKey('normal', 'moved'), 'mail.because.moved-normal');
  assert.equal(mailBecauseKey('bulletin', 'moved'), 'mail.because.moved-bulletin');
  assert.equal(mailBecauseKey('spam', 'moved'), 'mail.because.moved-spam');
  assert.equal(mailBecauseKey('important', 'moved-unverified'), 'mail.because.moved-unverified');
  assert.equal(mailBecauseKey('spam', 'moved-blocked'), 'mail.because.moved-blocked');
});

test('the toast announces its text alone; its buttons are outside and a failure is an alert', async () => {
  const { showToast, hideToast, toast } = await import('../web/src/toast.ts');
  const { ToastBar } = await import('../web/src/components/Toast.tsx');
  const root = document.createElement('div');
  document.body.append(root);
  showToast('Hecho.', () => {});
  render(h(ToastBar, {}), root);
  await settle();
  const main = root.querySelector('.toast-main')!;
  assert.equal(main.getAttribute('role'), 'status');
  assert.equal(main.querySelector('button'), null, 'no button inside the announced region');
  assert.ok(root.querySelector('.toast-actions button'), 'the buttons are beside it');
  hideToast(toast.value?.id ?? null);

  showToast('No se pudo mover.', undefined, { alert: true });
  render(h(ToastBar, {}), root);
  await settle();
  assert.equal(root.querySelector('.toast-main')!.getAttribute('role'), 'alert');
  hideToast(toast.value?.id ?? null);
  render(null, root);
  root.remove();
});

test('without a model the inbox says rules only', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const shared = globalThis.fetch;
  fakeServer({ 'GET /api/mail/inbox': { ...inbox, model: false, criteria: true } satisfies MailInboxView });
  const { MailList } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailList, { selected: null, onOpen: () => {} }), root);
  await settle();
  await until(() => /deciden tus reglas/.test(text(root)), 'the rules-only banner');
  assert.doesNotMatch(text(root), /Escribe qué es importante/);
  render(null, root);
  root.remove();
  globalThis.fetch = shared;
});

test('the reader asks for a body ticket, hides remote images and archives the thread', async () => {
  const { appState } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  let back = 0;
  render(h(MailReader, { id: 't1', onBack: () => { back++; } }), root);
  await settle();
  await until(() => /Imágenes remotas ocultas/.test(text(root)), 'the mail reader');
  // Opening an unread thread is the person's click that marks it read (the GET never does).
  await until(() => server.to('POST /api/mail/thread/t1/mark').length === 1, 'the read mark');
  assert.deepEqual(server.to('POST /api/mail/thread/t1/mark')[0]!.body, { seen: true });
  assert.match(text(root), /por tus criterios/);
  assert.doesNotMatch(text(root), /Está en Importante/, 'the plain sentence is gone; the rule reason is on the selector line');
  await until(() => !!root.querySelector('iframe[src*="images=0"]'), 'the body frame');
  const frame = root.querySelector('iframe') as HTMLIFrameElement;
  assert.equal(frame.getAttribute('sandbox'), 'allow-popups allow-popups-to-escape-sandbox');
  assert.match(frame.getAttribute('src') ?? '', /^\/api\/mail\/body\/m1\?images=0&token=hidden$/);
  const first = server.to('POST /api/mail/body-token');
  assert.deepEqual(first.map((c) => c.body), [{ id: 'm1', images: false }]);

  const show = button(root, 'Mostrar imágenes');
  assert.ok(show);
  show.click();
  await settle();
  await until(() => !!root.querySelector('iframe[src*="images=1"]'), 'the body frame with images');
  assert.match((root.querySelector('iframe') as HTMLIFrameElement).getAttribute('src') ?? '', /images=1&token=shown$/);
  assert.deepEqual(server.to('POST /api/mail/body-token').map((c) => c.body), [
    { id: 'm1', images: false },
    { id: 'm1', images: true },
  ]);

  const archive = root.querySelector<HTMLButtonElement>('[aria-label="Archivar"]');
  assert.ok(archive);
  archive.click();
  await settle();
  assert.equal(server.to('POST /api/mail/thread/t1/mark').length, 1, 'read on opening');
  assert.deepEqual(server.to('POST /api/mail/relocate').map((c) => c.body), [{ ids: ['t1'], from: { kind: 'inbox' }, to: { kind: 'archive' } }], 'then archived in the account');
  assert.equal(back, 1);
});

const draftView = (over: Partial<import('../src/shared/mail.ts').MailDraftView> = {}): import('../src/shared/mail.ts').MailDraftView => ({
  id: 'd1', account: 'a1', accountName: 'Trabajo', message: 'm1',
  from: { name: 'Estudio Norte', address: 'facturas@example.com' },
  to: { name: 'Facturas', address: 'facturas@example.com' },
  replyToDiffers: false, replyFrom: 'ana@example.com', accountAddress: 'ana@example.com',
  subject: 'Re: Factura de noviembre',
  text: 'Hola, Bea:\n\nTe paso la factura de marzo.', html: '', state: 'pending', createdAt: Date.now(),
  kind: 'reply', by: 'auto', byName: null, toAll: [{ name: 'Facturas', address: 'facturas@example.com' }], cc: [], bcc: [], savedAt: Date.now(), saved: 'saved', files: [], elsewhere: false,
  ...over,
});

test('the reader shows the reply draft, its recipient, the states and one request per decision', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { mailDraftsTick } = await import('../web/src/mail.ts');
  const { toast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  let current: import('../src/shared/mail.ts').MailDraftView | null = draftView({ replyToDiffers: true });
  const sent: string[] = [];
  const taken: string[] = [];
  const ignored: string[] = [];
  const gate = later<unknown>();
  let draftsFail = false;
  const s = fakeServer({
    'GET /api/mail/thread/t1': thread,
    'GET /api/mail/drafts': () => draftsFail ? failure(500, 'boom') : { drafts: current ? [current] : [] },
    'POST /api/mail/body-token': { url: '/api/mail/body/m1?images=0&token=hidden' },
    'POST /api/mail/drafts/d1/send': () => {
      sent.push('d1');
      return gate.promise.then(() => { current = null; return { draft: draftView({ state: 'sent' }) }; });
    },
    'POST /api/mail/drafts/d1/take': () => { taken.push('d1'); current = null; return { draft: draftView({ state: 'taken' }) }; },
    'POST /api/mail/drafts/d1/ignore': () => { ignored.push('d1'); current = null; return { draft: draftView({ state: 'ignored' }) }; },
  });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const root = document.createElement('div');
  document.body.append(root);
  render(h(MailReader, { id: 't1', onBack: () => {} }), root);
  await settle();
  await until(() => /Borrador de respuesta/.test(text(root)), 'the draft card');
  assert.match(text(root), /Para: Facturas <facturas@example\.com>/);
  assert.match(text(root), /Va a otra dirección/);
  assert.match(text(root), /Te paso la factura de marzo/);
  const status = root.querySelector<HTMLElement>('.bt-mail-draft [role="status"]');
  assert.ok(status, 'the status region is always mounted');
  assert.equal(status.textContent, '', 'and silent while nothing is being sent');

  // A drafts request that fails keeps the card that was already there.
  draftsFail = true;
  mailDraftsTick.value++;
  await settle();
  assert.ok(root.querySelector('.bt-mail-draft'), 'the previous card stays');
  draftsFail = false;

  const send = [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-draft button')].find((b) => b.textContent.trim() === 'Enviar');
  assert.ok(send, 'the draft can be sent');
  // Two clicks in the same tick, before the disabled state paints: one request, not two.
  send!.click();
  send!.click();
  await settle();
  assert.equal(sent.length, 1, 'one request for the two clicks');
  await until(() => /Enviando…/.test(text(root)), 'the sending status');
  assert.equal([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-draft button')].every((b) => b.disabled), true);
  gate.resolve({});
  await until(() => !root.querySelector('.bt-mail-draft'), 'the card after sending');
  assert.equal(document.activeElement, root.querySelector('.bt-mail-reader'), 'the focus is back in the reader');

  // The event the server publishes bumps the signal: the same reader reads the drafts again.
  current = draftView({ text: 'Otro texto para el mismo hilo.' });
  mailDraftsTick.value++;
  await until(() => /Otro texto para el mismo hilo/.test(text(root)), 'the refreshed draft');

  // A thread that moved on: no send, but the person can take it or ignore it.
  current = draftView({ state: 'stale' });
  mailDraftsTick.value++;
  await until(() => /Llegó otro mensaje/.test(text(root)), 'the stale card');
  assert.equal([...root.querySelectorAll<HTMLButtonElement>('.bt-mail-draft button')].some((b) => b.textContent.trim() === 'Enviar'), false);
  assert.ok(root.querySelector('.bt-mail-draft [role="status"]'), 'the status region stays mounted');
  [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-draft button')].find((b) => b.textContent.trim() === 'Lo contesto yo')?.click();
  await until(() => taken.length === 1, 'the take');
  await until(() => !root.querySelector('.bt-mail-draft'), 'the card after taking');

  // An unknown result is said and not offered again.
  current = draftView({ state: 'unknown' });
  mailDraftsTick.value++;
  await until(() => /No sabemos si salió/.test(text(root)), 'the unknown card');
  assert.match(text(root), /No se reintenta/);
  assert.match(text(root), /Revisa Enviados/);
  assert.equal(root.querySelectorAll('.bt-mail-draft button').length, 0);
  assert.ok(root.querySelector('.bt-mail-draft [role="status"]'), 'the status region stays mounted');

  // Ignoring is also the person's decision.
  current = draftView();
  mailDraftsTick.value++;
  await until(() => /Borrador de respuesta/.test(text(root)), 'the draft again');
  [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-draft button')].find((b) => b.textContent.trim() === 'Descartar')?.click();
  await until(() => ignored.length === 1, 'the ignore');
  await until(() => !root.querySelector('.bt-mail-draft'), 'the card after ignoring');
  assert.equal(s.to('GET /api/mail/drafts').length >= 4, true);
  assert.deepEqual(s.to('POST /api/mail/drafts/d1/send').map((c) => c.body), [{}]);
  assert.deepEqual(s.to('POST /api/mail/drafts/d1/take').map((c) => c.body), [{}]);
  assert.deepEqual(s.to('POST /api/mail/drafts/d1/ignore').map((c) => c.body), [{}]);
});

test('a failed send says the server’s own code, not the HTTP status', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { toast } = await import('../web/src/toast.ts');
  appState.value = stateOf({ lang: 'es' });
  let failureNow: { status: number; code: string } = { status: 409, code: 'stale' };
  fakeServer({
    'GET /api/mail/thread/t1': thread,
    'GET /api/mail/drafts': () => ({ drafts: [draftView()] }),
    'POST /api/mail/body-token': { url: '/api/mail/body/m1?images=0&token=hidden' },
    'POST /api/mail/drafts/d1/send': () => failure(failureNow.status, failureNow.code),
  });
  const { MailReader } = await import('../web/src/components/mail/index.ts');
  const cases = [
    { status: 409, code: 'stale', key: 'mail.draftStaleFailed' },
    { status: 409, code: 'not-pending', key: 'mail.draftDecided' },
    { status: 403, code: 'needs-approval', key: 'mail.draftDenied' },
    { status: 403, code: 'denied', key: 'mail.draftDenied' },
    { status: 502, code: 'smtp', key: 'mail.draftSmtpFailed' },
    { status: 502, code: 'unknown', key: 'mail.draftUnknownFailed' },
    { status: 404, code: 'not-found', key: 'mail.draftGone' },
    { status: 503, code: 'no-store', key: 'mail.draftNoStore' },
    { status: 500, code: 'other', key: 'mail.draftSendFailed' },
  ] as const;
  const { t } = await import('../web/src/store.ts');
  for (const one of cases) {
    failureNow = one;
    toast.value = null;
    const root = document.createElement('div');
    document.body.append(root);
    render(h(MailReader, { id: 't1', onBack: () => {} }), root);
    await settle();
    await until(() => /Borrador de respuesta/.test(text(root)), `the card for ${one.code}`);
    [...root.querySelectorAll<HTMLButtonElement>('.bt-mail-draft button')].find((b) => b.textContent.trim() === 'Enviar')?.click();
    await until(() => toast.value?.text === t.value(one.key), `the toast for ${one.code}`);
    assert.equal(toast.value!.text, t.value(one.key), one.code);
    render(null, root);
    await settle();
  }
  toast.value = null;
});
