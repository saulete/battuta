import { EditorState, type Extension } from '@codemirror/state';
import {
  EditorView, drawSelection, dropCursor, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers,
  rectangularSelection, type KeyBinding,
} from '@codemirror/view';
import { bracketMatching, defaultHighlightStyle, foldGutter, foldKeymap, indentOnInput, syntaxHighlighting } from '@codemirror/language';
import { defaultKeymap, history, historyKeymap, indentWithTab } from '@codemirror/commands';
import { highlightSelectionMatches, searchKeymap } from '@codemirror/search';
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from '@codemirror/autocomplete';
import { lintKeymap } from '@codemirror/lint';

/**
 * The code editor's pieces («Lo básico de un editor de código»): CodeMirror's
 * `basicSetup`, written out so each piece is chosen here, with three changes to work as VS Code
 * does:
 *
 * - **Alt+click (Option+click) adds a cursor**, as in VS Code, instead of CodeMirror's ⌘/Ctrl+click
 *   (kept free for «Ir a la definición», paso 2 of the issue).
 * - **Shift+Alt+drag selects a column** (VS Code's), so a plain Alt+drag does not take the click.
 * - **Tab and Shift+Tab indent** in an editor you can write in. Not a trap for the keyboard: Esc and
 *   then Tab (within two seconds) leaves the editor, as CodeMirror does with its own Tab handling
 *   (and Ctrl+M, Shift+Alt+M on a Mac, turns that mode on for good). A read-only editor never takes
 *   Tab.
 *
 * The keys are CodeMirror's own (they are VS Code's for nearly everything: Alt+↑/↓ move the line,
 * Shift+Alt+↓ copies it, ⌘D adds the next match, ⌘/ comments, ⌘[ and ⌘] indent, ⌘⌥[ folds, ⌘⌥↑/↓ add
 * a cursor above or below…). CodeMirror never takes an Option+letter on a Mac (they type characters:
 * «…», «ñ»), and Battuta adds none: see `macTypes`.
 */

/**
 * Every key binding of the editor but Tab, in the order CodeMirror tries them. Three of CodeMirror's
 * Mac keys are Option with a character (Option+` and Option+I open the completions, Shift+Option+M
 * the Tab mode): on a Mac they go, the first two left to Ctrl+Space, the third to Ctrl+M as on the
 * other systems. CodeMirror would rarely see them (it reads the character typed, «ˆ», not the key),
 * but a keyboard where it does would lose that character.
 */
export const editorKeys: readonly KeyBinding[] = [
  ...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...lintKeymap,
].map((b) => (b.mac && macTypes(b.mac) ? { ...b, mac: undefined } : b));

/** Alt (Option) and a click, without Shift: one more cursor there. */
export const addsCursor = (e: MouseEvent) => !!e.altKey && !e.shiftKey && !e.metaKey && !e.ctrlKey;
/** Shift+Alt and the left button: a column. */
export const selectsColumn = (e: MouseEvent) => !!e.altKey && !!e.shiftKey && e.button === 0;

/**
 * Whether a key, as CodeMirror writes it (`Alt-l`, `Shift-Alt-a`), would take a character a Mac
 * types with Option: Option with a letter, number or sign, without ⌘ or Ctrl. Arrows, Backspace,
 * Delete and the like type nothing.
 */
export function macTypes(key: string): boolean {
  const parts = key.split(/-(?!$)/);
  const name = parts.pop() ?? '';
  const mods = new Set(parts.map((p) => p.toLowerCase()));
  return mods.has('alt') && !mods.has('mod') && !mods.has('cmd') && !mods.has('meta') && !mods.has('ctrl') && !mods.has('control') && [...name].length === 1;
}

export function codeSetup(o: { editable: boolean }): Extension[] {
  return [
    lineNumbers(), highlightActiveLineGutter(), highlightSpecialChars(), history(), foldGutter(), drawSelection(), dropCursor(),
    EditorState.allowMultipleSelections.of(true), indentOnInput(), syntaxHighlighting(defaultHighlightStyle, { fallback: true }),
    bracketMatching(), closeBrackets(), autocompletion(),
    EditorView.clickAddsSelectionRange.of(addsCursor), rectangularSelection({ eventFilter: selectsColumn }),
    highlightActiveLine(), highlightSelectionMatches(),
    keymap.of([...(o.editable ? [indentWithTab] : []), ...editorKeys]),
  ];
}
