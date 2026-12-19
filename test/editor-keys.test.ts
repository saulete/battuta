import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dom } from './web-dom.ts';
import { UNTIL_MS } from './until.ts';

// CodeMirror asks `instanceof Window` when it scrolls; jsdom's own class, for the page's globals.
Object.defineProperty(globalThis, 'Window', { value: (dom.window as unknown as { Window: unknown }).Window, configurable: true, writable: true });
// jsdom lays nothing out: a text range measures as nothing, as an element does.
const RangeClass = (dom.window as unknown as { Range: { prototype: Record<string, unknown> } }).Range;
RangeClass.prototype.getClientRects = () => [];
RangeClass.prototype.getBoundingClientRect = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 });

/**
 * «Lo básico de un editor de código»: the editor's keys, pressed on a real CodeMirror
 * editor in jsdom (not a Mac there: Mod is Ctrl). Each test says what the document and the
 * selection are after the key, as a person would see them.
 */
const { createEditor, language } = await import('../web/src/lib/editor.ts');
const { EditorView } = await import('@codemirror/view');
const { foldedRanges } = await import('@codemirror/language');
const { addsCursor, selectsColumn, editorKeys, macTypes } = await import('../web/src/lib/editor-setup.ts');

/** The key's place on a US keyboard (what `keyCode` says): Shift+[ types «{» on the same key. */
const KEY_CODES: Record<string, number> = { Tab: 9, Enter: 13, Escape: 27, ArrowUp: 38, ArrowDown: 40, ArrowLeft: 37, ArrowRight: 39, '/': 191, '[': 219, '{': 219, ']': 221, '}': 221, '\\': 220, '|': 220 };

function editor(path: string, text: string, o: { readOnly?: boolean } = {}) {
  const box = document.createElement('div');
  document.body.append(box);
  let changed = text;
  const ed = createEditor(box, path, text, { readOnly: !!o.readOnly, onChange: (t) => { changed = t; }, onSave: () => {} });
  const view = EditorView.findFromDOM(box)!;
  return {
    view, text: () => view.state.doc.toString(), changed: () => changed,
    /** Puts the cursor (or a selection) there, as offsets of the text. */
    select: (anchor: number, head = anchor) => view.dispatch({ selection: { anchor, head } }),
    ranges: () => view.state.selection.ranges.map((r) => [r.from, r.to]),
    /** A key as the browser sends it (`Ctrl-Shift-{` is Ctrl+Shift+[ on a US keyboard). Whether the editor took it. */
    press(combo: string): boolean {
      const parts = combo.split(/-(?!$)/);
      const key = parts.pop()!;
      const has = (m: string) => parts.includes(m);
      const e = new KeyboardEvent('keydown', {
        key, bubbles: true, cancelable: true, ctrlKey: has('Ctrl'), altKey: has('Alt'), shiftKey: has('Shift'), metaKey: has('Meta'),
        keyCode: KEY_CODES[key] ?? (key.length === 1 ? key.toUpperCase().charCodeAt(0) : 0),
      } as KeyboardEventInit);
      view.contentDOM.dispatchEvent(e);
      return e.defaultPrevented;
    },
    destroy: () => { ed.destroy(); box.remove(); },
  };
}

test('Alt+↑/↓ move the line, Shift+Alt+↑/↓ copy it, Ctrl+Shift+K deletes it, Ctrl+Enter opens a line below', () => {
  const ed = editor('a.ts', 'one\ntwo\nthree');
  ed.select(5);
  assert.ok(ed.press('Alt-ArrowDown'));
  assert.equal(ed.text(), 'one\nthree\ntwo');
  assert.ok(ed.press('Alt-ArrowUp'));
  assert.equal(ed.text(), 'one\ntwo\nthree');
  ed.press('Shift-Alt-ArrowDown');
  assert.equal(ed.text(), 'one\ntwo\ntwo\nthree', 'duplicated below');
  assert.equal(ed.changed(), ed.text(), 'the panel hears of it, as of any change');
  ed.press('Ctrl-Shift-k');
  assert.equal(ed.text(), 'one\ntwo\nthree');
  ed.select(1);
  ed.press('Ctrl-Enter');
  assert.equal(ed.text(), 'one\n\ntwo\nthree');
  ed.destroy();
});

