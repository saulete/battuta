import { test } from 'node:test';
import assert from 'node:assert/strict';
import { stateOf, settle, text } from './web-dom.ts';

/**
 * Battuta's list of shortcuts (spec 6, shortcuts like VS Code's): Ajustes › Atajos
 * lists the editor's keys with the others, each one with this system's keys; and every key the list
 * gives for the editor is one the editor really has, on a Mac and elsewhere.
 */
const { SHORTCUTS, comboFor, keyLabel } = await import('../web/src/shortcuts.ts');
const { editorKeys } = await import('../web/src/lib/editor-setup.ts');
const { indentWithTab } = await import('@codemirror/commands');
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ShortcutsSection } = await import('../web/src/screens/SettingsShortcuts.tsx');

/** A key as CodeMirror matches it on that system: `Mod` made ⌘ or Ctrl, modifiers in one order, «A» as Shift+a. */
function canon(key: string, mac: boolean): string {
  const parts = key.split(/-(?!$)/);
  let name = parts.pop()!;
  const mods = new Set(parts.map((m) => (m === 'Mod' ? (mac ? 'Meta' : 'Ctrl') : m === 'Cmd' ? 'Meta' : m === 'Control' ? 'Ctrl' : m)));
  if (/^[A-Z]$/.test(name)) { name = name.toLowerCase(); mods.add('Shift'); }
  return [...[...mods].sort(), name].join('-');
}
/** Every key the editor answers on that system: its keymap, Tab (where you can write) and Ctrl+G. */
function bound(mac: boolean): Set<string> {
  const out = new Set<string>();
  for (const b of [...editorKeys, indentWithTab, { key: 'Ctrl-g' }]) {
    const k = mac ? (b.mac ?? b.key) : b.key;
    if (!k) continue;
    out.add(canon(k, mac));
    if ('shift' in b && b.shift) out.add(canon(`Shift-${k}`, mac));
  }
  return out;
}

test('every key the list gives for the editor is one the editor has, on a Mac and elsewhere', () => {
  const editor = SHORTCUTS.find((g) => g.id === 'editor')!;
  for (const mac of [true, false]) {
    const keys = bound(mac);
    for (const s of editor.items) {
      for (const c of s.keys) {
        const k = comboFor(c, mac);
        // The mouse and Esc-then-Tab are CodeMirror's own handling, tested in editor-keys.test.ts.
        if (/Click|Drag| /.test(k)) continue;
        assert.ok(keys.has(canon(k, mac)), `${s.what}: ${k} (${mac ? 'Mac' : 'other'}) is not a key of the editor`);
      }
    }
  }
});

test('the list has the editor\'s basics and the keys of Ficheros from the earlier PRs', () => {
  const all = (id: string) => SHORTCUTS.find((g) => g.id === id)!.items;
  const has = (id: string, what: string, combo: string) => assert.ok(all(id).some((s) => s.what === what && s.keys.some((c) => comboFor(c, false) === combo || comboFor(c, true) === combo)), `${what} ${combo}`);
  has('editor', 'shortcuts.addNextMatch', 'Mod-d');
  has('editor', 'shortcuts.addCursor', 'Alt-Click');
  has('editor', 'shortcuts.moveLine', 'Alt-ArrowUp');
  has('editor', 'shortcuts.copyLine', 'Shift-Alt-ArrowDown');
  has('editor', 'shortcuts.comment', 'Mod-/');
  has('editor', 'shortcuts.foldUnfold', 'Mod-Alt-[');
  has('editor', 'shortcuts.indent', 'Tab');
  has('editor', 'shortcuts.leaveEditor', 'Escape Tab');
  has('editor', 'shortcuts.goToLine', 'Ctrl-g');
  has('files', 'shortcuts.quickOpen', 'Mod-p');
  has('files', 'shortcuts.projectSearch', 'Mod-Shift-f');
  has('files', 'shortcuts.closeTab', 'Alt-w');
  has('general', 'shortcuts.palette', 'Mod-k');
  has('general', 'shortcuts.assistant', 'Mod-j');
  // No key twice in the editor's part, for the same system.
  for (const mac of [true, false]) {
    const seen = all('editor').flatMap((s) => s.keys.map((c) => canon(comboFor(c, mac), mac)));
    assert.equal(new Set(seen).size, seen.length, mac ? 'Mac' : 'other');
  }
});

