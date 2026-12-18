import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { ProjectView, RoutinesView, RoutineView } from '../src/shared/api.ts';

/**
 * How a local routine's runs work, changed in its Ajustes tab without a session (spec 6): its model
 * and effort, its permissions and where it works, each saved at once with «Deshacer», as «Al
 * terminar». A refusal says why. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
  'POST /api/routines/*': () => undefined,
});
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { defaults } = await import('../web/src/models.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Routines } = await import('../web/src/screens/routines/index.ts');
const tr = () => t.value;

const box = document.createElement('div');
document.body.append(box);
const project: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const CATALOG = [
  { value: 'opus', displayName: 'Opus 5.5', description: '', efforts: ['low', 'high'], auto: true },
  { value: 'haiku', displayName: 'Haiku 5.5', description: '', efforts: [], auto: false },
];
const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r9', name: 'Resumen', projectPath: '/w/tienda', kind: 'ai', prompt: 'resume el día', schedule: '0 8 * * *', missed: 'once', notify: 'files',
  paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], model: 'claude/opus', effort: 'high', permissionMode: 'auto', where: 'main', ...over,
});
async function show(r: RoutineView, on = ['routines', 'recipes', 'library', 'worktrees']): Promise<void> {
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on, ask: false } });
  catalog.value = { models: CATALOG, account: null };
  defaults.value = { ...defaults.value, model: 'claude/opus', effort: 'high', allowBypass: false };
  projects.value = [project];
  const v: RoutinesView = { routines: [r], scheduled: [], proposals: [], attention: [] } as never;
  server.routes['GET /api/routines'] = v;
  routinesView.value = v;
  // Each test enters Rutinas afresh: no row in the address.
  location.hash = '#/routines';
  await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Routines, {}), box); });
  await act(() => settle(20));
  // Entering Rutinas marks no row: its row is opened by hand, as a person does.
  const row = box.querySelector<HTMLElement>('.ds-md-list .ds-row');
  assert.ok(row, 'its row in the list');
  assert.equal(box.querySelector('.ds-md-list .ds-row.is-selected'), null, 'no row marked on entering');
  assert.equal(text(box.querySelector('.ds-empty-pane h2')), tr()('automate.empty.routines'), 'the common empty pane');
  await act(async () => { row.click(); });
  await act(() => settle(20));
  // The detail opens on its runs: the controls of a run are in Ajustes, its own tab.
  const tab = [...box.querySelectorAll<HTMLButtonElement>('[role="tab"]')].find((b) => text(b) === tr()('automate.canvas.settings'));
  assert.ok(tab, 'the Ajustes tab');
  await act(async () => { tab.click(); });
  await act(() => settle(20));
}
const label = (key: string) => tr()(key as never);
const field = (key: string) => [...box.querySelectorAll<HTMLElement>('.rt-settings .ds-field')].find((f) => text(f.querySelector('.ds-field-label')) === label(key));
const fieldBody = (key: string) => field(key)?.querySelector<HTMLElement>('.ds-field-row-body') ?? null;
async function click(el: Element | undefined | null): Promise<void> {
  assert.ok(el, 'the control is there');
  await act(async () => { (el as HTMLElement).click(); });
  await act(() => settle(20));
}
const pillIn = (key: string) => [...box.querySelectorAll<HTMLButtonElement>('.rt-settings button.pill')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(`${label(key)}: `));
const item = (label: RegExp) => [...box.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"], .model-item')].find((b) => label.test(text(b)));
const posts = () => server.calls.filter((c) => c.method === 'POST' && c.path === '/api/routines/r9').map((c) => c.body);

afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  server.calls.length = 0;
  server.routes['POST /api/routines/*'] = () => undefined;
});

test('the model is picked in the detail and saved at once; an effort the new model does not take goes; «Deshacer» puts both back', async () => {
  await show(routine());
  await click(pillIn('routines.model'));
  await click(item(/haiku/i));
  // Haiku has no Auto: the runs go back to asking, and «Deshacer» brings Auto back too.
  assert.deepEqual(posts(), [{ model: 'claude/haiku', effort: null, permissionMode: 'default', rev: 0 }]);
  assert.equal(toast.value?.text, tr()('routines.editForm.saved'));
  server.calls.length = 0;
  await act(async () => { await toast.value!.undo!(); });
  assert.deepEqual(posts(), [{ model: 'claude/opus', effort: 'high', permissionMode: 'auto', rev: 1 }]);
});

test('with its assistant turned off, the model is said, not offered', async () => {
  await show(routine());
  appState.value = { ...appState.value!, claudeCode: { ...(appState.value!.claudeCode ?? {}), on: false } } as never;
  await act(() => settle(20));
  assert.equal(pillIn('routines.model'), undefined);
  assert.match(text(fieldBody('routines.settings.assistantModel')), /opus/i);
});

test('the controls are named by what they change; the server\'s «no git» refusal is said', async () => {
  await show(routine());
  assert.match(pillIn('routines.perms')!.getAttribute('aria-label') ?? '', new RegExp(`^${tr()('routines.perms')}: `));
  assert.match(pillIn('routines.where')!.getAttribute('aria-label') ?? '', new RegExp(`^${tr()('routines.where')}: `));
  assert.match(pillIn('routines.model')!.getAttribute('aria-label') ?? '', new RegExp(`^${tr()('routines.model')}: `));
  server.routes['POST /api/routines/*'] = () => failure(400, 'not-a-repo');
  await click(pillIn('routines.where'));
  await click(item(new RegExp(tr()('routines.whereWorktree'))));
  assert.equal(toast.value?.text, tr()('routines.proposal.notRepo'));
});

test('the permissions are picked in the detail; «Saltarse los permisos» is greyed while Ajustes turns it off; a refusal says why', async () => {
  await show(routine());
  await click(pillIn('routines.perms'));
  assert.equal(item(new RegExp(tr()('modes.bypassPermissions'))), undefined, 'nothing to pick');
  const bypass = [...box.querySelectorAll<HTMLButtonElement>('.mode-menu-body [role="menuitem"]')].find((b) => text(b).includes(tr()('modes.bypassPermissions')));
  assert.equal(bypass?.getAttribute('aria-disabled'), 'true', 'said, greyed, with the way to turn it on');
  await click(item(new RegExp(tr()('modes.default'))));
  assert.deepEqual(posts(), [{ permissionMode: 'default', rev: 0 }]);
  // A model the server refuses for its assistant: said in words, nothing to undo.
  server.routes['POST /api/routines/*'] = () => failure(400, 'assistant-model');
  await click(pillIn('routines.model'));
  await click(item(/haiku/i));
  const said = toast.value as { text: string; undo?: unknown } | null;
  assert.equal(said?.text, tr()('routines.proposal.assistantModel'));
  assert.equal(said?.undo, undefined);
});

test('where it works: picked with git and Worktrees on; said, not offered, without them', async () => {
  await show(routine());
  await click(pillIn('routines.where'));
  await click(item(new RegExp(tr()('routines.whereWorktree'))));
  assert.deepEqual(posts(), [{ where: 'worktree', rev: 0 }]);
  // A script's command is in «Qué hace», in code, always there, never a menu that opens it.
  await show(routine({ kind: 'script', prompt: undefined, command: ['true'], model: undefined, effort: undefined, permissionMode: undefined }));
  assert.equal(pillIn('routines.model'), undefined, 'a script has no model');
  assert.equal(field('routines.settings.assistantModel'), undefined, 'nor its row');
  assert.ok(pillIn('routines.where'));
  assert.ok(box.querySelector('.rt-settings pre.code'), 'the script shows, in its document');
  assert.match(text(box.querySelector('.rt-settings pre.code')!), /true/);
  // Worktrees off: the folder, said, nothing to pick.
  await show(routine(), ['routines', 'recipes', 'library']);
  assert.equal(pillIn('routines.where'), undefined);
  assert.equal(text(fieldBody('routines.where')), tr()('routines.whereFolder'));
  // No git: said.
  server.routes['GET /api/projects/p1/placement'] = { busyBy: null, existing: [], git: false };
  await show(routine());
  // Said once the project's answer has come (its own request, after the row opens).
  await until(async () => { await act(() => settle(2)); return new RegExp(tr()('routines.whereNoGit').slice(0, 15)).test(text(fieldBody('routines.where'))); }, 'the «no git» said');
  // One left «en un worktree» with no git can still go back to the folder.
  await show(routine({ where: 'worktree' }));
  await click(pillIn('routines.where'));
  await click(item(new RegExp(tr()('routines.whereMain'))));
  assert.deepEqual(posts().at(-1), { where: 'main', rev: 0 });
  server.routes['GET /api/projects/p1/placement'] = { busyBy: null, existing: [], git: true };
});

test('a template\'s routine with no model keeps «the default of the moment» until one is picked', async () => {
  await show(routine({ template: 'morning-summary', model: undefined, effort: undefined } as Partial<RoutineView>));
  assert.match(text(pillIn('routines.model')), /defecto/);
  assert.deepEqual(posts(), [], 'nothing fixed by showing it');
});

test('the permissions menu says the names of the routine\'s own assistant: Claude Code\'s for one saved without, none for OpenCode', async () => {
  await show(routine());
  await click(pillIn('routines.perms'));
  assert.ok(box.querySelector('.mode-menu-body .mode-orig'), 'saved without an assistant: Claude Code\'s names');
  await act(async () => { render(null, box); });
  await show(routine({ assistant: 'opencode', model: 'openai/gpt-6' }));
  await click(pillIn('routines.perms'));
  assert.ok(box.querySelector('.mode-menu-body'), 'the menu is open');
  assert.equal(box.querySelector('.mode-menu-body .mode-orig'), null, 'OpenCode has no names of its own to say');
});
