import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES, type Routes } from './web-dom.ts';

// The calendar grid is in the page's local time: this file runs in its own process.
process.env.TZ = 'Europe/Madrid';

const NOW = new Date('2026-11-10T12:00:00+01:00').getTime();
const MADE = 'http://127.0.0.1:8790/api/routines/calendar/ics/ABCDEFghijklmnopqrstuvwxyz0123456789-_abc.ics';

/** The calendar, empty, for whatever range the page asks: the dialog is what these tests look at. */
const calendarView = (c: { query: URLSearchParams }) => ({
  from: Number(c.query.get('from')), to: Number(c.query.get('to')), unit: c.query.get('unit'), now: NOW, sources: [], items: [], kept: 50,
});

/** The page's calendar in jsdom, with a fake server; its translator and the test's `act`. */
async function renderCalendar(routes: Routes) {
  const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/routines/calendar': calendarView, ...routes });
  const { appState, t } = await import('../web/src/store.ts');
  appState.value = stateOf({ lang: 'es' });
  const { render, h } = await import('preact');
  const { act } = await import('preact/test-utils');
  const { RoutinesCalendar } = await import('../web/src/screens/RoutinesCalendar.tsx');
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(RoutinesCalendar, { filter: 'all' }), box); });
  await act(() => settle(20));
  const unmount = async () => { await act(async () => { render(null, box); }); box.remove(); };
  return { server, box, tr: t.value, act, unmount };
}

test('the dialog with no link explains it, creates one and shows the address with Copiar and Revocar', async () => {
  document.body.replaceChildren();
  const { server, box, tr, act, unmount } = await renderCalendar({
    'GET /api/routines/calendar/subscription': { url: null, createdAt: null },
    'POST /api/routines/calendar/subscription': { url: MADE, createdAt: NOW },
  });
  const open = button(box, tr('calendar.subscription.button'));
  await act(async () => { open.click(); });
  await act(() => settle(20));
  assert.ok(box.querySelector('.cal-sub'));
  assert.ok(text(box.querySelector('.ds-dialog')).includes(tr('calendar.subscription.leadLocal')), 'this Mac: local calendars only');
  assert.ok(text(box.querySelector('.ds-dialog')).includes(tr('calendar.subscription.noteLocal')), 'the line about read-only, refreshing and reach');
  assert.ok(box.querySelector('.cal-sub-note'), 'the line about read-only and refreshing');
  assert.equal(box.querySelector('.cal-sub-url'), null, 'no address yet');
  await act(async () => { button(box.querySelector('.ds-dialog')!, tr('calendar.subscription.create')).click(); });
  await act(() => settle(20));
  assert.equal(box.querySelector<HTMLTextAreaElement>('.cal-sub-url')?.value, MADE);
  assert.ok(button(box.querySelector('.ds-dialog')!, tr('calendar.subscription.copy')));
  assert.ok(button(box.querySelector('.ds-dialog')!, tr('calendar.subscription.revoke')));
  assert.equal(server.to('POST /api/routines/calendar/subscription').length, 1);
  await unmount();
});

test('with a link the dialog shows the address; Revocar clears it, and Esc closes the dialog', async () => {
  document.body.replaceChildren();
  const { server, box, tr, act, unmount } = await renderCalendar({
    'GET /api/routines/calendar/subscription': { url: MADE, createdAt: NOW },
    'POST /api/routines/calendar/subscription/revoke': () => undefined,
  });
  await act(async () => { button(box, tr('calendar.subscription.button')).click(); });
  await act(() => settle(20));
  assert.equal(box.querySelector<HTMLTextAreaElement>('.cal-sub-url')?.value, MADE);
  assert.ok(!text(box.querySelector('.ds-dialog')).includes(tr('calendar.subscription.lead')), 'no «create» lead with a link');
  const before = server.calls.filter((c) => c.method !== 'GET');
  assert.deepEqual(before, [], 'opening the dialog only reads');
  // Copiar works without a clipboard (the address is on screen to copy by hand).
  await act(async () => { button(box.querySelector('.ds-dialog')!, tr('calendar.subscription.copy')).click(); });
  await act(() => settle(20));
  await act(async () => { button(box.querySelector('.ds-dialog')!, tr('calendar.subscription.revoke')).click(); });
  await act(() => settle(20));
  assert.deepEqual(server.to('POST /api/routines/calendar/subscription/revoke').length, 1);
  assert.equal(box.querySelector('.cal-sub-url'), null);
  assert.ok(button(box.querySelector('.ds-dialog')!, tr('calendar.subscription.create')), 'back to «Crear enlace»');
  await act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })); });
  await act(() => settle(5));
  assert.equal(box.querySelector('.cal-sub'), null);
  await unmount();
});