test('multicursor: Ctrl+D adds the next match, Ctrl+Shift+L all of them, Esc goes back to one; Alt+click adds a cursor', () => {
  const ed = editor('a.ts', 'let total = 1;\ntotal += total;\n');
  ed.select(4, 9);
  ed.press('Ctrl-d');
  assert.deepEqual(ed.ranges(), [[4, 9], [15, 20]]);
  ed.press('Ctrl-d');
  assert.equal(ed.ranges().length, 3);
  ed.press('Escape');
  assert.equal(ed.ranges().length, 1);
  ed.select(4, 9);
  ed.press('Ctrl-Shift-l');
  assert.equal(ed.ranges().length, 3);
  // Typing with three cursors changes the three places.
  ed.view.dispatch(ed.view.state.replaceSelection('sum'));
  assert.equal(ed.text(), 'let sum = 1;\nsum += sum;\n');
  // The mouse: Alt+click (Option+click) adds a cursor, as in VS Code; Shift+Alt+drag selects a column;
  // ⌘/Ctrl+click is left for «Ir a la definición».
  assert.deepEqual(ed.view.state.facet(EditorView.clickAddsSelectionRange).map((f) => f({ altKey: true } as MouseEvent)), [true]);
  assert.equal(addsCursor({ altKey: true, shiftKey: false } as MouseEvent), true);
  assert.equal(addsCursor({ ctrlKey: true } as MouseEvent), false);
  assert.equal(addsCursor({ metaKey: true } as MouseEvent), false);
  assert.equal(addsCursor({ altKey: true, shiftKey: true } as MouseEvent), false, 'Shift+Alt is the column');
  assert.equal(selectsColumn({ altKey: true, shiftKey: true, button: 0 } as MouseEvent), true);
  assert.equal(selectsColumn({ altKey: true, button: 0 } as MouseEvent), false);
  ed.destroy();
});

test('Ctrl+/ comments and uncomments the line in the file\'s own way; Shift+Alt+A a block', () => {
  const ts = editor('a.ts', 'const a = 1;');
  ts.press('Ctrl-/');
  assert.equal(ts.text(), '// const a = 1;');
  ts.press('Ctrl-/');
  assert.equal(ts.text(), 'const a = 1;');
  ts.select(0, 12);
  ts.press('Shift-Alt-A');
  assert.equal(ts.text(), '/* const a = 1; */');
  ts.destroy();
  const py = editor('a.py', 'x = 1');
  py.press('Ctrl-/');
  assert.equal(py.text(), '# x = 1');
  py.destroy();
});

test('Tab and Shift+Tab indent; Esc then Tab leaves the editor; a read-only editor never takes Tab', () => {
  const ed = editor('a.ts', 'if (a) {\nb();\n}');
  ed.select(10);
  assert.ok(ed.press('Tab'), 'taken: it indents');
  assert.equal(ed.text(), 'if (a) {\n  b();\n}');
  ed.press('Shift-Tab');
  assert.equal(ed.text(), 'if (a) {\nb();\n}');
  ed.press('Ctrl-]');
  assert.equal(ed.text(), 'if (a) {\n  b();\n}');
  ed.press('Ctrl-[');
  assert.equal(ed.text(), 'if (a) {\nb();\n}');
  // Esc, then Tab: the editor lets it go, so the browser moves the focus on.
  ed.press('Escape');
  assert.equal(ed.press('Tab'), false, 'not taken');
  assert.equal(ed.text(), 'if (a) {\nb();\n}');
  // Another key, and Tab indents again (CodeMirror lets every Tab go for two seconds after Esc).
  ed.press('ArrowRight');
  assert.ok(ed.press('Tab'));
  ed.destroy();
  const ro = editor('a.ts', 'x', { readOnly: true });
  assert.equal(ro.press('Tab'), false);
  ro.destroy();
});