test('the keys as this system says them: signs on a Mac, words with «+» elsewhere', () => {
  const es = (w: string) => ({ shift: 'Mayús', enter: 'Intro', escape: 'Esc', delete: 'Supr', backspace: 'Retroceso', home: 'Inicio', end: 'Fin', space: 'Espacio', click: 'clic', drag: 'arrastrar', tab: 'Tab' })[w]!;
  assert.deepEqual(keyLabel('Mod-Shift-f', true, es), ['⇧⌘F'], 'Apple\'s order: ⌃⌥⇧⌘');
  assert.deepEqual(keyLabel('Mod-Shift-f', false, es), ['Ctrl+Mayús+F']);
  assert.deepEqual(keyLabel('Shift-Mod-k', true, es), ['⇧⌘K']);
  assert.deepEqual(keyLabel('Alt-ArrowUp', true, es), ['⌥↑']);
  assert.deepEqual(keyLabel('Shift-Alt-ArrowDown', false, es), ['Mayús+Alt+↓']);
  assert.deepEqual(keyLabel('Alt-Click', true, es), ['⌥ clic']);
  assert.deepEqual(keyLabel('Alt-Click', false, es), ['Alt+clic']);
  assert.deepEqual(keyLabel('Escape Tab', false, es), ['Esc', 'Tab']);
  assert.deepEqual(keyLabel('Ctrl-g', true, es), ['⌃G'], 'Ctrl on a Mac too');
  assert.deepEqual(keyLabel('Mod-Alt-[', true, es), ['⌥⌘[']);
  assert.deepEqual(keyLabel('Ctrl-Space', false, es), ['Ctrl+Espacio']);
});

test('Ajustes › Atajos shows every group with this system\'s keys (jsdom is not a Mac)', async () => {
  appState.value = stateOf({ lang: 'es' });
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(ShortcutsSection, {}), box); });
  await settle();
  const tr = t.value;
  const all = text(box);
  for (const g of SHORTCUTS) assert.ok(all.includes(tr(g.title)), tr(g.title));
  assert.ok(all.includes(tr('shortcuts.moveLine')));
  const keys = [...box.querySelectorAll('kbd')].map((k) => k.textContent);
  assert.ok(keys.includes('Ctrl+Mayús+F'));
  assert.ok(keys.includes('Alt+↑'));
  assert.ok(keys.includes('Ctrl+D'));
  assert.ok(!keys.some((k) => k?.includes('⌘')), 'no Mac signs off a Mac');
  // Each shortcut is a term and its description, for a screen reader too.
  assert.equal(box.querySelectorAll('dt').length, box.querySelectorAll('dd').length);
  render(null, box);
  box.remove();
});

test('Ajustes › Atajos turns the one-letter shortcuts off and on (WCAG 2.1.4); off, their group is not listed', async () => {
  appState.value = stateOf({ lang: 'es' });
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(ShortcutsSection, {}), box); });
  await settle();
  const tr = t.value;
  const sw = box.querySelector<HTMLButtonElement>('button[role="switch"]')!;
  assert.equal(sw.getAttribute('aria-checked'), 'true', 'on by default');
  assert.equal(text(box.querySelector(`#${sw.getAttribute('aria-labelledby')}`)), tr('shortcuts.letters'));
  assert.ok(text(box).includes(tr('shortcuts.nextPrev')));
  await act(async () => { sw.click(); });
  await settle();
  assert.deepEqual(appState.value!.ui.keys, { letters: false });
  assert.equal(box.querySelector('button[role="switch"]')!.getAttribute('aria-checked'), 'false');
  assert.ok(!text(box).includes(tr('shortcuts.nextPrev')), 'the Te toca group goes');
  await act(async () => { box.querySelector<HTMLButtonElement>('button[role="switch"]')!.click(); });
  assert.deepEqual(appState.value!.ui.keys, { letters: true });
  render(null, box);
  box.remove();
});
