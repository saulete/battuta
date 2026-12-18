import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text, buttons, stateOf } from './web-dom.ts';
import type { FolderTrustView } from '../src/shared/api.ts';

/**
 * Folder trust's dialogs in plain words: what happens and why it is asked, for someone who does not
 * know what a hook is; the technical list folded under «Ver qué trae»; buttons that say what happens.
 */

const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { appState } = await import('../web/src/store.ts');
const { folderTrustAsk } = await import('../web/src/folder-trust.ts');
const { FolderTrustDialog, FolderTrustReview } = await import('../web/src/components/FolderTrustDialog.tsx');

const root = document.createElement('div');
document.body.append(root);
afterEach(async () => {
  folderTrustAsk.value = null;
  await act(async () => { render(null, root); });
  await settle();
});
const timers = async () => { for (let i = 0; i < 2; i++) await new Promise((r) => setTimeout(r, 0)); };

const view: FolderTrustView = {
  folder: '/work/repo', trusted: false, notLoaded: ['commands', 'skills'],
  files: [{ file: '/work/repo/.claude/settings.json', kind: 'settings', hash: 'a'.repeat(64), groups: { commands: ['SessionStart: echo hola', 'script: scripts/hook.sh'], mcp: [], permissions: [], env: [], plugins: [], other: [] } }],
};

test('the question in plain words: no technical word outside «Ver qué trae», which starts folded; «Cancelar» has the focus', async () => {
  appState.value = stateOf({ lang: 'es' });
  await act(async () => { render(h(FolderTrustDialog, {}), root); });
  let answer: unknown = 'none';
  await act(async () => { folderTrustAsk.value = { view, mode: 'launch', resolve: (a) => { answer = a; folderTrustAsk.value = null; } }; });
  await settle(); await timers();
  const d = document.querySelector('[role="alertdialog"]')!;
  assert.equal(text(d.querySelector('h2')), '¿Confías en este proyecto?');
  const details = d.querySelector('details')!;
  assert.equal(details.open, false, 'folded');
  assert.equal(text(details.querySelector('summary')), 'Ver qué trae');
  // Outside the folded details, plain words only.
  const outside = text(d).replace(text(details), '');
  assert.match(outside, /se ejecuten programas en este equipo/);
  assert.match(outside, /podría ser peligroso/);
  for (const word of ['hook', 'MCP', 'servidor', 'worktree', 'CLAUDE.md']) assert.doesNotMatch(outside, new RegExp(word, 'i'), word);
  // Inside, the literal command and what would not load.
  assert.match(text(details), /SessionStart: echo hola/);
  assert.match(text(details), /script: scripts\/hook\.sh/, 'the script it runs is named');
  assert.match(text(details), /variables o subshells/, 'the limits are said');
  assert.match(text(details), /Windows/, 'a Windows path with a backslash stays out');
  assert.match(text(details), /scripts\\hook\.ps1/);
  assert.match(text(details), /fecha de modificación/, 'a file it cannot read is followed by its date');
  assert.match(text(details), /comandos y skills/);
  assert.deepEqual(buttons(d).map(text), ['Cancelar', 'No: abrir sin sus ajustes', 'Sí, confío: usar sus ajustes']);
  assert.equal(text(document.activeElement), 'Cancelar', 'Enter never trusts by accident');
  await act(async () => { buttons(d)[1]!.click(); });
  assert.equal(answer, 'without');
});

test('in English too', async () => {
  appState.value = stateOf({ lang: 'en' });
  await act(async () => { render(h(FolderTrustDialog, {}), root); });
  await act(async () => { folderTrustAsk.value = { view, mode: 'review', resolve: () => { folderTrustAsk.value = null; } }; });
  await settle();
  const d = document.querySelector('[role="alertdialog"]')!;
  assert.equal(text(d.querySelector('h2')), 'Do you trust this project?');
  assert.deepEqual(buttons(d).map(text), ['Cancel', 'No: open without its settings', 'Yes, I trust it: use its settings']);
  assert.equal(text(d.querySelector('summary')), 'See what it includes');
});

test('the one-time list says why it appears now, and its buttons say what happens', async () => {
  appState.value = { ...stateOf({ lang: 'es' }), folderTrustReview: ['/work/a', '/work/b'] };
  await act(async () => { render(h(FolderTrustReview, {}), root); });
  await settle(); await timers();
  const d = document.querySelector('[role="alertdialog"]')!;
  assert.equal(text(d.querySelector('h2')), '¿Sigues confiando en estos 2 proyectos?');
  assert.match(text(d), /Battuta ahora pregunta antes de usar los ajustes de un proyecto\. Estas son tus carpetas de siempre: ¿confías en ellas\?/);
  assert.match(text(d), /se ejecuten programas en este equipo/);
  assert.deepEqual(buttons(d).map(text), ['Preguntarme en cada uno', 'Sí, confío en todos']);
  appState.value = { ...stateOf({ lang: 'es' }), folderTrustReview: ['/work/a'] };
  await settle();
  assert.equal(text(document.querySelector('[role="alertdialog"] h2')), '¿Sigues confiando en este proyecto?');
});
