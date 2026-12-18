import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, dom, failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Pegar código o enlace» on the lock screen (spec 4): a window with no address bar (Safari's
 * app, the iPhone's home screen) signs in with the link of `battuta open --print` or its code alone.
 * The page takes the code out of the link without opening it, and redeems it only when the person
 * presses «Entrar»: nothing in the address fills the field or sends it. A link of another Battuta,
 * or text that is not a code, sends nothing. The code is never kept: the field empties after each try.
 */
const CODE = 'AbCdEfGhIjKlMnOpQrStUvWx';
let login: () => unknown = () => ({ session: 'page-session' });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/login': () => login(), 'GET /api/state': stateOf({ lang: 'es' }) });
// Opened from somewhere else, with things in the address that look like a code: none is used.
dom.reconfigure({ url: `http://127.0.0.1:4317/?code=${CODE}#paste=${CODE}` });
document.body.innerHTML = '<div id="app"></div>';
const reloads: number[] = [];
const { codeFromPaste } = await import('../web/src/paste-code.ts');
const { setReload } = await import('../web/src/paste-code.ts');
setReload(() => reloads.push(1));
const { act } = await import('preact/test-utils');
const { t } = await import('../web/src/store.ts');
const tr = t.value;

const ORIGIN = 'http://127.0.0.1:4317';
test('what the field takes: the link of battuta open or its code alone; anything else sends nothing', () => {
  assert.deepEqual(codeFromPaste(`${ORIGIN}/#c=${CODE}`, ORIGIN), { code: CODE });
  assert.deepEqual(codeFromPaste(`  ${ORIGIN}/?open=docs%2Fa.md#c=${CODE}&to=session/s1 \n`, ORIGIN), { code: CODE }, 'the file and the screen are left out');
  assert.deepEqual(codeFromPaste(CODE, ORIGIN), { code: CODE });
  assert.deepEqual(codeFromPaste(` ${CODE}\n`, ORIGIN), { code: CODE });
  // What a paste brings along: a full stop, quotes, <…>, words before it, no http://, the hash alone.
  for (const s of [`${ORIGIN}/#c=${CODE}.`, `"${ORIGIN}/#c=${CODE}"`, `<${ORIGIN}/#c=${CODE}>`, `«${CODE}»`, `Abre ${ORIGIN}/#c=${CODE} en Battuta`, `127.0.0.1:4317/#c=${CODE}`, `#c=${CODE}`]) {
    assert.deepEqual(codeFromPaste(s, ORIGIN), { code: CODE }, s);
  }
  assert.deepEqual(codeFromPaste(`localhost:4317/#c=${CODE}`, ORIGIN), { error: 'other-battuta' }, 'another address for the same machine: said, the code alone still works');
  assert.deepEqual(codeFromPaste('http://127.0.0.1:5000/#c=' + CODE, ORIGIN), { error: 'other-battuta' }, 'another port');
  assert.deepEqual(codeFromPaste('https://battuta.example.org/#c=' + CODE, ORIGIN), { error: 'other-battuta' }, 'another address');
  for (const bad of ['', 'hola', 'abc123', `${CODE}$`, `ftp://127.0.0.1:4317/#c=${CODE}`, `${CODE} ${CODE}`, `${ORIGIN}/`, `${ORIGIN}/#c=corto`, `${ORIGIN}/#/session/s1`, `javascript:alert(1)//#c=${CODE}`, 'x'.repeat(201)]) {
    assert.deepEqual(codeFromPaste(bad, ORIGIN), { error: 'not-code' }, bad);
  }
});

const field = () => document.querySelector<HTMLInputElement>('.locked input');
const logins = () => server.calls.filter((c) => c.path === '/api/login');
async function paste(value: string) {
  await act(async () => {
    const f = field()!;
    f.value = value;
    f.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await act(async () => { button(document, tr('locked.pasteGo')).click(); });
  await settle(10);
}

test('the lock screen: an empty field with its label; the address fills nothing and sends nothing', async () => {
  await import('../web/src/main.tsx');
  await settle(30);
  assert.ok(document.querySelector('.locked'), 'locked: no session, no code in the address');
  const f = field()!;
  assert.equal(f.value, '');
  assert.equal(document.querySelector(`label[for="${f.id}"]`)?.textContent, tr('locked.pasteLabel'));
  for (const [attr, value] of [['autocomplete', 'off'], ['spellcheck', 'false'], ['autocorrect', 'off'], ['autocapitalize', 'off']] as const) assert.equal(f.getAttribute(attr), value, attr);
  assert.deepEqual(server.calls.filter((c) => c.method !== 'GET').map((c) => c.path), [], 'nothing sent by itself');
  // No command from the server (another machine, a server, an extension): the words of always.
  assert.ok(text(document.querySelector('.locked')).includes(tr('locked.body')));
  assert.equal(document.querySelector('.locked-command'), null);
  assert.equal(text(document.querySelector('#locked-paste-hint')), tr('locked.pasteHint'));
});

test('text that is not a code, or a link of another Battuta: said, nothing sent', async () => {
  await paste('hola');
  assert.equal(logins().length, 0);
  assert.equal(text(document.querySelector('.locked [role="alert"]')), tr('locked.pasteInvalid'));
  await paste(`http://127.0.0.1:5000/#c=${CODE}`);
  assert.equal(logins().length, 0);
  assert.equal(text(document.querySelector('.locked [role="alert"]')), tr('locked.pasteOther'));
});

test('a used or expired code: said, and the field emptied', async () => {
  login = () => failure(401, 'bad-code');
  await paste(`${ORIGIN}/#c=${CODE}`);
  assert.deepEqual(logins().map((c) => c.body), [{ code: CODE }]);
  assert.equal(text(document.querySelector('.locked [role="alert"]')), tr('locked.pasteExpired'));
  assert.equal(field()!.value, '', 'never kept');
  assert.equal(localStorage.getItem('battuta.session'), null);
});

test('a Battuta that takes no codes (people sign in their own way): said', async () => {
  login = () => failure(403, 'people-sign-in');
  await paste(CODE);
  assert.equal(text(document.querySelector('.locked [role="alert"]')), tr('locked.pastePeople'));
});

test('another 403 (an address or origin the server does not know) or no answer: «could not sign in», never «takes no codes»', async () => {
  login = () => failure(403, 'bad-origin');
  await paste(CODE);
  assert.equal(text(document.querySelector('.locked [role="alert"]')), tr('locked.pasteFailed'));
  login = () => failure(500, 'boom');
  await paste(CODE);
  assert.equal(text(document.querySelector('.locked [role="alert"]')), tr('locked.pasteFailed'));
  // The message belongs to the field, and focus stays in it for the next try.
  assert.match(field()!.getAttribute('aria-describedby') ?? '', /locked-paste-error/);
  assert.equal(document.activeElement, field());
});

test('the link pasted and «Entrar»: one request with the code, the session kept, the page loaded again', async () => {
  login = () => ({ session: 'page-session' });
  const before = logins().length;
  await paste(`${ORIGIN}/#c=${CODE}`);
  assert.deepEqual(logins().slice(before).map((c) => c.body), [{ code: CODE }]);
  assert.equal(localStorage.getItem('battuta.session'), 'page-session');
  assert.equal(reloads.length, 1);
  assert.equal(field()!.value, '');
  assert.ok(!JSON.stringify(localStorage).includes(CODE) && !JSON.stringify(sessionStorage).includes(CODE), 'the code is kept nowhere');
});
