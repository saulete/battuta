import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { MODULES } from '../src/shared/modules.ts';
import type { ProjectView } from '../src/shared/api.ts';

/**
 * What a person who does not program sees (the Oficina filter): what needs git, worktrees or a
 * terminal leaves with its module, never by the profile's name; what is said in words keeps its
 * meaning (tokens, cost, the 5-hour limit, coordination stay). Drawn in jsdom; made-up data only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer(EMPTY_STATE_ROUTES);
const { appState, t } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { catalog } = await import('../web/src/catalog.ts');
const { shownPlace } = await import('../web/src/place.ts');
const { shownModel, shownModelText } = await import('../web/src/model-names.ts');
const { toolTag } = await import('../web/src/tool-tag.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { Composer } = await import('../web/src/components/composer/Composer.tsx');
const tr = () => t.value;
const built = MODULES.map((m) => m.id);
const OFFICE_OFF = ['terminal', 'vcs', 'worktrees'];
const use = (off: string[], lang: 'es' | 'en' = 'es') => {
  appState.value = stateOf({ lang, modules: { profile: off.length ? 'office' : 'development', on: built.filter((m) => !off.includes(m)), pending: false } as never });
};
const box = document.createElement('div');
document.body.append(box);
async function draw(node: Parameters<typeof render>[0]) {
  await act(async () => { render(node, box); });
  for (let i = 0; i < 5; i++) await act(async () => { await settle(); });
}
afterEach(async () => { await act(async () => { render(null, box); }); });

const shop: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: Date.now() };

test('«main» is said only where there is a choice of place: with Worktrees on', () => {
  const s = summaryOf({ id: 'a', cwd: '/w/tienda', projectPath: '/w/tienda' });
  const wt = summaryOf({ id: 'b', cwd: '/w/tienda/.claude/worktrees/arreglo', projectPath: '/w/tienda' });
  use(OFFICE_OFF);
  assert.equal(shownPlace(s), '', 'no «main» without worktrees, nor without git');
  assert.equal(shownPlace(wt), 'worktree-arreglo', 'a worktree still says which');
  use([]);
  assert.equal(shownPlace(s), 'main');
});

test('the model is named as people know it, its provider in a lower voice, the default saying which it is today', () => {
  use(OFFICE_OFF);
  catalog.value = { models: [
    { value: 'default', displayName: 'Default', description: 'Opus 5.5 · Best for everyday work', efforts: [] },
    { value: 'claude-opus-5-5', displayName: 'Opus 5.5', description: '', efforts: [] },
    { value: 'claude-fable-5-2', displayName: 'Fable 5.2', description: '', efforts: [] },
  ], account: null } as never;
  assert.deepEqual(shownModel(null), { provider: 'Claude', name: 'Opus 5.5', isDefault: true });
  assert.equal(shownModelText(null), 'Por defecto (Claude · Opus 5.5)');
  assert.equal(shownModelText('claude/fable-5.2'), 'Claude · Fable 5.2');
  // The default changes with the catalog: the name follows it.
  catalog.value = { models: [{ value: 'default', displayName: 'Default', description: 'Fable 5.2 · New', efforts: [] }], account: null } as never;
  assert.equal(shownModelText(null), 'Por defecto (Claude · Fable 5.2)');
  // No catalog yet: no empty brackets.
  catalog.value = { models: [], account: null } as never;
  assert.equal(shownModelText(null), 'Por defecto (Claude)');
  // What a turn says it ran with, outside the catalog: still readable.
  assert.equal(shownModelText(null, 'claude-sonnet-4-5-20250929'), 'Claude · Sonnet 4.5');
  use(OFFICE_OFF, 'en');
  assert.equal(shownModelText(null), 'Default (Claude)');
});

test('permissions say what they do; the dangerous one keeps its warning', () => {
  use(OFFICE_OFF);
  assert.equal(tr()('modes.default'), 'Pregunta antes');
  assert.equal(tr()('modes.plan'), 'Solo planifica');
  assert.equal(tr()('modes.bypassPermissions'), 'Saltarse los permisos');
});

test('a change in the chat is said in the past: Cambió, Creó, Borró', () => {
  use(OFFICE_OFF);
  const edit = (oldText: string | null) => ({ kind: 'tool' as const, id: 't', name: 'Edit', input: {}, running: false, toolCall: { kind: 'edit' as const, title: 'Edit', content: [{ type: 'diff' as const, path: '/w/a.md', oldText, newText: 'x' }] } });
  assert.equal(toolTag(edit('y')), 'Cambió');
  assert.equal(toolTag(edit(null)), 'Creó');
  assert.equal(toolTag({ name: 'Delete', toolCall: { kind: 'delete', title: 'Delete' } }), 'Borró');
  assert.equal(toolTag({ name: 'Bash', toolCall: { kind: 'execute', title: 'Bash' } }), 'Bash', 'other tools keep their name');
});

test('the launch card offers «Que responda a otra sesión» as a quiet link, never «Responde a: nadie», in both profiles', async () => {
  for (const off of [OFFICE_OFF, []]) {
    use(off);
    projects.value = [shop];
    sessions.value = [summaryOf({ id: 'boss', name: 'coordina', cwd: '/w/tienda', projectPath: '/w/tienda' })];
    await draw(h(Composer, { mode: 'launch', project: shop }));
    assert.ok(!text(box).includes('Responde a: nadie'));
    const link = [...box.querySelectorAll('button')].find((b) => text(b).includes('Que responda a otra sesión'))!;
    assert.ok(link, 'the link is there');
    await act(async () => { link.click(); });
    for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
    const pick = [...box.querySelectorAll('[role="menuitemradio"]')].find((b) => text(b).includes('coordina'))!;
    assert.ok(pick, 'it opens the choice');
    await act(async () => { (pick as HTMLElement).click(); });
    for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
    assert.ok(text(box).includes('coordina'), 'the chosen one shows by its name');
    const x = [...box.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.getAttribute('aria-label') === 'Que deje de responder a coordina',
    )!;
    assert.ok(x, 'with an × to take it away');
    await act(async () => { x.click(); });
    assert.ok([...box.querySelectorAll('button')].some((b) => text(b).includes('Que responda a otra sesión')), 'back to the link');
  }
});

test('empty screens say what comes there and how', () => {
  use(OFFICE_OFF);
  const want: Record<string, RegExp> = {
    'inbox.turnEmpty': /Nada pendiente/,
    'sessions.room.empty': /sigue aunque cierres la ventana/,
    'screen.projectsEmpty': /Battuta no mueve nada de sitio/,
    'projects.none': /Escribe arriba lo que necesitas/,
    'routines.whatIs': /trabajo que se hace solo a la hora que digas/,
    'library.emptyUser': /instrucciones que escribes una vez/,
    'usage.none': /Sale en cuanto una sesión responde/,
    'search.hint': /conversaciones, documentos y ficheros/,
    'files.empty': /Word, Excel y PDF se ven aquí mismo/,
  };
  for (const [k, re] of Object.entries(want)) assert.match(tr()(k as never), re, k);
  use(OFFICE_OFF, 'en');
  for (const k of Object.keys(want)) assert.notEqual(tr()(k as never), k, `${k} in English too`);
});

test('model names hold up: a sentence as the default, a compatible provider, a family prefix, a date', () => {
  use(OFFICE_OFF);
  catalog.value = { models: [{ value: 'default', displayName: 'Default', description: 'Use the default model (currently Sonnet 5) · $3/$15', efforts: [] }], account: null } as never;
  assert.equal(shownModelText(null), 'Por defecto (Claude · Sonnet 5)', 'the family and version, never the sentence');
  catalog.value = { models: [{ value: 'default', displayName: 'Default', description: 'The recommended one', efforts: [] }], account: null } as never;
  assert.equal(shownModelText(null), 'Por defecto (Claude)', 'nothing named: nothing guessed');
  assert.equal(shownModelText(null, 'glm-5.1', 'ollama'), 'ollama · glm-5.1', 'what a compatible provider runs is never said as Claude');
  assert.equal(shownModelText(null, 'opencode/big-pickle', 'opencode'), 'OpenCode · big-pickle', 'a reference it says is split once');
  assert.equal(shownModelText(null, 'openrouter/qwen/qwen3', 'opencode'), 'openrouter · qwen/qwen3');
  assert.equal(shownModelText(null, 'glm-5.1', ''), 'Claude · Glm 5.1', 'no provider: Claude, never an empty name');
  assert.equal(shownModelText('claude/claude-3-5-sonnet-20241022'), 'Claude · 3.5 Sonnet');
  catalog.value = { models: [], account: null } as never;
  assert.equal(shownModelText('claude/claude-fable-5-2'), 'Claude · Fable 5.2');
});

test('a change while it happens, or one that failed, is not said as done', () => {
  use(OFFICE_OFF);
  const edit = { name: 'Edit', toolCall: { kind: 'edit' as const, title: 'Edit', content: [{ type: 'diff' as const, path: '/w/a.md', oldText: 'y', newText: 'x' }] } };
  assert.equal(toolTag({ ...edit, running: true }), 'Cambiando…');
  assert.equal(toolTag({ ...edit, result: { isError: true } }), 'No cambió');
});

test('Rutinas with no cloud routines: the cloud is a line at the end, which stays while it updates', async () => {
  const { Routines } = await import('../web/src/screens/routines/index.ts');
  use(OFFICE_OFF);
  await draw(h(Routines, {}));
  const head = box.querySelector('.ds-col-head');
  assert.ok(head, 'the head at the top');
  assert.ok(!text(head).includes(tr()('cloud.refresh')), 'no cloud entry at the top, in «···» or out of it');
  const foot = box.querySelector('.rt-cloud-foot')!;
  assert.ok(foot, 'the line at the end');
  assert.ok(text(foot).includes(tr()('cloud.footer')));
});

test('Claude Code\'s own name for a mode is said only for Claude Code', async () => {
  const { ModeMenu } = await import('../web/src/components/ModelPicker.tsx');
  use(OFFICE_OFF);
  const props = { mode: 'plan' as const, choice: null, effort: null, ultracode: false, onMode: () => {}, onEffort: () => {}, onUltracode: () => {} };
  await draw(h(ModeMenu, { ...props, assistant: 'claude-code' } as never));
  assert.ok(text(box).includes('En Claude Code: plan mode'));
  await draw(h(ModeMenu, { ...props, assistant: 'opencode' } as never));
  assert.ok(!text(box).includes('En Claude Code'));
});
