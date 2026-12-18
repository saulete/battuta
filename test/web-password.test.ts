import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, dom, failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The installation's password on the lock screen (spec 4): one secret, no user name. The form only
 * appears when the server says one is set; a wrong attempt is said and the field emptied; a right
 * one keeps the page session and loads the page again. The password is never in the address or in
 * storage.
 */
let login: (body: unknown) => unknown = () => failure(401, 'wrong-password');
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/state': stateOf({ lang: 'es' }),
  'GET /api/password/available': { configured: true },
  'POST /api/login/password': (c: { body: unknown }) => login(c.body),
});
dom.reconfigure({ url: 'http://127.0.0.1:4317/' });
document.body.innerHTML = '<div id="app"></div>';
localStorage.clear();
const reloads: number[] = [];
const { setReload } = await import('../web/src/paste-code.ts');
setReload(() => reloads.push(1));
const { act } = await import('preact/test-utils');
const { t } = await import('../web/src/store.ts');
const tr = t.value;
const rounds = async (n = 4) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const form = () => document.querySelector<HTMLElement>('.locked-password');
const field = () => form()?.querySelector<HTMLInputElement>('input') ?? null;
const error = () => text(form()?.querySelector('[role="alert"]') ?? null);

test('the form is offered, with no user name and nothing sent by itself', async () => {
  await act(async () => { await import('../web/src/main.tsx'); await settle(30); });
  for (let i = 0; i < 20 && !form(); i++) await rounds(1);
  assert.ok(form(), 'the password form');
  assert.equal(form()!.querySelector('label')?.textContent, tr('locked.passwordLabel'));
  assert.ok(text(form()).includes(tr('locked.passwordHint')));
  assert.equal(field()!.value, '');
  assert.equal(field()!.getAttribute('autocomplete'), 'current-password');
  assert.equal(server.to('POST /api/login/password').length, 0, 'nothing sent by itself');
});

test('a wrong password is said, the field emptied and focused, and nothing is kept', async () => {
  login = () => failure(401, 'wrong-password');
  await act(async () => {
    const f = field()!;
    f.value = 'wrong-one';
    f.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button(form()!, tr('locked.passwordGo')).click(); });
  await rounds(3);
  assert.deepEqual(server.to('POST /api/login/password').map((c) => c.body), [{ password: 'wrong-one' }]);
  assert.equal(error(), tr('locked.passwordWrong'));
  assert.equal(field()!.value, '', 'never kept');
  assert.equal(document.activeElement, field(), 'ready for the next try');
  assert.equal(localStorage.getItem('battuta.session'), null);
});

test('too many attempts: the server says so and the page repeats it', async () => {
  login = () => failure(429, 'too-many');
  await act(async () => {
    const f = field()!;
    f.value = 'another';
    f.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button(form()!, tr('locked.passwordGo')).click(); });
  await rounds(3);
  assert.equal(error(), tr('locked.passwordTooMany'));
});

test('the right password: the session kept and the page loaded again; the password is kept nowhere', async () => {
  login = () => ({ session: 'page-session' });
  await act(async () => {
    const f = field()!;
    f.value = 'correct horse battery staple';
    f.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => { button(form()!, tr('locked.passwordGo')).click(); });
  await rounds(3);
  assert.equal(localStorage.getItem('battuta.session'), 'page-session');
  assert.equal(reloads.length, 1);
  assert.ok(!JSON.stringify(localStorage).includes('correct horse battery staple'), 'the password is kept nowhere');
  assert.equal(field()!.value, '');
});
