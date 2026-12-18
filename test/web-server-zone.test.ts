import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProposalView } from '../src/shared/api.ts';

/**
 * Routines run by the server's clock: the page shows the next runs the server worked out (a page
 * in another zone would get them wrong) and says «hora del servidor (zona)» next to a schedule when
 * the server's clock is not the page's. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { routinesView, serverZone, scheduleText } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);
const mine = Intl.DateTimeFormat().resolvedOptions().timeZone;
// A zone whose clock is not this machine's in January nor in July, wherever the test runs.
const offsetIn = (zone: string, at: number) => {
  const p = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric' }).formatToParts(at);
  const n = (k: string) => Number(p.find((x) => x.type === k)?.value);
  return (Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute')) - at) / 60_000;
};
const seasons = [Date.UTC(2026, 0, 15, 12), Date.UTC(2026, 6, 15, 12)];
const far = ['Pacific/Auckland', 'America/Bogota', 'Asia/Kolkata'].find((z) => seasons.every((at) => offsetIn(z, at) !== -new Date(at).getTimezoneOffset()))!;

test('serverZone: nothing when the server does not say, says the same zone, or a zone with the same clock all year', () => {
  appState.value = stateOf({ lang: 'es' });
  assert.equal(serverZone(), null, 'an older server says no zone');
  appState.value = stateOf({ lang: 'es', timeZone: mine });
  assert.equal(serverZone(), null);
  appState.value = stateOf({ lang: 'es', timeZone: 'Europe/Paris' });
  assert.equal(serverZone(Date.UTC(2026, 10, 17), 'Europe/Madrid'), null, 'Paris and Madrid keep the same clock');
  assert.equal(serverZone(Date.UTC(2026, 10, 17), 'America/Bogota'), 'Europe/Paris');
  // Summer time lasts more than half a year: a zone without it differs only part of the year, and
  // the hint is there all year, also on a day when both clocks agree.
  appState.value = stateOf({ lang: 'es', timeZone: 'Europe/Madrid' });
  assert.equal(serverZone(Date.UTC(2026, 1, 1), 'Africa/Lagos'), 'Europe/Madrid', 'February: same clock now, not in July');
  appState.value = stateOf({ lang: 'es', timeZone: 'America/New_York' });
  assert.equal(serverZone(Date.UTC(2026, 3, 1), 'America/Puerto_Rico'), 'America/New_York', 'April: same clock now, not in January');
  appState.value = stateOf({ lang: 'es', timeZone: 'Not/AZone' });
  assert.equal(serverZone(), null, 'a name this browser does not know is not shown');
});

test('scheduleText adds the server\'s time only when its clock is another', () => {
  appState.value = stateOf({ lang: 'es', timeZone: mine });
  assert.equal(scheduleText('0 9 * * *', tr()), 'Cada día a las 09:00');
  appState.value = stateOf({ lang: 'es', timeZone: far });
  assert.equal(scheduleText('0 9 * * *', tr()), `Cada día a las 09:00 · hora del servidor (${far})`);
});

test('a proposal card shows the first run the server worked out, not one of its own, and the server\'s time', async () => {
  appState.value = stateOf({ lang: 'es', timeZone: far });
  // A first run the page could not have worked out from the cron in its own zone.
  const first = new Date(2030, 0, 2, 3, 17).getTime();
  const p: ProposalView = { id: 'rp1', sessionId: 'coord', projectPath: '/w/demo', createdAt: 1, first, draft: { name: 'Informes', kind: 'ai', schedule: '0 9 * * *', prompt: 'p' } as ProposalView['draft'] };
  routinesView.value = { routines: [], scheduled: [], proposals: [p], attention: [], later: [] } as never;
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'rp1', routine: p.draft, status: 'waiting' }, sessionId: 'coord' }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const when = text(box);
  assert.match(when, new RegExp(`hora del servidor \\(${far.replace('/', '\\/')}\\)`));
  const shown = new Intl.DateTimeFormat('es', { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(first);
  assert.ok(when.includes(shown), `the server's first run, ${shown}`);
  await act(async () => { render(null, box); });
});
