import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf } from './web-dom.ts';
import type { ReleaseView } from '../src/shared/api.ts';

/**
 * Te toca › Para ver, a newer published version: the app offers «Actualizar», a version that
 * needs its installer links it, a container only says who can do it. Shown, never counted; hidden
 * per person until a newer one.
 */
const server = fakeServer({});
const { appState, t } = await import('../web/src/store.ts');
const { release, releaseCard, notesIn } = await import('../web/src/release.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ReleaseTurnCard, ReleaseNotesDialog } = await import('../web/src/components/ReleaseTurnCard.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);

const available = (action: 'update' | 'installer' | 'notify', version = '0.3.1') => ({
  version, date: '2026-11-14T10:00:00.000Z', notes: { es: '## Novedades\n- Una cosa <b>nueva</b>', en: '## What is new' }, url: `https://github.com/saulete/battuta/releases/tag/v${version}`, action,
});
const upd = (over: Partial<NonNullable<ReleaseView['update']>> = {}): NonNullable<ReleaseView['update']> => ({
  enabled: true, phase: 'idle', version: null, error: null, waitingFor: [], last: null, ...over,
});
const view = (over: Partial<ReleaseView> = {}): ReleaseView => ({
  mode: 'app', enabled: true, off: null, canSwitch: true, running: '0.3.0', checkedAt: Date.now(), checking: false, result: 'found', available: available('update'), failedHere: null, damaged: null, dismissed: null, update: upd(), ...over,
});

async function show(v: ReleaseView) {
  await act(async () => { render(null, box); });
  release.value = v;
  const card = releaseCard(v);
  assert.ok(card, 'a card to show');
  await act(async () => { render(h('div', {}, h(ReleaseTurnCard, { card, nav: {} }), h(ReleaseNotesDialog, {})), box); });
  await act(settle);
}

test('the card exists only where Battuta looks, with the look on, for a version not hidden nor failed here', () => {
  assert.equal(releaseCard(view())?.version, '0.3.1');
  assert.equal(releaseCard(null), null);
  assert.equal(releaseCard(view({ mode: null })), null, 'a checkout with git');
  assert.equal(releaseCard(view({ enabled: false, off: 'setting' })), null, 'the look off');
  assert.equal(releaseCard(view({ available: null })), null);
  assert.equal(releaseCard(view({ dismissed: '0.3.1' })), null, 'hidden by this person');
  assert.equal(releaseCard(view({ dismissed: '0.3.1', available: available('update', '0.3.2') }))?.version, '0.3.2', 'a newer one comes back');
  assert.equal(releaseCard(view({ failedHere: '0.3.1' })), null);
  // Hidden wins over an update under way started from Ajustes.
  assert.equal(releaseCard(view({ dismissed: '0.3.1', update: upd({ phase: 'downloading', version: '0.3.1' }) })), null);
  assert.equal(releaseCard(view())?.canUpdate, true);
  assert.equal(releaseCard(view({ update: upd({ phase: 'waiting', version: '0.3.1' }) }))?.canUpdate, false);
  assert.equal(releaseCard(view({ mode: 'container', update: undefined, available: available('notify') }))?.canUpdate, false);
});

test('the app: «Actualizar a la 0.3.1» asks the same question as Ajustes; «Ocultar» hides it for this person', async () => {
  const { confirmState } = await import('../web/src/confirm.ts');
  await show(view());
  assert.match(box.textContent ?? '', /Battuta 0\.3\.1 disponible/);
  await act(async () => { button(box, tr('release.updateTo', { version: '0.3.1' })).click(); });
  await act(settle);
  assert.equal(confirmState.value?.title, tr('release.confirmTitle', { version: '0.3.1' }));
  confirmState.value = null;
  server.routes['POST /api/release/dismiss'] = () => view({ dismissed: '0.3.1' });
  await act(async () => { button(box, tr('releaseCard.hide')).click(); });
  await act(settle);
  assert.deepEqual(server.to('POST /api/release/dismiss').map((c) => c.body), [{ version: '0.3.1' }]);
  assert.equal(releaseCard(release.value), null);
});

test('a version that needs its installer links its page in a new tab; a container only says who can do it', async () => {
  await show(view({ available: available('installer') }));
  const link = [...box.querySelectorAll('a')].find((a) => a.textContent === tr('releaseCard.installer'))!;
  assert.equal(link.getAttribute('href'), 'https://github.com/saulete/battuta/releases/tag/v0.3.1');
  assert.equal(link.getAttribute('target'), '_blank');
  assert.match(link.getAttribute('rel') ?? '', /noopener/);
  assert.equal([...box.querySelectorAll('button')].some((b) => b.textContent === tr('release.updateTo', { version: '0.3.1' })), false);
  await show(view({ mode: 'container', canSwitch: false, update: undefined, available: available('notify') }));
  assert.match(box.textContent ?? '', new RegExp(tr('release.askAdmin')));
  assert.equal([...box.querySelectorAll('button')].some((b) => b.textContent === tr('release.updateTo', { version: '0.3.1' })), false);
});

test('an update under way says how far it is and leads to Ajustes, with nothing to press twice', async () => {
  await show(view({ update: upd({ phase: 'waiting', version: '0.3.1' }) }));
  assert.match(box.textContent ?? '', /está lista y se instala cuando Battuta esté libre/);
  assert.ok(button(box, tr('releaseCard.inSettings')));
  assert.equal([...box.querySelectorAll('button')].some((b) => b.textContent === tr('releaseCard.hide')), false);
});

test('«Ver novedades»: the signed notes as plain text in a dialog; Esc closes it and the focus goes back', async () => {
  await show(view());
  const open = button(box, tr('release.notes'));
  open.focus();
  await act(async () => { open.click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const dialog = box.querySelector('[role="dialog"]')!;
  assert.equal(dialog.getAttribute('aria-modal'), 'true');
  assert.equal(document.getElementById(dialog.getAttribute('aria-labelledby')!)?.textContent, tr('releaseCard.notesTitle', { version: '0.3.1' }));
  const text = dialog.querySelector('.rl-notes-text')!;
  assert.equal(text.textContent, '## Novedades\n- Una cosa <b>nueva</b>');
  assert.equal(text.querySelector('b'), null, 'never HTML');
  assert.equal(document.activeElement?.textContent, tr('releaseCard.close'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  assert.equal(box.querySelector('[role="dialog"]'), null);
  assert.equal(document.activeElement, open);
});

test('the notes follow the page\'s language, or the other one when that is empty', () => {
  assert.equal(notesIn({ es: 'es', en: 'en' }, 'en'), 'en');
  assert.equal(notesIn({ es: 'es', en: '' }, 'en'), 'es');
  assert.equal(notesIn({ es: '', en: 'en' }, 'es'), 'en');
});

test('with the notes open, Tab stays inside the dialog', async () => {
  await show(view());
  await act(async () => { button(box, tr('release.notes')).click(); });
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const dialog = box.querySelector('[role="dialog"]')!;
  const close = button(dialog as HTMLElement, tr('releaseCard.close'));
  assert.equal(document.activeElement, close);
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', cancelable: true })); });
  assert.ok(dialog.contains(document.activeElement), 'wrapped to the first stop');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
});