test('a first read that fails says so and offers Reintentar', async () => {
  document.body.replaceChildren();
  let reads = 0;
  const { box, tr, act, unmount } = await renderCalendar({
    'GET /api/routines/calendar/subscription': () => (++reads === 1 ? failure(500, 'boom') : { url: null, createdAt: null }),
  });
  await act(async () => { button(box, tr('calendar.subscription.button')).click(); });
  await act(() => settle(20));
  assert.equal(text(box.querySelector('.ds-dialog .banner')), tr('calendar.subscription.failed'));
  assert.ok(button(box.querySelector('.ds-dialog')!, tr('calendar.retry')));
  assert.ok(![...box.querySelectorAll('.ds-dialog button')].some((b) => text(b) === tr('calendar.subscription.create')), 'nothing to create on top of an unknown state');
  await act(async () => { button(box.querySelector('.ds-dialog')!, tr('calendar.retry')).click(); });
  await act(() => settle(20));
  assert.equal(box.querySelector('.ds-dialog .banner'), null);
  assert.ok(button(box.querySelector('.ds-dialog')!, tr('calendar.subscription.create')));
  await unmount();
});

test('a failed create and a failed revoke say which one failed, and can try again', async () => {
  document.body.replaceChildren();
  const creating = await renderCalendar({
    'GET /api/routines/calendar/subscription': { url: null, createdAt: null },
    'POST /api/routines/calendar/subscription': () => failure(500, 'boom'),
  });
  await creating.act(async () => { button(creating.box, creating.tr('calendar.subscription.button')).click(); });
  await creating.act(() => settle(20));
  await creating.act(async () => { button(creating.box.querySelector('.ds-dialog')!, creating.tr('calendar.subscription.create')).click(); });
  await creating.act(() => settle(20));
  assert.equal(text(creating.box.querySelector('.ds-dialog .banner')), creating.tr('calendar.subscription.createFailed'));
  assert.ok(button(creating.box.querySelector('.ds-dialog')!, creating.tr('calendar.subscription.create')), '«Crear enlace» stays to try again');
  await creating.unmount();

  document.body.replaceChildren();
  const revoking = await renderCalendar({
    'GET /api/routines/calendar/subscription': { url: MADE, createdAt: NOW },
    'POST /api/routines/calendar/subscription/revoke': () => failure(500, 'boom'),
  });
  await revoking.act(async () => { button(revoking.box, revoking.tr('calendar.subscription.button')).click(); });
  await revoking.act(() => settle(20));
  await revoking.act(async () => { button(revoking.box.querySelector('.ds-dialog')!, revoking.tr('calendar.subscription.revoke')).click(); });
  await revoking.act(() => settle(20));
  assert.equal(text(revoking.box.querySelector('.ds-dialog .banner')), revoking.tr('calendar.subscription.revokeFailed'));
  assert.ok(button(revoking.box.querySelector('.ds-dialog')!, revoking.tr('calendar.subscription.revoke')), '«Revocar» stays to try again');
  assert.equal(revoking.box.querySelector<HTMLTextAreaElement>('.cal-sub-url')?.value, MADE, 'the address is still there');
  await revoking.unmount();
});

test('after a restart the dialog says the address cannot be shown and offers to create another', async () => {
  document.body.replaceChildren();
  const { box, tr, act, unmount } = await renderCalendar({
    'GET /api/routines/calendar/subscription': { url: null, createdAt: NOW },
    'POST /api/routines/calendar/subscription': { url: MADE, createdAt: NOW + 1 },
  });
  await act(async () => { button(box, tr('calendar.subscription.button')).click(); });
  await act(() => settle(20));
  const modal = box.querySelector('.ds-dialog')!;
  assert.ok(text(modal).includes(tr('calendar.subscription.unavailable')));
  assert.ok(button(modal, tr('calendar.subscription.create')), 'a new one replaces the old');
  assert.ok(button(modal, tr('calendar.subscription.revoke')));
  await act(async () => { button(modal, tr('calendar.subscription.create')).click(); });
  await act(() => settle(20));
  assert.equal(box.querySelector<HTMLTextAreaElement>('.cal-sub-url')?.value, MADE);
  await unmount();
});
