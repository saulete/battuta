import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, RecipeView, StartupView } from '../src/shared/api.ts';

/**
 * Claude Code not set up, OpenCode on with its free models (as seen on a server): every place
 * that starts a session starts it with OpenCode, its free models in the menu, never Claude Code's.
 */
const st: StartupView = {
  code: 'no-credentials', ready: false, block: true, warnings: [],
  engine: { source: 'path', path: '/bin/claude', version: '2.1.320', reference: '2.1.316', forced: false, needsShell: false },
  auth: { known: true, kind: 'none', method: 'none', provider: null }, claudeAuth: 'account', claudeKey: false,
  provider: null, server: true, secretsEnvOnly: false, terminal: true, limit: null,
};
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/providers': { providers: [], presets: [] },
  'GET /api/assistants/opencode/models': { list: { at: Date.now(), models: [{ value: 'opencode/big-pickle', name: 'Big Pickle' }] } },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
  'POST /api/sessions': { id: 'new-1' },
  'POST /api/recipes/launch': { sessionId: 'new-2' },
});
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { loadModelSettings } = await import('../web/src/models.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const { Recipes } = await import('../web/src/screens/Recipes.tsx');
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
/** The pills of the recipe form (Recetas keeps its own controls). */
const pills = () => [...box.querySelectorAll<HTMLElement>('.pill')];
const rounds = async (n = 6) => { for (let i = 0; i < n; i++) await act(async () => { await settle(); }); };
const click = async (el: Element) => { await act(async () => { (el as HTMLElement).click(); }); await rounds(3); };
const project: ProjectView = { id: 'p1', path: '/w/demo', name: 'demo', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 1 };
const opencodeOnly = () => stateOf({
  lang: 'es', capabilities: { openLocal: false, server: true }, startup: st, prepare: false, ready: ['opencode'], blocked: false,
  opencode: { on: true, allowed: true, why: 'allowed', freeModels: true, canTry: true, ready: true },
});
for (const where of ['Nueva sesión', 'the project\'s box'] as const) {
  test(`${where}: OpenCode chosen, its free models in the menu, and the session starts with OpenCode untouched`, async () => {
    appState.value = opencodeOnly();
    await loadModelSettings();
    await act(async () => { render(null, box); });
    await act(async () => {
      render(h(Composer, where === 'Nueva sesión'
        ? { mode: 'launch', project, onProjectChange: () => {} }
        : { mode: 'launch', project, fixedProject: true }), box);
    });
    await rounds();
    // Only OpenCode ready: no selector (as Ajustes), the box is OpenCode's.
    assert.equal(box.querySelector('.bt-engine-btn'), null, 'no engine selector with only OpenCode ready');
    const modelBtn = box.querySelector<HTMLElement>('.bt-model-btn')!;
    assert.doesNotMatch(text(modelBtn), /claude\//i, 'no Claude model');
    assert.ok(text(modelBtn).includes(tr('modelMenu.opencodeDefault', { assistant: 'OpenCode' })), 'the model is OpenCode\'s choice');
    await click(modelBtn);
    const items = [...box.querySelectorAll<HTMLElement>('.model-item')].map((b) => text(b));
    assert.ok(items.some((i) => i.includes(tr('modelMenu.opencodeFreeAny', { assistant: 'OpenCode' }))), items.join(' | '));
    assert.ok(items.some((i) => i.includes('Big Pickle')), 'the free models\' names');
    assert.ok(!items.some((i) => i.startsWith('claude/') || /Claude/.test(i)), 'no Claude models');
    await click(modelBtn);
    const area = box.querySelector('textarea')!;
    await act(async () => { area.value = 'hola'; area.dispatchEvent(new Event('input', { bubbles: true })); });
    server.calls.length = 0;
    await click(box.querySelector<HTMLElement>('.bt-create-btn')!);
    const body = server.to('POST /api/sessions').at(-1)?.body as Record<string, unknown>;
    assert.equal(body.assistant, 'opencode');
    assert.equal(body.model, undefined, 'OpenCode picks one of its free models');
  });
}

const recipe: RecipeView = {
  layer: 'user-local', layerKind: 'library', name: 'informe', title: 'Informe', description: 'Un informe.', invocation: '/battuta:informe',
  writable: true, enabled: true, hint: false, modelMayUse: false, fields: [], needsFiles: false, problems: [], canLaunch: true,
};

test('Recetas: «Lanzar» from its detail, with nothing changed and from its form, starts with OpenCode and no model of Claude Code\'s', async () => {
  appState.value = opencodeOnly();
  projects.value = [project];
  recipesView.value = { recipes: [recipe], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } };
  server.routes['GET /api/recipes'] = recipesView.value;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(Recipes, {}), box); });
  await rounds();
  // The row only chooses; «Lanzar» is its detail's main action.
  await click(box.querySelector('.rc-item')!);
  const launch = () => box.querySelector<HTMLButtonElement>('.ds-canvas-bar .ds-btn--primary')!;
  // «▶ Lanzar» opens its form in the canvas; the same button, with the form open, sends it.
  await click(launch());
  assert.equal(server.to('POST /api/recipes/launch').length, 0, 'opening the form sends nothing');
  server.calls.length = 0;
  await click(launch());
  const one = server.to('POST /api/recipes/launch').at(-1)?.body as Record<string, unknown>;
  assert.equal(one.assistant, 'opencode', 'one click on its detail');
  assert.equal(one.model, undefined);
  assert.ok(pills().some((p) => text(p).includes(tr('modelMenu.opencodeDefault', { assistant: 'OpenCode' }))), 'the form starts with OpenCode, its model chosen by it');
  server.calls.length = 0;
  await click(launch());
  const form = server.to('POST /api/recipes/launch').at(-1)?.body as Record<string, unknown>;
  assert.equal(form.assistant, 'opencode', 'from the form');
  assert.equal(form.model, undefined);
  await act(async () => { render(null, box); });
  recipesView.value = null;
});