test('selecting the line, folding a block, the matching bracket, and closing brackets by themselves', async () => {
  const ed = editor('a.ts', 'function f() {\n  return 1;\n}\nf();\n');
  // Folding reads the syntax tree, which CodeMirror parses in slices of time: on a slow machine the
  // block is not parsed yet when the key comes. Waited for, as the next test does.
  const { syntaxTreeAvailable } = await import('@codemirror/language');
  for (const end = Date.now() + UNTIL_MS; !syntaxTreeAvailable(ed.view.state, ed.view.state.doc.length) && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
  assert.ok(syntaxTreeAvailable(ed.view.state, ed.view.state.doc.length), 'the file parsed');
  ed.select(16);
  ed.press('Alt-l');
  assert.deepEqual(ed.ranges(), [[15, 27]], 'the whole line, with its line break');
  ed.select(14);
  ed.press('Ctrl-Shift-{');
  assert.equal(foldedRanges(ed.view.state).size, 1, 'folded');
  ed.press('Ctrl-Shift-}');
  assert.equal(foldedRanges(ed.view.state).size, 0, 'unfolded');
  ed.press('Ctrl-Alt-[');
  assert.equal(foldedRanges(ed.view.state).size, 1, 'fold all');
  ed.press('Ctrl-Alt-]');
  assert.equal(foldedRanges(ed.view.state).size, 0);
  ed.select(13);
  ed.press('Ctrl-Shift-|');
  assert.equal(ed.view.state.selection.main.head, 28, 'at the closing brace');
  // Typing «(» puts «)» after the cursor (CodeMirror's input handler, as the browser would call it).
  ed.select(ed.text().length);
  const at = ed.text().length;
  const handlers = ed.view.state.facet(EditorView.inputHandler);
  assert.ok(handlers.some((h) => h(ed.view, at, at, '(', () => ed.view.state.update({ changes: { from: at, insert: '(' } }))));
  assert.ok(ed.text().endsWith('()'));
  ed.destroy();
});

test('a language of legacy-modes colours the file once its piece has loaded, and a closed editor is left alone', async () => {
  const ed = editor('deploy.yml', 'name: ci\non: push\n');
  const { syntaxTree } = await import('@codemirror/language');
  for (const end = Date.now() + UNTIL_MS; syntaxTree(ed.view.state).length === 0 && Date.now() < end;) await new Promise((r) => setTimeout(r, 10));
  assert.ok(syntaxTree(ed.view.state).length > 0, 'a parser now');
  ed.destroy();
  // Closed before its piece came (another tab opened at once): nothing is dispatched to it.
  const gone = editor('main.rs', 'fn main() {}');
  const before = gone.view.state;
  gone.destroy();
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(gone.view.state, before, 'its state never changed after it closed');
  // The piece comes as a change for the caller, who applies it while its editor is open.
  const late = language('main.go', 'package main');
  let applied = 0;
  late.later(() => { applied++; });
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(applied, 1);
});

test('no key of the editor takes a character a Mac types with Option (Option+N «ñ», Option+. «…»)', () => {
  for (const b of editorKeys) {
    const mac = b.mac ?? b.key;
    if (mac) assert.equal(macTypes(mac), false, `${mac} on a Mac`);
  }
  assert.equal(macTypes('Alt-n'), true);
  assert.equal(macTypes('Shift-Alt-a'), true);
  assert.equal(macTypes('Alt-.'), true);
  assert.equal(macTypes('Alt-ArrowUp'), false);
  assert.equal(macTypes('Mod-Alt-['), false);
  assert.equal(macTypes('Ctrl-Alt-]'), false);
});
