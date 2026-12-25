import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RoutineView, RunView } from '../src/shared/api.ts';

/**
 * Rutinas' row: the whole name at the top, in up to two lines, and one small line below with the
 * kind as an icon (its name for the reader and its tooltip), when it runs, its project and its last
 * runs at the right; the same shape for the cloud ones, scheduled messages and a session's crons.
 */

mock.timers.enable({ apis: ['setInterval'] });
location.hash = '#/routines';
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/library': { layers: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
});
const { appState, t, routeId, routeQuery } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { routinesView, routineFilter, cronText } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const project: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'resumen', projectPath: project.path, kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems',
  paused: false, createdAt: 1, lastCheck: 1, next: Date.now() + 3_600_000, runs: [], ...over,
});
const run = (id: string, status: RunView['status'], at: number): RunView => ({ id, routineId: 'r1', at, status, recovered: false, seen: true });
const rowNamed = (name: string) => [...box.querySelectorAll<HTMLButtonElement>('.rt-item')].find((row) => text(row.querySelector('.ds-row-title')!) === name)!;
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }
async function open(routines: RoutineView[], o: { scheduled?: boolean; crons?: boolean; scheduledText?: string; cronPrompt?: string } = {}) {
  const now = Date.now();
  sessions.value = [summaryOf({
    id: 's1', name: 'Sesión con tareas', projectPath: project.path,
    crons: o.crons ? [{ id: 'c1', schedule: '0 8 * * *', recurring: true, prompt: o.cronPrompt ?? 'Vigila el despliegue', next: now + 3_600_000 }] : [],
  })];
  const v = {
    routines,
    scheduled: o.scheduled ? [{ id: 'm1', sessionId: 's1', text: o.scheduledText ?? 'Mándame el resumen del día', at: now + 1_800_000, createdAt: now, attempts: 0 }] : [],
    proposals: [], attention: [],
  };
  projects.value = [project];
  server.routes['GET /api/routines'] = v;
  routinesView.value = v;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
}
afterEach(async () => {
  await act(async () => { render(null, box); });
  routineFilter.value = 'all';
  location.hash = '#/routines';
  routeId.value = null;
  routeQuery.value = new URLSearchParams();
  projects.value = [];
  sessions.value = [];
  cloudView.value = { routines: [], at: null, busy: false, incomplete: false };
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  server.calls.length = 0;
});

test('the whole name goes above, and one small line below has its kind, when it runs, the project and the last runs', async () => {
  const long = 'Revisión diaria del código y del check de la noche, con el informe de las pruebas lentas';
  const at = Date.now();
  await open([routine({ name: long, runs: [
    run('r1', 'ok', at - 5_000), run('r2', 'failed', at - 4_000), run('r3', 'asked', at - 3_000), run('r4', 'running', at - 2_000), run('r5', 'ok', at - 1_000),
  ] })]);
  const row = rowNamed(long);
  const title = row.querySelector('.ds-row-title')!;
  assert.equal(text(title), long, 'the whole name, not a cut version');
  assert.equal(title.getAttribute('title'), long, 'and the whole name in its tooltip');
  assert.ok(title.compareDocumentPosition(row.querySelector('.rt-item-line')!) & Node.DOCUMENT_POSITION_FOLLOWING, 'the name comes before the small line');

  assert.ok(row.classList.contains('ds-row--wrap'), 'the name takes up to two lines');
  const line = row.querySelector('.rt-item-line')!;
  const kind = line.querySelector('.rt-item-kind')!;
  assert.equal(kind.getAttribute('aria-label'), tr('routines.cls.ai'), 'its kind, for the reader');
  assert.equal(kind.getAttribute('title'), tr('routines.cls.ai'), 'and for the tooltip');
  assert.equal(kind.querySelector('svg')!.getAttribute('data-icon'), 'sparkles');
  assert.equal(text(line.querySelector('.rt-item-facts')!), `${cronText('0 9 * * *', tr)} · tienda`, 'when it runs, in words, and its project');
  const marks = line.querySelectorAll('.rt-mark');
  assert.equal(marks.length, 5, 'the last five runs');
  assert.equal(marks[0]!.className.includes('run-ok'), true, 'newest first');
  assert.equal(marks[4]!.className.includes('run-ok'), true);
  assert.equal(row.querySelector('.rt-item-time'), null, 'no hour column of its own any more');
});

