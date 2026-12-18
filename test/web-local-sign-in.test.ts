import { test } from 'node:test';
import assert from 'node:assert/strict';
import { UNTIL_MS } from './until.ts';
import { button, dom, failure, fakeServer, later, nextFrame, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Entrar en este equipo» on the lock screen (spec 4): a big button first, and below it, small,
 * «¿Desde otro sitio?» with the paste field and, folded, how to get the code. Pressing it shows the
 * four digits the system's question shows too; the session comes only with its «Permitir». Each
 * other answer is said, with the paste field as the way out; nothing is sent by itself.
 */
let available: unknown = { available: true };
let opened: () => unknown = () => ({ id: 'request-id-of-the-page', digits: '4821' });
let waited = later<unknown>();
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/state': stateOf({ lang: 'es' }),
  'GET /api/local-sign-in': () => available,
  'POST /api/local-sign-in': () => opened(),
  'POST /api/local-sign-in/wait': () => waited.promise,
});
dom.reconfigure({ url: 'http://127.0.0.1:4317/' });
document.body.innerHTML = '<div id="app"></div>';
const reloads: number[] = [];
const { setReload } = await import('../web/src/paste-code.ts');
setReload(() => reloads.push(1));
const { act } = await import('preact/test-utils');
const { t } = await import('../web/src/store.ts');
const tr = t.value;

const go = () => [...document.querySelectorAll<HTMLButtonElement>('.locked button')].find((b) => text(b) === tr('locked.localGo'));
const alert = () => text(document.querySelector('.locked-local [role="alert"]'));
const posts = (path: string) => server.calls.filter((c) => c.method === 'POST' && c.path === path);
/** Preact runs effects (the focus) on the next animation frame: wait for one after each step. */
const frame = nextFrame;
async function press() {
  waited = later<unknown>();
  await act(async () => { go()!.click(); });
  await settle(10);
  await frame();
}
async function answer(v: unknown) {
  await act(async () => { waited.resolve(v); });
  await settle(10);
  await frame();
}

test('the lock screen: the button first; the paste field below, under «¿Desde otro sitio?», with how to get the code folded', async () => {
  await import('../web/src/main.tsx');
  // The button comes after the lock screen asks whether it is offered.
  for (const end = Date.now() + UNTIL_MS; !go() && Date.now() < end;) await settle(10);
  const b = go();
  assert.ok(b, 'the button');
  assert.ok(b.classList.contains('locked-local-go'));
  const other = document.querySelector('.locked-other')!;
  assert.ok(other, '«¿Desde otro sitio?»');
  assert.ok(b.compareDocumentPosition(other) & 4, 'the button before it');
  assert.ok(text(other).includes(tr('locked.otherTitle')));
  assert.ok(other.querySelector('#locked-paste-code'), 'the paste field inside');
  const how = other.querySelector('details')!;
  assert.equal(how.open, false, 'folded');
  assert.equal(text(how.querySelector('summary')), tr('locked.otherHow'));
  assert.ok(text(how).includes(tr('locked.body')));
  assert.deepEqual(server.calls.filter((c) => c.method !== 'GET').map((c) => c.path), [], 'nothing sent by itself');
});

test('pressed: the digits to check, the wait for the answer; «No permitir» said, and the button back', async () => {
  await press();
  assert.equal(posts('/api/local-sign-in').length, 1);
  assert.deepEqual(posts('/api/local-sign-in/wait').at(-1)!.body, { id: 'request-id-of-the-page' });
  const waiting = document.querySelector('.locked-local [role="status"]')!;
  assert.ok(text(waiting).includes(tr('locked.localWaiting')));
  assert.equal(text(waiting.querySelector('.locked-local-digits [aria-hidden="true"]')), '4821');
  assert.equal(text(waiting.querySelector('.locked-local-digits .sr-only')), '4 8 2 1', 'read digit by digit');
  assert.equal(document.activeElement, button(document.querySelector('.locked-local')!, tr('locked.localCancel')), 'focus on «Cancelar» while waiting');
  assert.equal(waiting.querySelector('button'), null, '«Cancelar» outside the status');
  assert.equal(go(), undefined, 'no second press while it waits');
  await answer(failure(403, 'denied'));
  assert.equal(alert(), tr('locked.localDenied'));
  assert.ok(go());
  assert.equal(document.activeElement, go(), 'focus back on the button');
  assert.equal(localStorage.getItem('battuta.session'), null);
});

