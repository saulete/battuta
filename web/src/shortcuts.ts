import type { Key } from '../../src/shared/i18n/t.ts';

/**
 * Battuta's list of keyboard shortcuts (spec 6), shown in Ajustes › Atajos. Each key is written as
 * CodeMirror writes it (`Mod-Shift-f`, `Alt-ArrowUp`; `Mod` is ⌘ on a Mac and Ctrl elsewhere), so
 * the editor's ones can be checked against the editor's own keymap (test/editor-keys.test.ts).
 * Several keys in a row (Esc, then Tab) go with a space; a mouse click is `Click`, a drag `Drag`.
 */
export type Combo = string | { mac: string; other: string };
export interface Shortcut { keys: Combo[]; what: Key }
export interface ShortcutGroup { id: 'general' | 'yourTurn' | 'mail' | 'composer' | 'files' | 'editor'; title: Key; note?: Key; items: Shortcut[] }

export const SHORTCUTS: ShortcutGroup[] = [
  {
    id: 'general', title: 'shortcuts.general', items: [
      { keys: ['Mod-k'], what: 'shortcuts.palette' },
      { keys: ['Mod-j'], what: 'shortcuts.assistant' },
      { keys: ['Alt-j'], what: 'shortcuts.nextWaiting' },
      { keys: ['Escape'], what: 'shortcuts.escape' },
      { keys: ['Alt-Shift-p'], what: 'shortcuts.pin' },
      { keys: ['Mod-f'], what: 'shortcuts.chatFind' },
    ],
  },
  {
    id: 'yourTurn', title: 'shortcuts.yourTurn', note: 'keys.notInField', items: [
      { keys: ['j', 'k'], what: 'shortcuts.nextPrev' },
      { keys: ['a'], what: 'shortcuts.allow' },
      { keys: ['d'], what: 'shortcuts.deny' },
      { keys: ['1…9'], what: 'shortcuts.answer' },
      { keys: ['0'], what: 'shortcuts.answerOther' },
      { keys: ['Enter'], what: 'shortcuts.openAsk' },
    ],
  },
  {
    id: 'mail', title: 'shortcuts.mail', note: 'keys.notInField', items: [
      { keys: ['j', 'k'], what: 'shortcuts.mailNextPrev' },
      { keys: ['a'], what: 'shortcuts.mailArchive' },
      { keys: ['d'], what: 'shortcuts.mailDiscard' },
      { keys: ['1…4'], what: 'shortcuts.mailMove' },
      { keys: ['x'], what: 'shortcuts.mailSelect' },
      { keys: ['Mod-z'], what: 'shortcuts.mailUndo' },
      { keys: ['Escape'], what: 'shortcuts.mailEscape' },
    ],
  },
  {
    id: 'composer', title: 'shortcuts.composer', items: [
      { keys: ['Enter'], what: 'shortcuts.send' },
      { keys: ['Shift-Enter'], what: 'shortcuts.newLine' },
      { keys: ['Shift-Tab'], what: 'shortcuts.permissions' },
      { keys: ['ArrowUp'], what: 'shortcuts.lastSent' },
      { keys: ['/', '@'], what: 'shortcuts.commandsFiles' },
    ],
  },
  {
    id: 'files', title: 'shortcuts.files', items: [
      { keys: ['Mod-p'], what: 'shortcuts.quickOpen' },
      { keys: ['Mod-Shift-f'], what: 'shortcuts.projectSearch' },
      { keys: ['Mod-s'], what: 'shortcuts.save' },
      { keys: ['Alt-w'], what: 'shortcuts.closeTab' },
      { keys: ['Alt-,', 'Alt-.'], what: 'shortcuts.prevNextTab' },
      { keys: ['ArrowLeft', 'ArrowRight', 'Home', 'End'], what: 'shortcuts.tabStrip' },
      { keys: ['Delete', 'Backspace'], what: 'shortcuts.tabStripClose' },
    ],
  },
  {
    id: 'editor', title: 'shortcuts.editor', note: 'shortcuts.editorNote', items: [
      { keys: ['Ctrl-g'], what: 'shortcuts.goToLine' },
      { keys: ['Mod-f'], what: 'shortcuts.find' },
      { keys: [{ mac: 'Mod-g', other: 'F3' }, { mac: 'Shift-Mod-g', other: 'Shift-F3' }], what: 'shortcuts.findNextPrev' },
      { keys: ['Mod-d'], what: 'shortcuts.addNextMatch' },
      { keys: ['Mod-Shift-l'], what: 'shortcuts.selectAllMatches' },
      { keys: ['Alt-Click'], what: 'shortcuts.addCursor' },
      { keys: ['Mod-Alt-ArrowUp', 'Mod-Alt-ArrowDown'], what: 'shortcuts.addCursorAboveBelow' },
      { keys: ['Shift-Alt-Drag'], what: 'shortcuts.columnSelect' },
      { keys: ['Escape'], what: 'shortcuts.oneCursor' },
      { keys: ['Mod-u'], what: 'shortcuts.undoSelection' },
      { keys: ['Alt-ArrowUp', 'Alt-ArrowDown'], what: 'shortcuts.moveLine' },
      { keys: ['Shift-Alt-ArrowUp', 'Shift-Alt-ArrowDown'], what: 'shortcuts.copyLine' },
      { keys: ['Shift-Mod-k'], what: 'shortcuts.deleteLine' },
      { keys: ['Mod-Enter'], what: 'shortcuts.blankLine' },
      { keys: [{ mac: 'Ctrl-l', other: 'Alt-l' }], what: 'shortcuts.selectLine' },
      { keys: ['Mod-i'], what: 'shortcuts.selectParent' },
      { keys: ['Mod-/'], what: 'shortcuts.comment' },
      { keys: [{ mac: 'Ctrl-Shift-a', other: 'Shift-Alt-a' }], what: 'shortcuts.blockComment' },
      { keys: ['Tab', 'Shift-Tab'], what: 'shortcuts.indent' },
      { keys: ['Mod-]', 'Mod-['], what: 'shortcuts.indentMoreLess' },
      { keys: ['Escape Tab'], what: 'shortcuts.leaveEditor' },
      { keys: ['Ctrl-m'], what: 'shortcuts.tabMode' },
      { keys: [{ mac: 'Mod-Alt-[', other: 'Ctrl-Shift-[' }, { mac: 'Mod-Alt-]', other: 'Ctrl-Shift-]' }], what: 'shortcuts.foldUnfold' },
      { keys: ['Ctrl-Alt-[', 'Ctrl-Alt-]'], what: 'shortcuts.foldUnfoldAll' },
      { keys: ['Shift-Mod-\\'], what: 'shortcuts.matchingBracket' },
      { keys: ['Ctrl-Space'], what: 'shortcuts.suggest' },
      { keys: ['Mod-z', { mac: 'Mod-Shift-z', other: 'Mod-y' }], what: 'shortcuts.undoRedo' },
    ],
  },
];

