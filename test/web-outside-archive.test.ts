import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, buttons, fakeServer, settle, stateOf, text } from './web-dom.ts';
import type { ExternalView } from '../src/shared/api.ts';

/**
 * «Archivar» on an outside session, on the page: the menu offers it, the answer counts
 * as a toast with Deshacer, and an archived one says so, with «Desarchivar» at hand. Against a fake
 * server, with made-up ids and folders.
 */
const ID = '1d1d1d1d-0000-4000-8000-0000000000a1';
const view = (over: Partial<ExternalView> = {}): ExternalView => ({
  id: ID, cwd: '/w/shop', projectPath: '/w/shop', name: 'Carrito', entrypoint: 'claude-vscode', automatic: false,
  handedOut: false, provider: null, alive: false, status: 'stopped', pid: null, lastActivity: 0, ...over,
});
const server = fakeServer({
  [`GET /api/external/${ID}`]: { view: view(), items: [], waitingToAdopt: false, pending: null },
  [`POST /api/external/${ID}/archive`]: { archivedAt: 1_000 },
  [`POST /api/external/${ID}/unarchive`]: { ok: true },
});
const { appState, t, route, routeId } = await import('../web/src/store.ts');
const { outsideChanged } = await import('../web/src/sessions.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { OutsidePane } = await import('../web/src/screens/SessionPane.tsx');
const tr = t.value;
appState.value = stateOf({ lang: 'es' });

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 3; i++) await act(async () => { await settle(); }); };
async function click(el: Element) {
  await act(async () => { (el as HTMLElement).click(); });
  await flush();
}
const menuButton = () => box.querySelector<HTMLButtonElement>('.bt-session-more-btn')!;
const outside = (id: string) => h(OutsidePane, { outsideId: id, activeWork: null, workTabs: [], onSelectWork: () => {}, onAdopted: () => {}, onDeleted: () => {} });

test('«Archivar» in the menu of an outside session: it hides it, says so with Deshacer, and Deshacer brings it back', async () => {
  route.value = 'outside';
  routeId.value = ID;
  await act(async () => { render(outside(ID), box); });
  await flush();
  await click(menuButton());
  const archiveItem = buttons(box).find((b) => text(b) === tr('life.archive') + tr('life.archiveClosedNote'));
  assert.ok(archiveItem, 'the menu offers «Archivar» (spec 6)');
  await click(archiveItem);
  assert.equal(server.to(`POST /api/external/${ID}/archive`).length, 1);
  assert.equal(toast.value?.text, tr('life.archivedToastName', { name: 'Carrito' }));
  const undo = toast.value?.undo;
  assert.ok(undo, 'Deshacer, as spec 8 says for Archivar');
  toast.value = null;
  await undo();
  assert.equal(server.to(`POST /api/external/${ID}/unarchive`).length, 1);
  await act(async () => { render(null, box); });
});

test('an outside session\'s box is the standard box off, with why under it in full', async () => {
  route.value = 'outside';
  routeId.value = ID;
  await act(async () => { render(outside(ID), box); });
  try {
    await flush();
    const area = box.querySelector('.bt-session-composer-area')!;
    assert.ok(area.querySelector('.bt-composer-wrap .bt-composer-card.is-disabled textarea[disabled]'), 'the box, off');
    const foot = area.querySelector<HTMLElement>('.bt-composer-foot');
    assert.ok(foot, 'the line under it');
    assert.ok(text(foot).length > 0, 'it says why');
    // It never changes while it is shown, so it wraps instead of being cut: its end is readable on a phone.
    assert.ok(!foot.classList.contains('bt-composer-keys'), 'not the one-line cut of a live box');
  } finally {
    await act(async () => { render(null, box); });
  }
});

test('an archived outside session: its page says so, and «Desarchivar» sends it back to the lists', async () => {
  server.routes[`GET /api/external/${ID}`] = { view: view({ archived: true, archivedAt: 1_000 }), items: [], waitingToAdopt: false, pending: null };
  route.value = 'outside';
  routeId.value = ID;
  await act(async () => { render(outside(ID), box); });
  await flush();
  assert.equal(text(box.querySelector('.bt-session-head .ds-badge')), tr('life.archivedChip'));
  const banner = box.querySelector('.bt-session-banners .ds-banner')!;
  assert.match(text(banner), new RegExp(tr('outside.archivedText').slice(0, 20)));
  assert.ok(buttons(banner).some((b) => text(b) === tr('life.unarchive')), 'the banner offers «Desarchivar»');
  await click(menuButton());
  const unarchiveItem = Array.from(box.querySelectorAll('.menu .menu-item, .ds-popover .menu-item')).find((b) => text(b) === tr('life.unarchive')) as HTMLButtonElement | undefined;
  assert.ok(unarchiveItem, 'the menu offers «Desarchivar»');
  const before = server.to(`POST /api/external/${ID}/unarchive`).length;
  await click(unarchiveItem);
  assert.equal(server.to(`POST /api/external/${ID}/unarchive`).length, before + 1);
  await act(async () => { render(null, box); });
});

test('an archived one whose process is still there: «Pararla desde aquí» stays and «Borrar…» is off', async () => {
  // Not in `external-live` (archived, and that is empty here): its own view says a process has it.
  server.routes[`GET /api/external/${ID}`] = { view: view({ archived: true, archivedAt: 1_000, alive: true, status: 'idle' }), items: [], waitingToAdopt: false, pending: null };
  route.value = 'outside';
  routeId.value = ID;
  await act(async () => { render(outside(ID), box); });
  await flush();
  await click(menuButton());
  const items = Array.from(box.querySelectorAll<HTMLButtonElement>('.menu .menu-item, .ds-popover .menu-item'));
  const stop = items.find((b) => text(b) === tr('outside.stopHere'));
  assert.ok(stop && !stop.disabled, '«Pararla desde aquí» is offered: its process is alive');
  const del = items.find((b) => text(b).startsWith(tr('life.delete')));
  assert.equal(del?.getAttribute('aria-disabled'), 'true', '«Borrar…» is off while a process has it');
  assert.match(del?.getAttribute('data-tip') ?? '', new RegExp(tr('outside.deleteOffHint').slice(0, 20)), 'and says why in its tooltip');
  await act(async () => { render(null, box); });
});
