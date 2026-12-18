import { test } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, text, summaryOf, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RecipeView } from '../src/shared/api.ts';

/**
 * Recetas' own options row (the shared useRunOptions): the permission mode is corrected when the model
 * changes or Ajustes turns «Saltarse los permisos» off, and «Lanzar» waits, saying why, while the chosen
 * assistant is not ready, instead of letting the server refuse.
 */
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/assistants/opencode/models': { list: { at: Date.now(), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }] } },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: false },
  'POST /api/recipes/launch': { sessionId: 'new-1' },
});
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { loadModelSettings, defaults } = await import('../web/src/models.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Recipes } = await import('../web/src/screens/Recipes.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const click = async (el: Element | undefined | null) => { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await rounds(3); };
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
const recipe: RecipeView = {
  layer: 'user-local', layerKind: 'library', name: 'informe', title: 'Informe', description: 'Un informe.', invocation: '/battuta:informe',
  writable: true, enabled: true, hint: false, modelMayUse: false, fields: [], needsFiles: false, problems: [], canLaunch: true,
};
const both = () => stateOf({
  lang: 'es', ready: ['claude-code', 'opencode'], blocked: false,
  opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true },
});
const detail = () => box.querySelector<HTMLElement>('.rc-detail')!;
const pills = () => [...detail().querySelectorAll<HTMLElement>('.pill')];
const modePill = () => pills().find((p) => [tr('modes.default'), tr('modes.auto'), tr('modes.acceptEdits'), tr('modes.bypassPermissions')].some((m) => text(p).includes(m)));
/** The model pill: the one that is neither the assistant's nor the mode's. */
const modelPill = () => pills().find((p) => p !== modePill() && text(p) !== 'Claude Code' && text(p) !== 'OpenCode');
const launchButton = () => box.querySelector<HTMLButtonElement>('.ds-canvas-bar .ds-btn--primary')!;

async function open(state = both()) {
  appState.value = state;
  await loadModelSettings();
  projects.value = [project];
  recipesView.value = { recipes: [recipe], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } };
  server.routes['GET /api/recipes'] = recipesView.value;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Recipes, {}), box); });
  await rounds();
  await click(box.querySelector('.rc-item'));
  // «▶ Lanzar» opens its form in the canvas: the fields, the options and its own «Lanzar».
  await click(launchButton());
}

test('Recetas: «Decide sola» goes when the model does not take it, «Saltarse los permisos» when Ajustes turns it off; what is sent is what is shown', async () => {
  const beforeCatalog = catalog.value;
  const beforeDefaults = defaults.value;
  try {
    catalog.value = { ...beforeCatalog, models: [
      { value: 'default', displayName: 'Default', description: 'Opus · recommended', efforts: ['high'], auto: true },
      { value: 'haiku', displayName: 'Haiku', description: 'Fast', efforts: [], auto: false },
    ] as never };
    await open(stateOf({ lang: 'es', ready: ['claude-code'], blocked: false }));
    defaults.value = { ...defaults.value, allowBypass: true };
    await rounds(3);
    const pickMode = async (key: 'modes.auto' | 'modes.bypassPermissions') => {
      await click(modePill());
      await click([...detail().querySelectorAll('.mode-menu [role=menuitemradio]')].find((b) => text(b.querySelector('.mode-name')) === tr(key)));
    };
    const pickModel = async (re: RegExp) => {
      await click(modelPill());
      await click([...detail().querySelectorAll<HTMLButtonElement>('.model-menu .model-item')].find((b) => re.test(text(b))));
    };
    await pickMode('modes.auto');
    assert.match(text(modePill()), new RegExp(tr('modes.auto')));
    await pickModel(/haiku/i);
    assert.match(text(modePill()), new RegExp(tr('modes.default')), 'Haiku does not take «Decide sola»: back to «Pregunta antes»');
    server.calls.length = 0;
    await click(launchButton());
    assert.equal((server.to('POST /api/recipes/launch').at(-1)?.body as Record<string, unknown>).permissionMode, 'default', 'what is shown is what is sent');
    await pickMode('modes.bypassPermissions');
    defaults.value = { ...defaults.value, allowBypass: false };
    await rounds(3);
    assert.match(text(modePill()), new RegExp(tr('modes.default')), 'turned off in Ajustes: «Pregunta antes»');
    server.calls.length = 0;
    await click(launchButton());
    assert.equal((server.to('POST /api/recipes/launch').at(-1)?.body as Record<string, unknown>).permissionMode, 'default');
  } finally {
    catalog.value = beforeCatalog;
    defaults.value = beforeDefaults;
    await act(async () => { render(null, box); });
  }
});