/** The key for this system: a Mac's, or that of the others (Windows, Linux). */
export const comboFor = (c: Combo, mac: boolean): string => (typeof c === 'string' ? c : mac ? c.mac : c.other);

const MOD_ORDER_MAC = ['Ctrl', 'Alt', 'Shift', 'Cmd'];
const MOD_ORDER = ['Ctrl', 'Shift', 'Alt', 'Cmd'];
const MAC_SIGN: Record<string, string> = { Ctrl: '⌃', Alt: '⌥', Shift: '⇧', Cmd: '⌘' };
const ARROWS: Record<string, string> = { ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→' };

/** The page's word for a named key: Mayús, Supr, Intro, clic… */
export type KeyWord = 'shift' | 'enter' | 'escape' | 'delete' | 'backspace' | 'home' | 'end' | 'space' | 'click' | 'drag' | 'tab';

/**
 * A combo as the person's keyboard says it, one string per step (Esc, then Tab): signs together on
 * a Mac (⇧⌘F, ⌥↑, ⌥ clic), words with «+» elsewhere (Ctrl+Mayús+F, Alt+↑, Alt+clic).
 */
export function keyLabel(combo: string, mac: boolean, word: (name: KeyWord) => string): string[] {
  return combo.split(' ').map((step) => {
    const parts = step.split(/-(?!$)/);
    const name = parts.pop()!;
    const order = mac ? MOD_ORDER_MAC : MOD_ORDER;
    const mods = [...new Set(parts.map((m) => (m === 'Mod' ? (mac ? 'Cmd' : 'Ctrl') : m === 'Meta' ? 'Cmd' : m)))].sort((a, b) => order.indexOf(a) - order.indexOf(b));
    const named: Record<string, string> = {
      Enter: word('enter'), Escape: word('escape'), Delete: word('delete'), Backspace: mac ? '⌫' : word('backspace'), Home: word('home'), End: word('end'),
      Space: word('space'), Click: word('click'), Drag: word('drag'), Tab: mac ? '⇥' : word('tab'),
    };
    const key = ARROWS[name] ?? named[name] ?? (name.length === 1 ? name.toUpperCase() : name);
    if (!mac) return [...mods.map((m) => (m === 'Shift' ? word('shift') : m)), key].join('+');
    const signs = mods.map((m) => MAC_SIGN[m]!).join('');
    // A word after the signs keeps a space (⌥ clic, ⌃ Espacio); a sign or a letter does not (⇧⌘F, ⌥↑).
    return signs && key.length > 1 && !/^[←↑→↓⌫⇥]$/.test(key) ? `${signs} ${key}` : signs + key;
  });
}