test('a script and a recipe routine change the icon, and its name stays for the reader', async () => {
  await open([
    routine({ id: 's', name: 'copia-nocturna', kind: 'script', command: ['rsync', '-a', 'datos/', 'copia/'], prompt: undefined }),
    routine({ id: 'r', name: 'acta-de-la-reunión', recipe: { name: 'acta', layer: 'user-local' } }),
  ]);
  const script = rowNamed('copia-nocturna').querySelector('.rt-item-kind')!;
  assert.equal(script.getAttribute('aria-label'), tr('routines.cls.script'));
  assert.equal(script.querySelector('svg')!.getAttribute('data-icon'), 'terminal', '>_ for a script');
  const recipe = rowNamed('acta-de-la-reunión').querySelector('.rt-item-kind')!;
  assert.equal(recipe.getAttribute('aria-label'), tr('recipes.run.recipe'));
  assert.equal(recipe.querySelector('svg')!.getAttribute('data-icon'), 'recipes', 'the recipe icon, when it has one');
});

test('a flow routine is not in Rutinas: it has its own tab, with its row and its kind', async () => {
  await open([routine({ id: 'f', name: 'auditoría-de-facturas', kind: 'flow', flow: { name: 'facturas', version: 'a'.repeat(64) }, prompt: undefined })]);
  const rows = [...box.querySelectorAll<HTMLButtonElement>('.rt-item')].map((row) => text(row.querySelector('.ds-row-title')!));
  assert.deepEqual(rows.includes('auditoría-de-facturas'), false, 'Flujos lists it, never Rutinas');
});

test('the cloud ones, scheduled messages and a session\'s crons keep the same shape', async () => {
  cloudView.value = { routines: [{ id: 'n1', name: 'Boletín de noticias', schedule: '0 9 * * *', runOnceAt: null, enabled: true, next: Date.now() + 3_600_000, ended: null }], at: Date.now(), busy: false, incomplete: false };
  await open([routine()], { scheduled: true, crons: true });
  const cloud = rowNamed('Boletín de noticias');
  assert.equal(cloud.querySelector('.rt-item-kind')!.getAttribute('aria-label'), tr('cloud.cls'));
  assert.equal(cloud.querySelector('.rt-item-kind')!.querySelector('svg')!.getAttribute('data-icon'), 'cloud');
  assert.match(text(cloud.querySelector('.rt-item-facts')!), /09:00/, 'when it runs');
  assert.doesNotMatch(text(cloud.querySelector('.rt-item-facts')!), /tienda/, 'cloud ones do not say a project');

  const scheduled = rowNamed('«Mándame el resumen del día»');
  assert.equal(scheduled.querySelector('.rt-item-kind')!.getAttribute('aria-label'), tr('routines.cls.scheduled'));
  assert.equal(scheduled.querySelector('.rt-item-kind')!.querySelector('svg')!.getAttribute('data-icon'), 'send');
  assert.match(text(scheduled.querySelector('.rt-item-facts')!), /Una vez/);
  assert.match(text(scheduled.querySelector('.rt-item-facts')!), /tienda/);

  const cron = rowNamed('Vigila el despliegue');
  assert.equal(cron.querySelector('.rt-item-kind')!.getAttribute('aria-label'), tr('routines.cls.session'));
  assert.equal(cron.querySelector('.rt-item-kind')!.querySelector('svg')!.getAttribute('data-icon'), 'clock');
  assert.match(text(cron.querySelector('.rt-item-facts')!), /08:00/);
  assert.match(text(cron.querySelector('.rt-item-facts')!), /tienda/);
});

test('a scheduled message and a session cron keep their whole text, also past 60 characters', async () => {
  const message = 'Mándame el resumen del día con todo lo que ha cambiado en el proyecto y lo que queda pendiente';
  const prompt = 'Vigila el despliegue de la noche y avisa si falla algo en los registros del servidor';
  await open([routine()], { scheduled: true, crons: true, scheduledText: message, cronPrompt: prompt });
  assert.ok(rowNamed(`«${message}»`), 'the scheduled message, whole');
  assert.ok(rowNamed(prompt), 'the session cron, whole');
});

test('a paused routine says it is paused instead of the hour it would run at', async () => {
  await open([routine({ paused: true, upcoming: new Date(2030, 0, 2, 3, 17).getTime() })]);
  const facts = text(rowNamed('resumen').querySelector('.rt-item-facts')!);
  assert.equal(facts, `${tr('routines.groupName.paused')} · tienda`);
  assert.doesNotMatch(facts, /03:17/);
});
