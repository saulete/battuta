import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, dom, failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * The full command on the sign-in page: on this machine the server sends `open --print` with
 * absolute paths, and the page shows it in plain words with «Copiar». Without a clipboard the
 * command is left selected and the page says how to copy it with the keyboard. It never reads the
 * clipboard.
 */
const COMMAND = "BATTUTA_HOME='/data/my battuta' /opt/node/bin/node /apps/battuta/src/main.ts open --print";
const srv = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/state': stateOf({ lang: 'es' }),
  'POST /api/login': () => failure(401, 'bad-code'),
  'GET /api/passkeys/available': { enabled: false, registered: 0, app: false, openCommand: { text: COMMAND, windows: false } },
});
dom.reconfigure({ url: 'http://127.0.0.1:4317/' });
document.body.innerHTML = '<div id="app"></div>';
const copied: string[] = [];
let clipboardWorks = true;
let reads = 0;
Object.defineProperty(navigator, 'clipboard', {
  value: {
    writeText: async (s: string) => { if (!clipboardWorks) throw new Error('denied'); copied.push(s); },
    readText: async () => { reads++; return ''; },
  },
  configurable: true,
});
const { act } = await import('preact/test-utils');
const { t } = await import('../web/src/store.ts');
const tr = t.value;
const status = () => text(document.querySelector('.locked-command [role="status"]'));

test('on this machine: the plain words, the command and «Copiar»; the paste field below says where the link comes from', async () => {
  // Inside act: the lock screen asks for the command from an effect.
  await act(async () => { await import('../web/src/main.tsx'); });
  await settle(30);
  await act(async () => { await settle(10); });
  const locked = document.querySelector('.locked')!;
  assert.ok(locked, 'locked: no session');
  assert.equal(srv.to('GET /api/passkeys/available').length, 1);
  assert.ok(text(locked).includes(tr('locked.bodyLocal')));
  assert.ok(!text(locked).includes('npm run open'), 'no folder to look for');
  assert.equal(text(locked.querySelector('.locked-command code')), COMMAND);
  const copy = button(locked, tr('locked.copy'));
  assert.equal(copy.getAttribute('type'), 'button');
  assert.equal(copy.getAttribute('aria-label'), tr('locked.copyLabel'));
  assert.equal(text(locked.querySelector('#locked-paste-hint')), tr('locked.pasteHintLocal'));
  // The command goes before the field: the words say «pégalo aquí abajo».
  const order = [...locked.querySelectorAll('.locked-command, .locked-paste')].map((e) => e.className);
  assert.deepEqual(order, ['locked-command', 'locked-paste']);
});

test('«Copiar»: the command in the clipboard, and said', async () => {
  // From the keyboard: the button has the focus, and keeps it.
  await act(async () => { const b = button(document, tr('locked.copy')); b.focus(); b.click(); });
  await settle(10);
  assert.deepEqual(copied, [COMMAND]);
  assert.equal(status(), tr('locked.copied'));
  assert.equal(document.activeElement, button(document, tr('locked.copy')), 'the focus stays on the button');
});

test('without a clipboard: the command left selected, and how to copy it with the keyboard', async () => {
  clipboardWorks = false;
  window.getSelection()?.removeAllRanges();
  await act(async () => { button(document, tr('locked.copy')).click(); });
  await settle(10);
  assert.equal(copied.length, 1, 'nothing more copied');
  assert.equal(window.getSelection()?.toString(), COMMAND);
  assert.equal(status(), tr('locked.copyFailed'));
  // No clipboard at all (an old browser): the same, said again with a new node so a screen reader
  // reads it again though the words have not changed.
  const before = document.querySelector('.locked-command [role="status"] > *');
  Object.defineProperty(navigator, 'clipboard', { value: undefined, configurable: true });
  window.getSelection()?.removeAllRanges();
  await act(async () => { button(document, tr('locked.copy')).click(); });
  await settle(10);
  assert.equal(window.getSelection()?.toString(), COMMAND);
  assert.equal(status(), tr('locked.copyFailed'));
  const after = document.querySelector('.locked-command [role="status"] > *');
  assert.ok(before && after && before !== after, 'a new node for the same message');
  assert.equal(reads, 0, 'the page never reads the clipboard');
});

test('a used or expired code: it points to the command above, not to a folder', async () => {
  await act(async () => {
    const f = document.querySelector<HTMLInputElement>('.locked-paste input')!;
    f.value = 'AbCdEfGhIjKlMnOpQrStUvWx';
    f.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
  await act(async () => { button(document, tr('locked.pasteGo')).click(); });
  await settle(10);
  assert.equal(text(document.querySelector('.locked-paste [role="alert"]')), tr('locked.pasteExpiredLocal'));
});
