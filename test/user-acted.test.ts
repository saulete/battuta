import { test } from 'node:test';
import assert from 'node:assert/strict';
import './web-dom.ts';

/**
 * What counts as the user acting in the page (spec 4): a click or touch, a key, or the
 * wheel (reading a chat with the wheel and going Back marks it seen). What a page gets without
 * anyone in front (its focus, a new address, the pointer passing over it) does not.
 */
const { userActed } = await import('../web/src/user-acted.ts');

test('the focus, a new address or the pointer passing by is not acting; the wheel is', async () => {
  assert.equal(userActed.value, false);
  window.dispatchEvent(new Event('focus'));
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  document.body.dispatchEvent(new Event('mousemove', { bubbles: true }));
  document.body.dispatchEvent(new Event('scroll'));
  assert.equal(userActed.value, false);
  const chat = document.createElement('div');
  document.body.append(chat);
  // Not bubbling, and stopped where it lands: the window still hears it first, in the capture phase.
  chat.addEventListener('wheel', (e) => e.stopPropagation());
  chat.dispatchEvent(new Event('wheel'));
  assert.equal(userActed.value, true);
});