test('launching a recipe opens its session from the recipe', async () => {
  server.routes['GET /api/sessions/new-1'] = { summary: summaryOf({ id: 'new-1', name: 'Informe de ventas', projectPath: project.path }), items: [], seq: 1 };
  await open();
  await click(launchButton());
  assert.equal(location.hash, '#/session/new-1?from=recipes%3Ainforme');
});

test('Recetas: the chosen assistant not ready → «Lanzar» waits, with the reason next to it, and nothing is sent', async () => {
  try {
    await open();
    await click(pills().find((p) => text(p) === 'Claude Code'));
    await click([...detail().querySelectorAll('[role=menuitemradio]')].find((b) => text(b) === 'OpenCode'));
    assert.equal(launchButton().disabled, false, 'ready: it can go');
    // OpenCode stops being ready (turned off elsewhere): the choice stays, said, and «Lanzar» waits.
    await act(async () => { appState.value = { ...appState.value!, ready: ['claude-code'] }; });
    await rounds(3);
    const note = tr('runOptions.unready', { assistant: 'OpenCode' });
    const shown = [...detail().querySelectorAll<HTMLElement>('[role=status]')].find((n) => text(n) === note);
    assert.ok(shown, 'the reason is on screen');
    assert.equal(launchButton().disabled, true, '«Lanzar» waits');
    const described = launchButton().getAttribute('aria-describedby') ?? '';
    assert.ok(shown!.id && described.split(' ').includes(shown!.id), 'the button names its reason for a screen reader');
    server.calls.length = 0;
    await click(launchButton());
    assert.equal(server.to('POST /api/recipes/launch').length, 0, 'nothing sent');
    // Choosing a ready one lets it go again.
    await click(pills().find((p) => text(p) === 'OpenCode'));
    await click([...detail().querySelectorAll('[role=menuitemradio]')].find((b) => text(b) === 'Claude Code'));
    assert.equal(launchButton().disabled, false);
  } finally { await act(async () => { render(null, box); }); }
});

test('Recetas: no assistant ready at all → «Lanzar» waits and says so', async () => {
  try {
    await open(stateOf({ lang: 'es', ready: [], blocked: true }));
    const shown = [...detail().querySelectorAll<HTMLElement>('[role=status]')].find((n) => text(n) === tr('runOptions.none'));
    assert.ok(shown, 'the reason is on screen');
    assert.equal(launchButton().disabled, true);
    assert.ok((launchButton().getAttribute('aria-describedby') ?? '').split(' ').includes(shown!.id));
  } finally { await act(async () => { render(null, box); }); }
});

test('Recetas: «Dónde» for OpenCode too, a new worktree asked for; a repository not trusted says why, with the Git panel', async () => {
  const { toast } = await import('../web/src/toast.ts');
  server.routes['GET /api/projects/p1/placement'] = { busyBy: null, existing: [], git: true };
  try {
    await open();
    await click(pills().find((p) => text(p) === 'Claude Code'));
    await click([...detail().querySelectorAll('[role=menuitemradio]')].find((b) => text(b) === 'OpenCode'));
    await click(pills().find((p) => text(p) === tr('recipes.whereMain')));
    await click([...detail().querySelectorAll('[role=menuitemradio]')].find((b) => text(b) === tr('recipes.whereNew')));
    server.calls.length = 0;
    await click(launchButton());
    const body = server.to('POST /api/recipes/launch').at(-1)?.body as Record<string, unknown>;
    assert.equal(body.assistant, 'opencode');
    assert.match(String(body.worktree), /^[a-z0-9][a-z0-9-]*$/);
    server.routes['POST /api/recipes/launch'] = () => failure(409, 'repo-untrusted');
    await click(launchButton());
    assert.equal(toast.value?.text, tr('launch.wtRepoUntrusted'));
    assert.deepEqual(toast.value?.actions?.map((a) => a.label), [tr('launch.wtOpenGit')]);
  } finally {
    server.routes['GET /api/projects/p1/placement'] = { busyBy: null, existing: [], git: false };
    server.routes['POST /api/recipes/launch'] = { sessionId: 'new-1' };
    await act(async () => { render(null, box); });
  }
});
