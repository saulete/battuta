import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf } from './web-dom.ts';
import { appState } from '../web/src/store.ts';
import { lettersOn } from '../web/src/ui-prefs.ts';
import { SHORTCUTS, comboFor } from '../web/src/shortcuts.ts';
const { nextTurnFor, nextTurnTarget } = await import('../web/src/next-turn.ts');

/**
 * Alt+J goes to the next waiting session, in Te toca's order, and wraps. It does not act while
 * typing or under a dialog; as it is a combination, the one-letter switch does not turn it off.
 * `e.code` is the physical key, so it also works on a Mac or a Spanish keyboard.
 */
const key = (over: KeyboardEventInit = {}) => new KeyboardEvent('keydown', { code: 'KeyJ', altKey: true, ...over });

test('no session: nothing to open; several: next, and the last goes round to the first', () => {
  assert.equal(nextTurnTarget([], null), null);
  assert.deepEqual(nextTurnFor(key(), [], null), { kind: 'none' });
  assert.equal(nextTurnTarget(['a'], null), 'a');
  assert.equal(nextTurnTarget(['a', 'b', 'c'], 'a'), 'b');
  assert.equal(nextTurnTarget(['a', 'b', 'c'], 'c'), 'a');
  assert.equal(nextTurnTarget(['a', 'b'], 'x'), 'a', 'from another screen, the first');
  assert.equal(nextTurnTarget(['a'], 'a'), null, 'one session and already there');
  assert.deepEqual(nextTurnFor(key(), ['a'], 'a'), { kind: 'only' }, 'the only one is the one on screen');
});

test('Alt+J is not another shortcut, and `e.code` is the key on a Mac or a Spanish keyboard', () => {
  const combos = SHORTCUTS.flatMap((g) => g.items.flatMap((s) => s.keys.map((c) => `${comboFor(c, false)}|${comboFor(c, true)}`)));
  assert.equal(combos.filter((c) => c.split('|').includes('Alt-j')).length, 1, 'one shortcut, in the general group');
  assert.ok(SHORTCUTS.find((g) => g.id === 'general')!.items.some((s) => s.what === 'shortcuts.nextWaiting'));
  assert.deepEqual(nextTurnFor(key({ key: '∆' }), ['a'], null), { kind: 'open', id: 'a' }, 'the character Option+J writes does not matter');
});

test('another key, typing and a dialog leave it alone; a combination survives the letters switch', () => {
  assert.equal(nextTurnFor(key({ code: 'KeyK' }), ['a'], null), null);
  assert.equal(nextTurnFor(key({ ctrlKey: true }), ['a'], null), null);
  const input = document.createElement('input');
  document.body.append(input);
  input.focus();
  assert.equal(nextTurnFor(key(), ['a'], null), null, 'typing');
  input.remove();
  const menu = document.createElement('div');
  menu.setAttribute('role', 'menu');
  document.body.append(menu);
  assert.equal(nextTurnFor(key(), ['a'], null), null, 'a dialog or menu is open');
  menu.remove();
  // Not a one-letter shortcut: it still works with the letters off.
  appState.value = stateOf({ ui: { sidebar: { collapsed: false, width: 250 }, context: { width: 280 }, keys: { letters: false } } });
  assert.equal(lettersOn(), false);
  assert.deepEqual(nextTurnFor(key(), ['a'], null), { kind: 'open', id: 'a' });
});