test('no answer in time, a question already open, too many: each said, the button still there', async () => {
  await press();
  await answer(failure(408, 'timeout'));
  assert.equal(alert(), tr('locked.localTimeout'));
  opened = () => failure(409, 'busy');
  await press();
  assert.equal(alert(), tr('locked.localBusy'));
  opened = () => failure(429, 'too-many');
  await press();
  assert.equal(alert(), tr('locked.localTooMany'));
  assert.ok(go());
  opened = () => ({ id: 'request-id-of-the-page', digits: '4821' });
});

test('«Cancelar»: the wait dropped, which closes the question; nothing said', async () => {
  await press();
  const cancel = button(document.querySelector('.locked-local')!, tr('locked.localCancel'));
  await act(async () => { cancel.click(); });
  await settle(10);
  assert.ok(go());
  assert.equal(document.querySelector('.locked-local [role="alert"]'), null);
  await answer({ session: 'too-late' });
  assert.equal(localStorage.getItem('battuta.session'), null, 'an answer after the cancel is not taken');
});

test('«Permitir»: the session kept and the page loaded again', async () => {
  await press();
  await answer({ session: 'page-session' });
  assert.equal(localStorage.getItem('battuta.session'), 'page-session');
  assert.equal(reloads.length, 1);
  localStorage.removeItem('battuta.session');
});

test('the question cannot be shown, or this window is not of this account: said, and the button gone', async () => {
  for (const [res, key] of [[failure(503, 'unavailable'), 'locked.localUnavailable'], [failure(403, 'unknown-user'), 'locked.localUnknownUser'], [failure(403, 'not-local'), 'locked.localNotLocal']] as const) {
    opened = () => res;
    available = { available: true };
    // A fresh lock screen each time.
    const { render, h } = await import('preact');
    const { App } = await import('../web/src/app.tsx');
    await act(async () => { render(null, document.getElementById('app')!); });
    await act(async () => { render(h(App, {}), document.getElementById('app')!); });
    await settle(20);
    await press();
    assert.equal(go(), undefined, key);
    assert.equal(text(document.querySelector('.locked-local [role="alert"]')), tr(key));
    assert.ok(document.querySelector('#locked-paste-code'), 'the paste field stays');
    assert.equal(document.activeElement, document.querySelector('#locked-paste-code'), 'focus on the paste field');
  }
});

test('not offered (another machine, a server, no dialog): no button, the screen as it was', async () => {
  available = { available: false };
  const { render, h } = await import('preact');
  const { App } = await import('../web/src/app.tsx');
  await act(async () => { render(null, document.getElementById('app')!); });
  await act(async () => { render(h(App, {}), document.getElementById('app')!); });
  await settle(20);
  assert.equal(go(), undefined);
  assert.equal(document.querySelector('.locked-other'), null);
  assert.ok(text(document.querySelector('.locked')).includes(tr('locked.body')), 'how to get the code, unfolded');
  assert.ok(document.querySelector('#locked-paste-code'));
});

test('with the button, the full command of this machine with «Copiar» is folded under «¿Desde otro sitio?»', async () => {
  available = { available: true };
  opened = () => ({ id: 'request-id-of-the-page', digits: '4821' });
  server.routes['GET /api/passkeys/available'] = { enabled: false, registered: 0, app: false, openCommand: { text: "'/usr/local/bin/node' '/opt/battuta/src/main.ts' open --print", windows: false } };
  const { render, h } = await import('preact');
  const { App } = await import('../web/src/app.tsx');
  await act(async () => { render(null, document.getElementById('app')!); });
  await act(async () => { render(h(App, {}), document.getElementById('app')!); });
  for (let i = 0; i < 50 && !(document.querySelector('.locked-command') && go()); i++) await settle(10);
  const box = document.querySelector('.locked-command')!;
  assert.ok(box, 'the command is there');
  const how = box.closest('details')!;
  assert.ok(how, 'inside the folded part');
  assert.equal(how.open, false, 'folded');
  assert.ok(how.closest('.locked-other'), 'under «¿Desde otro sitio?»');
  assert.ok(go()!.compareDocumentPosition(how) & 4, 'after the button');
  assert.ok(button(box, tr('locked.copy')), '«Copiar» with it');
  assert.ok(text(how).includes(tr('locked.bodyLocal')));
  delete server.routes['GET /api/passkeys/available'];
});