test('a routine proposed while only OpenCode is ready: its card starts with OpenCode and creates it with no model of Claude Code\'s', async () => {
  const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
  const { routinesView } = await import('../web/src/routines.ts');
  appState.value = opencodeOnly();
  const draft = { name: 'Informe', kind: 'ai' as const, schedule: '0 9 * * 1-5', prompt: 'Resume lo de ayer' };
  routinesView.value = { routines: [], scheduled: [], attention: [], proposals: [{ id: 'p1', sessionId: 's1', projectPath: '/w/demo', draft, createdAt: 1 }] };
  server.routes['POST /api/routines/proposals/p1/accept'] = { id: 'r1' };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'p1', routine: draft, status: 'waiting' } }), box); });
  await rounds();
  server.calls.length = 0;
  await click([...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('routines.proposal.create'))!);
  const body = server.to('POST /api/routines/proposals/p1/accept').at(-1)?.body as Record<string, unknown>;
  assert.equal(body.assistant, 'opencode');
  assert.ok(body.model === undefined || body.model === null, `no model: ${String(body.model)}`);
  await act(async () => { render(null, box); });
  routinesView.value = { routines: [], scheduled: [], attention: [], proposals: [] };
});

test('a change to a routine saved without an assistant, while only OpenCode is ready: its card keeps Claude Code, never moves it to OpenCode', async () => {
  const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
  const { routinesView } = await import('../web/src/routines.ts');
  appState.value = opencodeOnly();
  // Saved by a Battuta from before the field: no `assistant`, so Claude Code's.
  const old = { id: 'r0', name: 'Informe', projectPath: '/w/demo', kind: 'ai' as const, prompt: 'Resume lo de ayer', schedule: '0 9 * * 1-5', missed: 'once' as const, notify: 'files' as const, paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
  const draft = { name: 'Informe', kind: 'ai' as const, schedule: '0 8 * * 1-5', prompt: 'Resume lo de ayer', replaces: 'r0' };
  routinesView.value = { routines: [old], scheduled: [], attention: [], proposals: [{ id: 'p2', sessionId: 's1', projectPath: '/w/demo', draft, createdAt: 1 }] };
  server.routes['POST /api/routines/proposals/p2/accept'] = { id: 'r0' };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'p2', routine: draft, status: 'waiting' } }), box); });
  await rounds();
  server.calls.length = 0;
  // Its model and permissions say Claude Code, as the routine runs.
  assert.match(text(box), /Claude Code/);
  const apply = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => /^Aplicar/.test(text(b)));
  assert.ok(apply, '«Aplicar lo que falta»');
  await click(apply);
  const body = server.to('POST /api/routines/proposals/p2/accept').at(-1)?.body as Record<string, unknown> | undefined;
  assert.ok(body, 'the change was sent');
  assert.ok(body.assistant === 'claude-code' || body.assistant === undefined || body.assistant === null, `Claude Code or none, never OpenCode: ${String(body.assistant)}`);
  await act(async () => { render(null, box); });
  routinesView.value = { routines: [], scheduled: [], attention: [], proposals: [] };
});
