import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cloneGate, watchForGit } from '../web/src/clone.ts';
import { INSTALL_PAGES } from '../web/src/status-actions.ts';
import { dictionaries } from '../src/shared/i18n/t.ts';
import type { CheckView } from '../src/shared/api.ts';

const git = (ok: boolean): CheckView => ({ id: 'git', ok, required: true, version: ok ? '2.50.0' : null, detail: ok ? '/usr/bin/git' : null });
const gh = (ok: boolean): CheckView => ({ id: 'gh', ok, required: false, version: null, detail: ok ? 'signed-in' : 'signed-out' });
const filled = { url: 'https://example.com/acme/tool.git', dest: '/tmp/work/tool', busy: false };

test('without git, Clonar is off and the box says how to get git (spec 6)', () => {
  const g = cloneGate([git(false), gh(true)], filled);
  assert.equal(g.canStart, false, 'nothing to start with: git is missing');
  assert.equal(g.noGit, true);
  // The same button as the git notice of Estado: «Descargar git», to git's own page.
  assert.deepEqual(g.gitAction, { kind: 'link', label: 'status.actGetGit', href: INSTALL_PAGES.git });
});

test('with git, Clonar only waits for the address and the destination', () => {
  assert.deepEqual(cloneGate([git(true)], filled), { canStart: true, noGit: false, gitAction: null });
  assert.equal(cloneGate([git(true)], { ...filled, url: '  ' }).canStart, false, 'no address');
  assert.equal(cloneGate([git(true)], { ...filled, dest: '' }).canStart, false, 'no destination');
  assert.equal(cloneGate([git(true)], { ...filled, busy: true }).canStart, false, 'a clone under way');
  // gh is optional: signed out, the address is enough.
  assert.equal(cloneGate([git(true), gh(false)], filled).canStart, true);
});

test('checks not in yet do not hold Clonar back: the server still says «git no está instalado»', () => {
  assert.deepEqual(cloneGate(undefined, filled), { canStart: true, noGit: false, gitAction: null });
  assert.equal(cloneGate([], filled).canStart, true);
});

/** A window stand-in that writes down who listens. */
function fakeTarget() {
  const listeners: { type: string; fn: () => void }[] = [];
  return {
    listeners,
    addEventListener: (type: string, fn: () => void) => { listeners.push({ type, fn }); },
    removeEventListener: (type: string, fn: () => void) => { const i = listeners.findIndex((l) => l.type === type && l.fn === fn); if (i >= 0) listeners.splice(i, 1); },
  };
}

test('while git is missing, coming back to the window looks again, once each time; leaving stops it', () => {
  const target = fakeTarget();
  let looks = 0;
  const stop = watchForGit(true, target, () => { looks++; });
  assert.equal(target.listeners.length, 1, 'one listener');
  assert.equal(target.listeners[0]!.type, 'focus');
  target.listeners[0]!.fn();
  assert.equal(looks, 1, 'one focus, one look');
  stop();
  assert.equal(target.listeners.length, 0, 'the clean-up takes it away');
});

test('with git, nothing is watched', () => {
  const target = fakeTarget();
  let looks = 0;
  const stop = watchForGit(false, target, () => { looks++; });
  assert.equal(target.listeners.length, 0);
  stop();
  assert.equal(looks, 0);
});

test('the box draws the gate from the checks of the page, with the line and the button in view', async () => {
  const { fakeServer, settle, stateOf, text } = await import('./web-dom.ts');
  const server = fakeServer({ 'GET /api/clone/gh-repos': { repos: [] }, 'GET /api/clone/defaults': { dir: '/w' }, 'POST /api/checks': () => undefined });
  const { appState, t } = await import('../web/src/store.ts');
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { CloneBox } = await import('../web/src/components/CloneBox.tsx');
  appState.value = stateOf({ lang: 'es', checks: [git(false), gh(true)] });
  const tr = t.value;
  const box = document.createElement('div');
  document.body.append(box);
  const flush = async () => { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
  await act(async () => { render(h(CloneBox, { onDone: () => {}, onCancel: () => {} }), box); });
  await flush();
  const clonar = () => Array.from(box.querySelectorAll('button')).find((b) => text(b) === tr('clone.start'))!;
  // The line is in view from the start, not only after pressing Clonar: short, next to the button to git's page.
  const note = box.querySelector('.add-note[role=status]')!;
  assert.equal(text(note.querySelector('.meta')), tr('clone.gitMissing'));
  const link = note.querySelector('a')!;
  assert.equal(link.getAttribute('href'), INSTALL_PAGES.git);
  assert.equal(text(link), tr('status.actGetGit'));
  // An address typed: Clonar stays off while git is missing.
  const url = box.querySelector('input') as HTMLInputElement;
  await act(async () => { url.value = filled.url; url.dispatchEvent(new window.Event('input', { bubbles: true })); });
  await flush();
  assert.equal((box.querySelectorAll('input')[1] as HTMLInputElement).value, '/w/tool', 'the destination follows the address');
  assert.equal(clonar().disabled, true);
  // The focus a page gets when a link opens it is not the user coming back: nothing before they act.
  window.dispatchEvent(new window.Event('focus'));
  await settle();
  assert.equal(server.to('POST /api/checks').length, 0, 'no POST before the user acts in the page');
  url.dispatchEvent(new window.Event('keydown', { bubbles: true }));
  // Coming back to the page (git installed meanwhile) has the checks looked at again...
  window.dispatchEvent(new window.Event('focus'));
  await settle();
  assert.equal(server.to('POST /api/checks').length, 1);
  // ...and when they say git is there, Clonar turns on by itself and the line goes.
  await act(async () => { appState.value = stateOf({ lang: 'es', checks: [git(true), gh(true)] }); });
  await flush();
  assert.equal(clonar().disabled, false);
  assert.equal(box.querySelector('.add-note[role=status]'), null);
  window.dispatchEvent(new window.Event('focus'));
  await settle();
  assert.equal(server.to('POST /api/checks').length, 1, 'with git, nothing is watched');
  render(null, box);
});

test('«ocupado» also covers a link as the destination, in both languages', () => {
  const es = (dictionaries.es.clone as { errors: Record<string, string> }).errors;
  const en = (dictionaries.en.clone as { errors: Record<string, string> }).errors;
  assert.equal(es['destination-busy'], 'La carpeta de destino ya existe, no está vacía o es un enlace.');
  assert.match(en['destination-busy']!, /link/);
  // The server's full message stays for the error; the box has its short line.
  assert.equal(typeof es['git-missing'], 'string');
  assert.equal(typeof en['git-missing'], 'string');
  assert.equal((dictionaries.es.clone as Record<string, unknown>).gitMissing, 'git no está instalado.');
  assert.equal((dictionaries.en.clone as Record<string, unknown>).gitMissing, 'git is not installed.');
});
