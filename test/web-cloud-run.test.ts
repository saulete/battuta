import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { CloudRunPage, CloudRunView } from '../src/shared/api.ts';
import type { CloudView } from '../web/src/api.ts';

/**
 * The screen of a cloud run (spec 6, mockup Sesion-nube), in jsdom against a fake server: what
 * list_runs gave, as plain text; «Abrir en claude.ai» only to claude.ai; opening it only reads; its
 * «Cargar ejecuciones» is the one thing that asks claude.ai again (GET …/runs, a service session).
 * Made-up routines and runs only.
 */
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t, routeId, routeRest } = await import('../web/src/store.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { CloudRun, cloudRunAddress, cloudRunKey, cloudRunStatus } = await import('../web/src/screens/CloudRun.tsx');
const { Routines } = await import('../web/src/screens/routines/index.ts');
const { CLOUD_ROUTINES_URL } = await import('../web/src/routines.ts');
const { OPEN_TO } = await import('../src/shared/open-to.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const run = (over: Partial<CloudRunView> = {}): CloudRunView => ({ id: 'run_1', title: 'Lunes', status: 'completed', at: Date.now() - 3_600_000, url: 'https://claude.ai/code/session_1', summary: 'Resumen', durationMs: 90_000, branch: null, link: null, ...over });
const page = (r: CloudRunView): CloudRunPage => ({ routineId: 'trig_A1', routineName: 'informe-ventas', readAt: Date.now() - 5 * 60_000, run: r });
const cloud = (): CloudView => ({ routines: [{ id: 'trig_A1', name: 'informe-ventas', schedule: '0 9 * * 1-5', runOnceAt: null, enabled: true, next: null, ended: null }], at: Date.now(), error: null, busy: false, incomplete: false });
const writes = () => server.calls.filter((c) => c.method !== 'GET').map((c) => `${c.method} ${c.path}`);
const serviceCalls = () => server.calls.filter((c) => /^\/api\/cloud-routines\/[^/]+\/runs$/.test(c.path));

const box = document.createElement('div');
document.body.append(box);
async function show(routineId = 'trig_A1', runId = 'run_1'): Promise<void> {
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  await act(async () => { render(h(CloudRun, { routineId, runId }), box); });
  await act(() => settle(20));
}

test('the address: #/routines/n-<id>/runs/<runId>, and nothing else', () => {
  assert.deepEqual(cloudRunAddress('n-trig_A1', 'runs/run_1'), { routineId: 'trig_A1', runId: 'run_1' });
  assert.equal(cloudRunKey('trig_A1', 'run_1'), 'n-trig_A1/runs/run_1');
  for (const [id, rest] of [['r-trig_A1', 'runs/run_1'], ['n-trig_A1', ''], ['n-trig_A1', 'runs/'], ['n-trig_A1', 'runs/a.b'], ['n-trig_A1', 'runs/x/y'], [null, 'runs/run_1'], ['calendar', 'runs/x']] as const) {
    assert.equal(cloudRunAddress(id, rest), null, `${id} ${rest}`);
  }
  assert.equal(cloudRunStatus('completed'), tr('cloudRun.statusDone'));
  assert.equal(cloudRunStatus('FAILED'), tr('cloudRun.statusFailed'));
  assert.equal(cloudRunStatus('weird_state'), 'weird_state');
  assert.equal(cloudRunStatus(''), '—');
  // `battuta open --to` and the sign-in link: a fourth part only for a cloud run.
  for (const ok of ['routines', 'session/s1', 'session/s1/files', 'routines/calendar', 'routines/n-trig_A1/runs/run_1']) assert.ok(OPEN_TO.test(ok), ok);
  for (const bad of ['session/s1/files/x', 'routines/r-x/runs/run_1', 'project/p1/runs/x', 'routines/n-x/other/y', 'routines/n-x/runs/a.b', 'routines/n-x/runs/y/z']) assert.ok(!OPEN_TO.test(bad), bad);
});

test('a saved run: header, the banner and «Abrir en claude.ai» to its claude.ai page, the summary as plain text, when it was read; only GETs', async () => {
  const hostile = '<img src=x onerror="alert(1)"> **negrita** [enlace](javascript:alert(1))\nsegunda línea';
  server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = page(run({ summary: hostile, branch: 'claude/informe', link: 'https://github.com/example/repo/pull/7' }));
  await show();
  assert.equal(text(box.querySelector('.session-name')), 'Lunes');
  assert.equal(text(box.querySelector('.cloud-run-crumb')), 'informe-ventas /');
  assert.match(text(box.querySelector('.title-sub')), new RegExp(tr('cloudRun.chip')));
  assert.match(text(box.querySelector('.title-sub')), new RegExp(tr('cloudRun.statusDone')));
  assert.equal(text(box.querySelector('.banner-text')), tr('cloudRun.banner'));
  const open = box.querySelector<HTMLAnchorElement>('a.cloud-run-open')!;
  assert.equal(text(open), tr('cloud.open'));
  assert.equal(open.getAttribute('href'), 'https://claude.ai/code/session_1');
  assert.equal(open.getAttribute('target'), '_blank');
  assert.equal(open.getAttribute('rel'), 'noopener noreferrer');
  // Plain text: the tags and the markdown are shown as they came, nothing is made of them.
  const summary = box.querySelector('.cloud-run-summary')!;
  assert.equal(summary.textContent, hostile);
  assert.equal(summary.children.length, 0, 'no element inside the summary');
  assert.equal(box.querySelector('img'), null);
  assert.ok(!Array.from(box.querySelectorAll('a')).some((a) => (a.getAttribute('href') ?? '').startsWith('javascript:')));
  // The facts, and the pull request as a link out.
  const facts = text(box.querySelector('.cloud-run-facts'));
  assert.match(facts, /claude\/informe/);
  const pr = box.querySelector<HTMLAnchorElement>('a.cloud-run-link')!;
  assert.deepEqual([pr.getAttribute('href'), pr.getAttribute('target'), pr.getAttribute('rel')], ['https://github.com/example/repo/pull/7', '_blank', 'noopener noreferrer']);
  assert.match(text(box.querySelector('.cloud-run-read')), /^Leído hace 5 minutos/);
  assert.ok(button(box, tr('cloudRun.back')));
  assert.deepEqual(writes(), [], 'GETs only');
  assert.deepEqual(serviceCalls(), [], 'claude.ai is not asked by opening it');
  // Nothing is written here: the standard box, off, says where it is answered.
  assert.equal(box.querySelector('.composer-box'), null, 'not the old box');
  const off = box.querySelector<HTMLTextAreaElement>('.bt-composer-card.is-disabled textarea[disabled]');
  assert.ok(off, 'the standard box, off');
  assert.equal(off.placeholder, tr('cloudRun.placeholder'));
});

test('«Abrir en claude.ai» never goes anywhere but claude.ai: without its link, the routines page there', async () => {
  for (const url of [null, 'javascript:alert(1)', 'https://claude.ai.evil.example/x', 'http://claude.ai/x']) {
    server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = page(run({ url, link: 'javascript:alert(2)' }));
    await show();
    assert.equal(box.querySelector('a.cloud-run-open')!.getAttribute('href'), CLOUD_ROUTINES_URL, String(url));
    assert.equal(box.querySelector('a.cloud-run-link'), null, 'a link that is not GitHub or claude.ai is not shown');
  }
});

test('no summary: it says so, in words', async () => {
  server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = page(run({ summary: null, title: '' }));
  await show();
  assert.equal(text(box.querySelector('.cloud-run-summary')), tr('cloudRun.noSummary'));
  assert.equal(text(box.querySelector('.session-name')), tr('cloudRun.untitled'));
});

test('never read: «Cargar ejecuciones», and only its click asks claude.ai; then the run is shown', async () => {
  cloudView.value = cloud();
  let cached = false;
  server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = () => (cached ? page(run()) : failure(404, 'not-cached'));
  server.routes['GET /api/cloud-routines/trig_A1/runs'] = () => { cached = true; return [run()]; };
  await show();
  assert.equal(text(box.querySelector('.cloud-run-empty strong')), tr('cloudRun.notCachedTitle'));
  assert.equal(text(box.querySelector('.cloud-run-crumb')), 'informe-ventas /', 'the name, from the cloud list');
  assert.deepEqual(serviceCalls(), [], 'nothing asked on opening');
  assert.equal(box.querySelector('a.cloud-run-open')!.getAttribute('href'), CLOUD_ROUTINES_URL);
  await act(async () => { button(box, tr('cloudRun.load')).click(); });
  await act(() => settle(20));
  assert.equal(serviceCalls().length, 1, 'the click read them');
  assert.equal(text(box.querySelector('.cloud-run-summary')), 'Resumen');
  assert.deepEqual(writes(), []);
});

test('not among the saved ones: it says so, with «Cargar ejecuciones» to read again', async () => {
  server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = () => failure(404, 'not-found');
  await show();
  assert.equal(text(box.querySelector('.cloud-run-empty span')), tr('cloudRun.notFound'));
  assert.ok(button(box, tr('cloudRun.load')));
  assert.deepEqual(serviceCalls(), []);
});

test('«Volver a la rutina» goes to the routine in Rutinas', async () => {
  server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = page(run());
  await show();
  await act(async () => { button(box, tr('cloudRun.back')).click(); });
  assert.equal(location.hash, '#/routines/n-trig_A1');
});

test('in Rutinas, the cloud routine shows its saved runs in its canvas; a row opens the run there, not claude.ai', async () => {
  cloudView.value = cloud();
  server.routes['GET /api/cloud-routines'] = cloud();
  server.routes['GET /api/cloud-routines/trig_A1/saved-runs'] = { at: Date.now() - 60_000, runs: [run()] };
  server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = page(run());
  await act(async () => { render(null, box); });
  server.calls.length = 0;
  location.hash = '#/routines/n-trig_A1';
  routeId.value = 'n-trig_A1';
  routeRest.value = '';
  await act(async () => { render(h(Routines, {}), box); });
  await act(() => settle(20));
  // «Ejecuciones» is a tab of its canvas; its saved runs are read without asking claude.ai.
  const tabs = [...box.querySelectorAll<HTMLButtonElement>('.ds-canvas-bar [role="tab"]')];
  assert.deepEqual(tabs.map((x) => text(x).replace(/\d+$/, '')), [tr('automate.canvas.vista'), tr('automate.canvas.runs')], 'cloud: Vista and Ejecuciones, never Editar');
  const tab = tabs[1]!;
  assert.equal(text(tab), `${tr('automate.canvas.runs')}1`);
  await act(async () => { tab.click(); });
  await act(() => settle(20));
  assert.equal(location.hash, '#/routines/n-trig_A1?tab=runs');
  const row = [...box.querySelectorAll<HTMLButtonElement>('.ac-run button')].find((b) => text(b) === tr('automate.canvas.openRun'))!;
  assert.ok(row, 'the saved run is listed without asking claude.ai');
  assert.deepEqual(serviceCalls(), []);
  await act(async () => { row.click(); });
  await act(() => settle(20));
  assert.equal(location.hash, '#/routines/n-trig_A1?tab=runs&run=run_1', 'the run, in the canvas');
  assert.deepEqual(writes(), []);
  assert.ok(box.querySelector('.ac-canvas .ds-sheet'), 'its document, inside the routine\'s canvas');
  assert.ok(box.querySelector(`[aria-label="${tr('automate.canvas.closeRun')}"]`), 'and its × back to the list');
  await act(async () => { render(null, box); });
});

test('«Volver a la rutina» keeps the project the address had', async () => {
  server.routes['GET /api/cloud-routines/trig_A1/runs/run_1'] = page(run());
  location.hash = '#/routines/n-trig_A1/runs/run_1?project=abc123abc123';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await show();
  await act(async () => { button(box, tr('cloudRun.back')).click(); });
  assert.equal(location.hash, '#/routines/n-trig_A1?project=abc123abc123', 'the run’s own address, and its project');
  location.hash = '';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
});
