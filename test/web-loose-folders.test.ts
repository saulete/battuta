import { test } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Sessions started in the home (or another system folder) belong to no project: Proyectos
 * keeps them under one quiet line, «Fuera de proyecto», that unfolds into each folder and its sessions,
 * Battuta's and the outside ones, each with its state, assistant and when, each one opening. None is
 * lost. Made-up paths only.
 */
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t, routeId, route } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Projects } = await import('../web/src/screens/Projects.tsx');
const { projects, sessions } = await import('../web/src/sessions.ts');
const tr = t.value;
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 4; i++) await act(async () => { await settle(); }); };
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await flush(); };
const folders = () => [...box.querySelectorAll('.loose-folders [role="listitem"]')].map((r) => text(r));

test('«Fuera de proyecto»: one line, each folder, its sessions with state, assistant and when; Battuta\'s with no conversation (OpenCode) too', async () => {
  server.routes['GET /api/projects/loose'] = [
    { id: 'h1', path: '/w/home/ana', transcripts: 2, sessions: 1, lastActivity: 2 },
    { id: 'h2', path: '/w/home/ana/Library/Caches', transcripts: 0, sessions: 1, lastActivity: 1 },
  ];
  server.routes['GET /api/external'] = (c: { query: URLSearchParams }) => (c.query.get('project') === '/w/home/ana'
    ? [{ id: 'x1', name: 'Mirar los registros', projectPath: '/w/home/ana', cwd: '/w/home/ana', alive: false, lastActivity: 1, entrypoint: 'cli', status: 'idle' }]
    : []);
  projects.value = [{ id: 'p1', path: '/w/shop', name: 'Tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 }];
  sessions.value = [
    summaryOf({ id: 's1', name: 'Ordenar descargas', projectPath: '/w/home/ana', cwd: '/w/home/ana', status: 'closed' }),
    summaryOf({ id: 's2', name: 'Limpiar la caché', projectPath: '/w/home/ana/Library/Caches', cwd: '/w/home/ana/Library/Caches', assistant: 'opencode', status: 'open' }),
    summaryOf({ id: 's3', name: 'De la tienda', projectPath: '/w/shop', cwd: '/w/shop' }),
  ];
  route.value = 'projects';
  routeId.value = null;
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  const line = button(box, tr('projects.looseMany', { n: 2 }));
  assert.equal(line.getAttribute('aria-expanded'), 'false');
  await click(line);
  const f = folders();
  assert.ok(f.some((x) => x.includes('/w/home/ana') && x.includes('Ordenar descargas') && x.includes(tr('projects.looseState.closed')) && x.includes('Mirar los registros') && x.includes(tr('projects.looseState.outside'))), f.join(' | '));
  assert.ok(f.some((x) => x.includes('/w/home/ana/Library/Caches') && x.includes('Limpiar la caché') && x.includes('OpenCode') && x.includes(tr('projects.looseState.open'))), f.join(' | '));
  assert.ok(!f.join(' ').includes('De la tienda'), 'a project\'s session stays in its project');
  // Each session opens.
  await click(button(box, 'Ordenar descargas'));
  assert.equal(location.hash, '#/session/s1');
  await click(button(box, 'Mirar los registros'));
  assert.equal(location.hash, '#/outside/x1');
  await act(async () => { render(null, box); });
});

test('many sessions in a folder: the newest first, the rest behind «Ver más»', async () => {
  server.routes['GET /api/projects/loose'] = [{ id: 'h1', path: '/w/home/ana', transcripts: 0, sessions: 12, lastActivity: 12 }];
  server.routes['GET /api/external'] = [];
  sessions.value = Array.from({ length: 12 }, (_, i) => summaryOf({ id: `s${i}`, name: `Sesión ${i}`, projectPath: '/w/home/ana', cwd: '/w/home/ana', updatedAt: i, status: 'closed' }));
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  await click(button(box, tr('projects.looseOne')));
  assert.equal(box.querySelectorAll('.loose-sessions .loose-open').length, 8);
  assert.ok(text(box).includes('Sesión 11') && !text(box).includes('Sesión 0 '), 'the newest first');
  await click(button(box, tr('projects.looseMore', { n: 4 })));
  assert.equal(box.querySelectorAll('.loose-sessions .loose-open').length, 12);
  await act(async () => { render(null, box); });
});

test('Claude Code turned off: a folder with only its conversations is not shown; nothing outside a project, no line', async () => {
  server.routes['GET /api/projects/loose'] = [{ id: 'h1', path: '/w/home/ana', transcripts: 3, sessions: 0, lastActivity: 2 }];
  sessions.value = [];
  appState.value = stateOf({ lang: 'es', claudeCode: { on: false } as never });
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  assert.equal(box.querySelector('.loose-folders'), null, 'no empty folder');
  appState.value = stateOf({ lang: 'es' });
  server.routes['GET /api/projects/loose'] = [];
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Projects, {}), box); });
  await flush();
  assert.equal(box.querySelector('.loose-folders'), null);
  await act(async () => { render(null, box); });
});
