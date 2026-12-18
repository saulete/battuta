import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { EditorState } from '@codemirror/state';
import './web-dom.ts';

/**
 * Tabs of Ficheros: how they are remembered in the browser (paths only, capped, per
 * page), how a list of tabs changes when one opens or closes, «go to line», and that every place
 * that opens a file goes through the one request a tab answers.
 */
const { MAX_TABS, loadTabs, saveTabs, tabsScope, withTab, withoutTab, nextTab } = await import('../web/src/lib/file-tabs.ts');
const { lineSelection, clampSpot } = await import('../web/src/lib/goto-line.ts');
const { openFile, openInFiles, openInProject } = await import('../web/src/store.ts');

beforeEach(() => localStorage.clear());

test('the tabs are remembered per page of Ficheros, as paths and the open one only', () => {
  const a = tabsScope('project', 'p1');
  const b = tabsScope('session', 's1');
  saveTabs(a, { paths: ['src/app.ts', 'README.md'], active: 'README.md' });
  saveTabs(b, { paths: ['notes.md'], active: 'notes.md' });
  assert.deepEqual(loadTabs(a), { paths: ['src/app.ts', 'README.md'], active: 'README.md' });
  assert.deepEqual(loadTabs(b), { paths: ['notes.md'], active: 'notes.md' });
  assert.deepEqual(loadTabs(tabsScope('outside', 'x')), { paths: [], active: null }, 'another page has none');
  // What is stored: the paths and which one is open, nothing else (no text, no draft).
  const stored = JSON.parse(localStorage.getItem('battuta.files.tabs.project:p1')!) as Record<string, unknown>;
  assert.deepEqual(Object.keys(stored).sort(), ['active', 'paths']);
  // No tabs: nothing left behind.
  saveTabs(a, { paths: [], active: null });
  assert.equal(localStorage.getItem('battuta.files.tabs.project:p1'), null);
});

test('what is remembered is capped, without repeats, and anything odd reads as no tabs', () => {
  const s = tabsScope('project', 'p1');
  const many = Array.from({ length: MAX_TABS + 7 }, (_, i) => `f${i}.ts`);
  saveTabs(s, { paths: [...many, 'f0.ts'], active: 'f3.ts' });
  const back = loadTabs(s);
  assert.equal(back.paths.length, MAX_TABS);
  assert.equal(back.active, 'f3.ts');
  // An open one that is not among them: the first.
  saveTabs(s, { paths: ['a.ts', 'b.ts'], active: 'zzz.ts' });
  assert.equal(loadTabs(s).active, 'a.ts');
  // Written by hand, or by an older page: only strings that can be paths.
  localStorage.setItem('battuta.files.tabs.project:p1', JSON.stringify({ paths: ['ok.ts', 3, '', null, 'x\u0000y', 'ok.ts'], active: 3 }));
  assert.deepEqual(loadTabs(s), { paths: ['ok.ts'], active: 'ok.ts' });
  localStorage.setItem('battuta.files.tabs.project:p1', '{not json');
  assert.deepEqual(loadTabs(s), { paths: [], active: null });
});

test('a tab opens right after the open one; past the cap the leftmost that can go quietly goes', () => {
  assert.deepEqual(withTab(['a', 'b', 'c'], 'x', 'a'), ['a', 'x', 'b', 'c']);
  assert.deepEqual(withTab(['a', 'b'], 'b', 'a'), ['a', 'b'], 'already open: where it is');
  assert.deepEqual(withTab([], 'a', null), ['a']);
  const full = Array.from({ length: MAX_TABS }, (_, i) => `f${i}`);
  // f0 has changes not saved and f1 is the open one: f2 goes.
  const out = withTab(full, 'new', 'f1', (p) => p === 'f0');
  assert.equal(out.length, MAX_TABS);
  assert.ok(out.includes('f0') && out.includes('f1') && out.includes('new'));
  assert.ok(!out.includes('f2'));
});

test('closing a tab opens its right-hand neighbour, else its left; another closing leaves the open one', () => {
  assert.deepEqual(withoutTab(['a', 'b', 'c'], 'b', 'b'), { paths: ['a', 'c'], active: 'c' });
  assert.deepEqual(withoutTab(['a', 'b', 'c'], 'c', 'c'), { paths: ['a', 'b'], active: 'b' });
  assert.deepEqual(withoutTab(['a'], 'a', 'a'), { paths: [], active: null });
  assert.deepEqual(withoutTab(['a', 'b', 'c'], 'a', 'c'), { paths: ['b', 'c'], active: 'c' });
  // Alt+, and Alt+. go round.
  assert.equal(nextTab(['a', 'b', 'c'], 'c', 1), 'a');
  assert.equal(nextTab(['a', 'b', 'c'], 'a', -1), 'c');
  assert.equal(nextTab([], null, 1), null);
});

test('«go to line» selects the line, or puts the cursor at its column; past the end, the last one', () => {
  const doc = EditorState.create({ doc: 'one\ntwo two\nthree' }).doc;
  assert.deepEqual(lineSelection(doc, 2), { anchor: 4, head: 11 }, 'all of line 2');
  assert.deepEqual(lineSelection(doc, 2, 5), { anchor: 8, head: 8 }, 'line 2, column 5');
  assert.deepEqual(lineSelection(doc, 2, 99), { anchor: 11, head: 11 }, 'a column past its end: the end');
  assert.deepEqual(lineSelection(doc, 99), { anchor: 12, head: 17 }, 'past the end: the last line');
  assert.deepEqual(lineSelection(doc, 0), { anchor: 0, head: 3 }, 'before the start: the first');
  // Where a tab stood, inside a text that shrank meanwhile.
  assert.deepEqual(clampSpot(doc, { anchor: 400, head: 2, top: -5 }), { anchor: 17, head: 2, top: 0 });
});

test('every place that opens a file asks through openInFiles, for its page of Ficheros', () => {
  openInFiles('session', 's1', { path: 'src/app.ts', line: 42, col: 7 });
  assert.deepEqual(openFile.value, { path: 'src/app.ts', line: 42, col: 7, to: 'session:s1' });
  assert.equal(location.hash, '#/session/s1/files');
  openInProject('p1', 'README.md');
  assert.deepEqual(openFile.value, { path: 'README.md', to: 'project:p1' });
  assert.equal(location.hash, '#/project/p1/files');
  // Nobody else sets the request by hand: only the store, and the address's ?open= when the page starts.
  const root = join(import.meta.dirname, '..', 'web', 'src');
  const files = (dir: string): string[] => readdirSync(dir).flatMap((n) => { const p = join(dir, n); return statSync(p).isDirectory() ? files(p) : /\.tsx?$/.test(n) ? [p] : []; });
  const setters = files(root).filter((f) => /openFile\.value\s*=(?!=)/.test(readFileSync(f, 'utf8'))).map((f) => relative(root, f).split(sep).join('/')).sort(); // «/» on Windows too
  // The reader of Entregables and the canvas's own file view hand the request to their embedded
  // Files panel (the same exception); the rest open a Ficheros page.
  assert.deepEqual(setters, ['components/DeliverableReader.tsx', 'main.tsx', 'screens/routines/runs.tsx', 'store.ts']);
  // And the callers that used to are on it now.
  for (const f of ['open-path.ts', 'components/Palette.tsx', 'components/RunLeft.tsx', 'components/ShownFileCard.tsx', 'panels/GitPanel.tsx', 'open-deliverable.ts']) {
    assert.match(readFileSync(join(root, f), 'utf8'), /openInFiles\(/, f);
  }
});
