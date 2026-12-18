import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RoutineView } from '../src/shared/api.ts';

/**
 * A project's name on screen comes from `projectName` in `sessions.ts`, the one place: a path that
 * ends in a slash (a folder chosen that way) still names its folder. Rutinas and Ajustes showed an
 * empty label with it while each kept a copy of the rule.
 */
mock.timers.enable({ apis: ['setInterval'] });
location.hash = '#/routines';
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/library': { layers: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/recipes': { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } },
  'GET /api/panel/project/p1/git/status': { writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [] },
  'GET /api/permissions': [{ id: 'rule-1', projectPath: '/w/tienda/', rule: 'Bash(ls)', createdAt: 1 }],
});
const { appState, t } = await import('../web/src/store.ts');
const { projectName, projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { cloudView } = await import('../web/src/usage.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
const { PermissionsSection } = await import('../web/src/screens/SettingsModels.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'Tienda del barrio', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };
const windowsProject: ProjectView = { ...p1, id: 'p2', path: 'C:\\w\\tienda', name: 'Tienda de Windows' };
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'resumen', projectPath: '/w/tienda/', kind: 'ai', schedule: '0 9 * * *', missed: 'once', notify: 'problems',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...over,
});
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }

test('a project folder that ends in a separator still names its project', () => {
  projects.value = [p1, windowsProject];
  assert.equal(projectName('/w/tienda/'), 'Tienda del barrio', 'the project, by its path with the slash');
  assert.equal(projectName('/w/tienda'), 'Tienda del barrio', 'and without it');
  assert.equal(projectName('C:\\w\\tienda\\'), 'Tienda de Windows', 'and with a Windows backslash');
  assert.equal(projectName('/w/nueva/'), 'nueva', 'a folder no project knows, by its last part');
});

test('Rutinas names the project of a routine when its path ends in a slash', async () => {
  projects.value = [p1];
  const v = { routines: [routine({ next: Date.now() + 3_600_000 })], scheduled: [], proposals: [], attention: [] };
  server.routes['GET /api/routines'] = v;
  routinesView.value = v;
  await act(async () => { render(h(Routines, {}), box); });
  await flush();
  assert.match(text(box.querySelector('.rt-item')), /Tienda del barrio/, 'the routine’s project, not an empty line');
  await act(async () => { render(null, box); });
});

test('Ajustes names the project of a «Permitir siempre» rule when its path ends in a slash', async () => {
  projects.value = [p1];
  await act(async () => { render(h(PermissionsSection, {}), box); });
  await flush();
  assert.match(text(box), /Tienda del barrio/, 'the rule’s project, not an empty label');
  assert.match(text(box), new RegExp(tr('settings.permissionsDefault')), 'the section is drawn');
  await act(async () => { render(null, box); });
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  cloudView.value = { routines: [], at: null, error: null, busy: false, incomplete: false };
  server.calls.length = 0;
});
