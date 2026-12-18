import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * A slow Battuta (issue 117): a list that takes long or fails while busy keeps what the page showed,
 * says «Battuta tarda en responder» and is tried again; an empty list is never painted as «none»,
 * nor a session not yet listed as «no existe». Made-up data only.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t, routeId, route } = await import('../web/src/store.ts');
const { projects, projectsLoaded, sessions, sessionsLoaded, loadProjects } = await import('../web/src/sessions.ts');
const { patiently, patience, slowLoads } = await import('../web/src/patient.ts');
const { ApiError } = await import('../web/src/api.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { SlowBar } = await import('../web/src/components/ConnectionBar.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
patience.slowMs = 30;
patience.retryMs = [5, 10];

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 5; i++) await act(async () => { await settle(); }); };
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };
afterEach(async () => {
  await act(async () => { render(null, box); });
  projects.value = [];
  projectsLoaded.value = false;
  sessions.value = [];
  sessionsLoaded.value = false;
  server.calls.length = 0;
});

test('a load that is slow is said slow, and the word goes with its answer', async () => {
  let answer: (v: number) => void = () => {};
  const done = patiently(() => new Promise<number>((r) => { answer = r; }));
  await until(() => slowLoads.value === 1, 'said slow');
  answer(7);
  assert.equal(await done, 7);
  assert.equal(slowLoads.value, 0);
});

test('a failure while Battuta is busy is tried again, waiting; an answer (404) is not', async () => {
  let n = 0;
  assert.equal(await patiently(async () => { if (++n < 3) throw new ApiError(503, 'busy', null); return 'ok'; }), 'ok');
  assert.equal(n, 3);
  let m = 0;
  await assert.rejects(patiently(async () => { m++; throw new ApiError(404, 'not-found', null); }));
  assert.equal(m, 1, 'not tried again');
  assert.equal(slowLoads.value, 0);
});

test('the projects that fail while busy keep the list on screen until they answer, and are not «none» before', async () => {
  projects.value = [p1];
  let fail = 2;
  server.routes['GET /api/projects'] = () => (fail-- > 0 ? new Response('{"error":"busy"}', { status: 503, headers: { 'content-type': 'application/json' } }) : [p1, { ...p1, id: 'p2', path: '/w/blog', name: 'blog' }]);
  const loading = loadProjects();
  await until(() => server.to('GET /api/projects').length >= 2, 'tried again');
  assert.deepEqual(projects.value.map((p) => p.id), ['p1'], 'what it had stays');
  await loading;
  assert.deepEqual(projects.value.map((p) => p.id), ['p1', 'p2']);
  assert.equal(projectsLoaded.value, true);
});

test('a session not in a list that has not come yet is loading, not «no existe»', async () => {
  route.value = 'session';
  routeId.value = 's9';
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  await flush();
  assert.match(box.textContent ?? '', new RegExp(tr('session.loading')));
  assert.doesNotMatch(box.textContent ?? '', new RegExp(tr('session.notFound')));
  await act(async () => { sessionsLoaded.value = true; });
  await flush();
  assert.match(box.textContent ?? '', new RegExp(tr('session.notFound')), '«no existe» once the list says so');
});

test('the bar says Battuta is slow while a load waits, and goes with the answer', async () => {
  await act(async () => { render(h(SlowBar, {}), box); });
  assert.equal(box.textContent, '');
  await act(async () => { slowLoads.value = 1; });
  assert.match(box.textContent ?? '', /Battuta tarda en responder/);
  await act(async () => { slowLoads.value = 0; });
  assert.equal(box.textContent, '');
});
