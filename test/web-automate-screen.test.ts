import { readFileSync } from 'node:fs';
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { button, fakeServer, failure, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { CloudRunPage, CloudRunView, FlowRoutineView, LibraryLayerView, ProjectView, RecipeView, RoutineView, RunView, SkillProposalView } from '../src/shared/api.ts';

/**
 * Unified AutomateScreen (`#/recipes`, `#/routines`, `#/library`, `#/routines/n-<id>/runs/<runId>`):
 * shared header («Automatizar» and its tabs, no «Crear con el asistente»), module-filtered tabs,
 * real mounted Recetas / Rutinas (incl. calendar) / Skills content, and CloudRun delegation.
 */
mock.timers.enable({ apis: ['setInterval'] });

const project: ProjectView = {
  id: 'p1',
  path: '/w/tienda',
  name: 'tienda',
  exists: true,
  hidden: false,
  starred: false,
  worktrees: [],
  transcripts: 1,
  lastActivity: Date.now(),
};

const recipe: RecipeView = {
  layer: 'user-local',
  layerKind: 'library',
  name: 'resumen-ventas',
  title: 'Resumen de ventas',
  description: 'Resume las ventas del día',
  invocation: '/battuta:resumen-ventas',
  writable: true,
  enabled: true,
  hint: false,
  modelMayUse: true,
  fields: [],
  needsFiles: false,
  problems: [],
  canLaunch: true,
};

const routine: RoutineView = {
  id: 'r1',
  name: 'informe-diario',
  projectPath: '/w/tienda',
  kind: 'ai',
  schedule: '0 9 * * *',
  missed: 'once',
  notify: 'problems',
  paused: false,
  createdAt: 1,
  lastCheck: 1,
  next: Date.now() + 3_600_000,
  runs: [],
};

const bridge = {
  state: 'ok' as const,
  claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false },
};

const libraryLayer: LibraryLayerView = {
  id: 'user-local',
  kind: 'library',
  writable: true,
  folder: '/lib/user-local',
  pieces: [
    {
      kind: 'skill',
      name: 'redactor-claro',
      description: 'Redacta con claridad',
      enabled: true,
      recipe: false,
      modelMayUse: true,
      problems: [],
      invocation: '/battuta:redactor-claro',
      sameNameIn: [],
    },
  ],
};

const cloudRun: CloudRunView = {
  id: 'run_42',
  title: 'Ejecución de lunes',
  status: 'completed',
  at: Date.now() - 3_600_000,
  url: 'https://claude.ai/code/session_42',
  summary: 'Informe generado correctamente.',
  durationMs: 45_000,
  branch: 'claude/lunes',
  link: null,
};

const cloudRunPage: CloudRunPage = {
  routineId: 'trig_1',
  routineName: 'informe-nube',
  readAt: Date.now() - 120_000,
  run: cloudRun,
};

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/projects': [project],
  'GET /api/recipes': { recipes: [recipe], proposals: [], bridge },
  'GET /api/routines': { routines: [routine], scheduled: [], proposals: [], attention: [] },
  'GET /api/library': { layers: [libraryLayer], proposals: [], bridge },
  'GET /api/calendar': { items: [], sources: [], range: { from: 0, to: 1 } },
  'GET /api/cloud-routines/trig_1/runs/run_42': cloudRunPage,
});

const { appState, route, routeId, routeRest, routeQuery, t } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { libraryView } = await import('../web/src/library.ts');
const { editInSession } = await import('../web/src/automation.ts');
const { toast } = await import('../web/src/toast.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { AutomateScreen } = await import('../web/src/screens/AutomateScreen.tsx');

const box = document.createElement('div');
document.body.append(box);

const ALL_MODULES = ['sessions', 'yourTurn', 'projects', 'recipes', 'routines', 'library', 'calendar', 'deliverables', 'search', 'usage'];

async function flush() {
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
}

async function navigate(hash: string) {
  location.hash = hash;
  await act(async () => {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  });
  await flush();
}

async function mountScreen(initialTab: 'recipes' | 'routines' | 'skills' | 'flows', on: string[] = ALL_MODULES, hash?: string) {
  appState.value = stateOf({ lang: 'es', modules: { profile: 'custom', start: 'office', on, ask: false } });
  projects.value = [project];
  recipesView.value = { recipes: [recipe], proposals: [], bridge };
  routinesView.value = { routines: [routine], scheduled: [], proposals: [], attention: [] };
  libraryView.value = { layers: [libraryLayer], proposals: [], bridge };
  if (hash) await navigate(hash);
  await act(async () => {
    render(h(AutomateScreen, { initialTab }), box);
  });
  await flush();
}

const tabs = () => [...box.querySelectorAll<HTMLButtonElement>('[role="tablist"] [role="tab"]')];
const tabLabels = () => tabs().map((el) => text(el));
const activeTabLabel = () => text(tabs().find((el) => el.getAttribute('aria-selected') === 'true'));

afterEach(async () => {
  await act(async () => { render(null, box); });
  location.hash = '';
  route.value = 'your-turn';
  routeId.value = null;
  routeRest.value = '';
  routeQuery.value = new URLSearchParams();
  projects.value = [];
  recipesView.value = null;
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  libraryView.value = null;
  server.calls.length = 0;
});

test('AutomateScreen renders shared header, tabs filtered by isOn, and no nested buttons', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes');
  assert.equal(text(box.querySelector('h1')), t.value('rail.automate'));
  assert.deepEqual(tabLabels(), ['Rutinas', 'Flujos', 'Recetas', 'Skills']);
  assert.equal(activeTabLabel(), 'Recetas');
  assert.equal(box.querySelectorAll('button button').length, 0, 'no nested buttons');

  await mountScreen('recipes', ALL_MODULES.filter((m) => m !== 'recipes'));
  assert.deepEqual(tabLabels(), ['Rutinas', 'Flujos', 'Skills'], 'Recetas omitted when recipes module is off');
  assert.equal(activeTabLabel(), 'Rutinas', 'falls back to first enabled tab');

  await mountScreen('routines', ALL_MODULES.filter((m) => m !== 'routines'));
  assert.deepEqual(tabLabels(), ['Recetas', 'Skills'], 'Rutinas and Flujos omitted when routines module is off');

  await mountScreen('skills', ALL_MODULES.filter((m) => m !== 'library'));
  assert.deepEqual(tabLabels(), ['Rutinas', 'Flujos', 'Recetas'], 'Skills omitted when library module is off');
});

test('Routes #/recipes, #/routines, #/flows, #/library open matching tabs and switching tabs updates hash', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes');
  assert.equal(activeTabLabel(), 'Recetas');
  assert.match(text(box), /Resumen de ventas/);

  await navigate('#/routines');
  assert.equal(activeTabLabel(), 'Rutinas');
  assert.match(text(box), /informe-diario/);

  await navigate('#/flows');
  assert.equal(activeTabLabel(), 'Flujos');

  await navigate('#/library');
  assert.equal(activeTabLabel(), 'Skills');
  assert.match(text(box), /redactor-claro/);

  await act(async () => {
    tabs().find((el) => text(el) === 'Flujos')!.click();
  });
  await flush();
  assert.equal(location.hash, '#/flows');

  await act(async () => {
    tabs().find((el) => text(el) === 'Recetas')!.click();
  });
  await flush();
  assert.equal(location.hash, '#/recipes');

  await act(async () => {
    tabs().find((el) => text(el) === 'Rutinas')!.click();
  });
  await flush();
  assert.equal(location.hash, '#/routines');

  await act(async () => {
    tabs().find((el) => text(el) === 'Skills')!.click();
  });
  await flush();
  assert.equal(location.hash, '#/library');
});

test('#/routines/calendar keeps Rutinas active and mounts RoutinesCalendar', async () => {
  await mountScreen('routines', ALL_MODULES, '#/routines/calendar');
  assert.equal(activeTabLabel(), 'Rutinas');
  assert.ok(box.querySelector('.cal'), 'RoutinesCalendar is rendered');
});

test('#/routines/n-<id>/runs/<runId> renders CloudRun cleanly', async () => {
  await mountScreen('routines', ALL_MODULES, '#/routines/n-trig_1/runs/run_42');
  assert.ok(box.querySelector('.cloud-run'), 'CloudRun view is mounted');
  assert.equal(text(box.querySelector('.session-name')), 'Ejecución de lunes');
  assert.equal(text(box.querySelector('.cloud-run-summary')), 'Informe generado correctamente.');
  await act(async () => {
    button(box, t.value('cloudRun.back')).click();
  });
  assert.equal(location.hash, '#/routines/n-trig_1');
});

test('no «Crear con el asistente» in any tab nor in the home: each tab has its own «✦ Nueva …»', async () => {
  for (const hash of ['#/recipes', '#/routines', '#/library'] as const) {
    await mountScreen('recipes', ALL_MODULES, hash);
    const words = [...box.querySelectorAll('button')].map((b) => text(b));
    assert.ok(!words.some((w) => /Crear con el asistente|Abrir Asistente/.test(w)), `${hash}: ${words.join(' | ')}`);
    assert.ok(box.querySelector('.ds-md-detail .ah-home'), `${hash}: nothing chosen, Automatizar's home`);
  }
});

test('Keyboard navigation moves between tabs and all-modules-off renders notice', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes');
  const firstTab = tabs()[0]!;
  await act(async () => {
    firstTab.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  });
  await flush();
  assert.equal(location.hash, '#/flows');
  assert.equal(activeTabLabel(), 'Flujos');

  await mountScreen('recipes', ['sessions', 'yourTurn', 'projects'], '#/recipes');
  assert.equal(tabs().length, 0);
  assert.match(text(box), new RegExp(t.value('builder.automate.off')));
});

test('the tab panel is labelled by a tab that exists, which says it controls it', async () => {
  for (const [hash, label] of [['#/recipes', 'Recetas'], ['#/routines', 'Rutinas'], ['#/flows', 'Flujos'], ['#/library', 'Skills']] as const) {
    await mountScreen('recipes', ALL_MODULES, hash);
    const panel = box.querySelector('[role="tabpanel"]')!;
    const by = panel.getAttribute('aria-labelledby')!;
    const tab = box.querySelector(`[id="${by}"]`);
    assert.ok(tab, `${label}: the tab ${by} is drawn`);
    assert.equal(tab!.getAttribute('role'), 'tab');
    assert.equal(text(tab), label);
    assert.equal(tab!.getAttribute('aria-controls'), panel.id, 'and points back at the panel');
  }
});

test('changing tab with the arrows keeps the focus on the tab, in the new column', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes');
  const routines = box.querySelector<HTMLButtonElement>('#bt-automate-tab-routines')!;
  routines.focus();
  routines.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }));
  await until(async () => { await flush(); return document.activeElement?.id === 'bt-automate-tab-flows'; }, 'the focus on «Flujos»');
  assert.equal(document.activeElement?.getAttribute('aria-selected'), 'true');
});

test('no big header: «Automatizar» and the tabs at the top of the list column', async () => {
  for (const hash of ['#/recipes', '#/routines', '#/library'] as const) {
    await mountScreen('recipes', ALL_MODULES, hash);
    assert.equal(box.querySelector('.bt-automate-head'), null, `${hash}: no header across the screen`);
    assert.equal(box.querySelector('.bt-automate-subtitle'), null, 'nor its subtitle');
    const head = box.querySelector('.ds-col-head')!;
    assert.ok(head, `${hash}: the column's head`);
    assert.equal(text(head.querySelector('h1.ds-col-title')), t.value('rail.automate'), 'one heading, Automatizar');
    assert.deepEqual([...head.querySelectorAll('.ds-col-views [role="tab"]')].map((x) => text(x)), ['Rutinas', 'Flujos', 'Recetas', 'Skills'], 'the tabs, underlined, in the column');
    assert.equal(box.querySelectorAll('h1').length, 1, 'a single h1');
  }
});

test('loading Recetas and Skills draw no title of their own; TokenColumns tooltips may overflow', async () => {
  const automateCss = readFileSync(new URL('../web/src/screens/automate-screen.css', import.meta.url), 'utf8');
  assert.doesNotMatch(automateCss, /\.screen-title/, 'no title to hide any more');

  const searchUsageCss = readFileSync(new URL('../web/src/screens/search-usage.css', import.meta.url), 'utf8');
  assert.match(searchUsageCss, /\.bt-usage-page \.us-days\s*\{[^}]*overflow:\s*visible;/);

  // Loading/null-view state: neither Recipes nor Library draws a title of its own.
  appState.value = stateOf({ lang: 'es', modules: { profile: 'custom', start: 'office', on: ALL_MODULES, ask: false } });
  recipesView.value = null;
  libraryView.value = null;
  server.routes['GET /api/recipes'] = () => new Promise(() => {});
  server.routes['GET /api/library'] = () => new Promise(() => {});
  await navigate('#/recipes');
  await act(async () => {
    render(h(AutomateScreen, { initialTab: 'recipes' }), box);
  });
  assert.ok(box.querySelector('.bt-automate-body .rc-screen[aria-busy="true"]'), 'Recetas, loading');
  assert.deepEqual([...box.querySelectorAll('h1')].map((el) => text(el)), [t.value('rail.automate')], 'and no title of its own');
  await navigate('#/library');
  assert.ok(box.querySelector('.bt-automate-body .lb-screen[aria-busy="true"]'), 'Skills, loading');
  assert.deepEqual([...box.querySelectorAll('h1')].map((el) => text(el)), [t.value('rail.automate')], 'and no title of its own');
  server.routes['GET /api/recipes'] = { recipes: [recipe], proposals: [], bridge };
  server.routes['GET /api/library'] = { layers: [libraryLayer], proposals: [], bridge };
});

const h1s = () => [...box.querySelectorAll('h1')].map((el) => text(el));

test('Automatizar has a single h1', async () => {
  await mountScreen('routines', ALL_MODULES, '#/routines');
  assert.deepEqual(h1s(), [t.value('rail.automate')], 'Rutinas');
  await navigate('#/routines/new');
  assert.ok(box.querySelector('.an-page'), 'Nueva rutina is open');
  assert.deepEqual(h1s(), [t.value('rail.automate')], 'Nueva rutina');
  await navigate('#/routines/new?tab=edit');
  assert.ok(box.querySelector('.rn-page'), 'the routine by hand is open');
  await navigate('#/recipes');
  assert.ok(box.querySelector('.rc-screen'), 'Recetas is open');
  assert.deepEqual(h1s(), [t.value('rail.automate')], 'Recetas');
  await navigate('#/recipes/_new');
  assert.ok(box.querySelector('.an-page'), 'the new recipe canvas is open');
  assert.deepEqual(h1s(), [t.value('rail.automate')], 'Nueva receta');
  await navigate('#/recipes/_new?tab=edit');
  assert.ok(box.querySelector('.re-page'), 'the recipe editor is open');
  await navigate('#/library');
  assert.ok(box.querySelector('.lb-screen'), 'Skills is open');
  assert.deepEqual(h1s(), [t.value('rail.automate')], 'Skills');
  await navigate('#/library/_new');
  assert.ok(box.querySelector('.an-page'), 'the new skill canvas is open');
  assert.deepEqual(h1s(), [t.value('rail.automate')], 'Nueva skill');
  await navigate('#/library/_new?tab=edit');
  assert.ok(box.querySelector('.re-page'), 'the skill editor is open');
  assert.deepEqual(h1s(), [t.value('rail.automate')], 'Escribir una skill');
});

/** Skills with these layers (the fake server sends them, as the page reads them again). */
async function mountLibrary(layers: LibraryLayerView[], hash = '#/library') {
  server.routes['GET /api/library'] = { layers, proposals: [], bridge };
  try {
    await mountScreen('skills', ALL_MODULES, hash);
    libraryView.value = { layers, proposals: [], bridge };
    await flush();
  } finally {
    server.routes['GET /api/library'] = { layers: [libraryLayer], proposals: [], bridge };
  }
}
const skill = (name: string, extra: Partial<LibraryLayerView['pieces'][number]> = {}) => ({ ...libraryLayer.pieces[0]!, name, invocation: `/${name}`, ...extra });

test('Skills\' head: «···» beside the title (by hand, then Exportar and Importar); under the tabs, the search and «✦ Nueva skill»', async () => {
  await mountLibrary([libraryLayer]);
  const head = box.querySelector('.ds-col-head')!;
  const actions = head.querySelector('.ds-col-title-row .ds-col-actions')!;
  assert.deepEqual(menuItems(actions), [t.value('library.createByHand'), '—', t.value('library.export'), t.value('library.import')]);
  assert.equal(actions.querySelector('.ds-filter-trigger'), null, 'no project with skills of its own: no Filtros');
  const tools = head.querySelector('.ds-col-tools')!;
  const search = tools.querySelector<HTMLInputElement>('input.ds-col-search')!;
  assert.equal(search.getAttribute('aria-label'), t.value('library.search'));
  const create = button(tools as HTMLElement, t.value('library.new'));
  assert.ok(create.classList.contains('ds-btn--ai'), '«✦ Nueva skill» wears the accent and the ✦');
  assert.equal(tools.firstElementChild, search);
  assert.equal(tools.lastElementChild, create);
  // «✦ Nueva skill» opens the new canvas, with the box to tell the assistant.
  await act(async () => { create.click(); });
  await flush();
  assert.equal(location.hash, '#/library/_new');
  await act(async () => { [...actions.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => text(x) === t.value('library.createByHand'))!.click(); });
  assert.equal(location.hash, '#/library/_new?tab=edit');
});

test('a skill proposal opens its session from the skill', async () => {
  const proposal: SkillProposalView = {
    id: 'sp1', sessionId: 'sess-p', createdAt: 1,
    draft: { name: 'resumir', description: '', instructions: '', replaces: false },
  };
  server.routes['GET /api/library'] = { layers: [libraryLayer], proposals: [proposal], bridge };
  sessions.value = [summaryOf({ id: 'sess-p', name: 'Sesión de la skill', projectPath: project.path })];
  await mountScreen('skills', ALL_MODULES, '#/library');
  libraryView.value = { layers: [libraryLayer], proposals: [proposal], bridge };
  await flush();
  const link = [...box.querySelectorAll<HTMLButtonElement>('.lb-proposal .ds-btn--link')].find((b) => text(b).includes('Sesión de la skill'));
  assert.ok(link, 'the session that proposed it');
  await act(async () => { link.click(); });
  await flush();
  assert.equal(location.hash, '#/session/sess-p?from=library%3Aresumir');
});

test('«Editar» opens the session from the piece it edits', async () => {
  appState.value = stateOf({ lang: 'es', modules: { profile: 'custom', start: 'office', on: ALL_MODULES, ask: false } });
  projects.value = [project];
  server.routes['POST /api/library/pieces/informe/change'] = { sessionId: 'edit-recipe' };
  server.routes['POST /api/routines/r1/change'] = { sessionId: 'edit-routine' };
  server.routes['POST /api/library/pieces/redactor-claro/change'] = { sessionId: 'edit-skill' };
  await editInSession({ kind: 'recipe', name: 'informe' });
  await flush();
  assert.equal(location.hash, '#/session/edit-recipe?from=recipes%3Ainforme');
  await editInSession({ kind: 'routine', id: 'r1', name: 'informe-diario' });
  await flush();
  assert.equal(location.hash, '#/session/edit-routine?from=routines%3Ar-r1');
  await editInSession({ kind: 'skill', name: 'redactor-claro' });
  await flush();
  assert.equal(location.hash, '#/session/edit-skill?from=library%3Aredactor-claro');
});

test('Skills\' groups: Tuyas · Tuyas en Claude Code · Del proyecto X · Incluidas en Battuta, each with its ⓘ; «Solo lectura» at the end; the kit\'s recipes said in Tuyas\' ⓘ', async () => {
  const builtin: LibraryLayerView = { id: 'battuta-kit', kind: 'builtin', writable: false, folder: '', pieces: [skill('kit-tono'), skill('kit-receta', { recipe: true })] };
  const tiendaLayer: LibraryLayerView = { id: 'project:/w/tienda', kind: 'project', writable: false, folder: '/w/tienda/.claude/skills', project: { path: '/w/tienda', name: 'tienda' }, pieces: [skill('desplegar')] };
  const claudeLayer: LibraryLayerView = { id: 'claude-user', kind: 'claude-user', writable: false, folder: '~/.claude/skills', pieces: [skill('propia')] };
  // As the server sends them: Tuya, the kit, the projects, Claude Code's.
  await mountLibrary([libraryLayer, builtin, tiendaLayer, claudeLayer]);
  const list = box.querySelector('.lb-screen .ds-md-list')!;
  const groups = [...list.querySelectorAll('.ds-group-heading')];
  assert.deepEqual(groups.map((g) => text(g.querySelector('h2'))), [
    `${t.value('automate.group.mine')} · 1`,
    `${t.value('automate.group.claudeUser')} · 1`,
    `${t.value('automate.group.project', { name: 'tienda' })} · 1`,
    `${t.value('automate.group.builtin')} · 1`,
  ], 'the order of Recetas; the kit counts what is listed here, not its recipes');
  assert.deepEqual(groups.map((g) => text(g.querySelector('.ds-group-heading-end'))), ['', t.value('library.readOnly'), t.value('library.readOnly'), t.value('library.readOnly')]);
  const mineInfo = groups[0]!.querySelector<HTMLButtonElement>('.ds-infotip-btn')!;
  assert.equal(mineInfo.dataset.tip, `${t.value('library.layer.userHint')} ${t.value('library.kitInRecipesOne')}`, 'the kit\'s recipes are said in Tuyas\' ⓘ');
  assert.equal(groups[3]!.querySelector<HTMLButtonElement>('.ds-infotip-btn')!.dataset.tip, t.value('library.layer.builtinHint'));
  assert.equal(list.querySelector('.lb-in-recipes'), null, 'no line that leads to Recetas any more');
  const seen = list.cloneNode(true) as HTMLElement;
  for (const hidden of seen.querySelectorAll('[hidden]')) hidden.remove();
  assert.ok(!text(seen).includes(t.value('library.layer.userHint')), 'the sentences are behind the ⓘ, not in the list');
  assert.ok(!text(seen).includes('kit-receta'), 'the kit\'s recipe is in Recetas');
  // Each group is a section named by its heading.
  for (const section of list.querySelectorAll('section.lb-group')) {
    const by = section.getAttribute('aria-labelledby');
    assert.ok(by && section.querySelector(`[id="${by}"]`)?.tagName === 'H2');
  }
});

test('Skills\' search narrows the groups, leaves out the empty ones and says when nothing matches', async () => {
  const claudeLayer: LibraryLayerView = { id: 'claude-user', kind: 'claude-user', writable: false, folder: '~/.claude/skills', pieces: [skill('propia')] };
  await mountLibrary([libraryLayer, claudeLayer]);
  const search = box.querySelector<HTMLInputElement>('.ds-col-tools input.ds-col-search')!;
  const headings = () => [...box.querySelectorAll('.lb-screen .ds-md-list .ds-group-heading h2')].map((x) => text(x));
  await typeIn(search, 'propia');
  assert.deepEqual(headings(), [`${t.value('automate.group.claudeUser')} · 1`]);
  await typeIn(search, 'zzz');
  assert.deepEqual(headings(), []);
  assert.match(text(box.querySelector('.ds-md-list')), new RegExp(t.value('library.noMatch', { q: 'zzz' })));
});

test('Skills is a list and a detail; selecting a row shows its actions in the detail', async () => {
  server.routes['GET /api/library/piece'] = { text: '---\nname: redactor-claro\n---\n', etag: 't', editable: true };
  await mountScreen('skills', ALL_MODULES, '#/library');
  const md = box.querySelector('.lb-screen.ds-md')!;
  assert.ok(md, 'a list and a detail');
  const row = [...md.querySelectorAll<HTMLButtonElement>('.ds-md-list .ds-row')].find((r) => text(r).includes('/battuta:redactor-claro'))!;
  assert.ok(row, 'the skill is a row of the list');
  assert.equal(row.querySelectorAll('button').length, 0, 'the row holds no action');
  await act(async () => { row.click(); });
  await flush();
  assert.equal(row.getAttribute('aria-current'), 'true', 'the row is the chosen one');
  assert.equal(md.getAttribute('data-pane'), 'detail', 'a phone shows the detail');
  const head = md.querySelector('.ds-md-detail .ds-canvas-bar')!;
  assert.match(text(head.querySelector('.ds-detail-title')), /redactor-claro/);
  assert.ok(button(head, t.value('automate.canvas.editWithAi')).classList.contains('ds-btn--ai'), '«Editar con IA», in the accent');
  const menu = head.querySelector('.ds-action-menu')!;
  for (const label of [t.value('library.turnOff'), t.value('library.remove')]) assert.ok(button(menu, label), `«${label}» in «···»`);
  await act(async () => { button(md.querySelector('.ds-md-back')!, t.value('automate.backTo', { name: t.value('library.title') })).click(); });
  await flush();
  assert.equal(md.getAttribute('data-pane'), 'list');
});

test('#/library/<name> opens its detail, also on a phone; back lets go of the address', async () => {
  await mountScreen('skills', ALL_MODULES, '#/library/redactor-claro');
  const md = box.querySelector('.lb-screen.ds-md')!;
  assert.equal(md.getAttribute('data-pane'), 'detail');
  assert.match(text(md.querySelector('.ds-md-detail .ds-detail-title')), /redactor-claro/);
  await act(async () => { button(md.querySelector('.ds-md-back')!, t.value('automate.backTo', { name: t.value('library.title') })).click(); });
  await flush();
  assert.equal(location.hash, '#/library');
});

test('Recetas is a list and a detail; selecting a row shows its actions in the detail', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes');
  const md = box.querySelector('.rc-screen.ds-md')!;
  assert.ok(md, 'a list and a detail');
  const row = [...md.querySelectorAll<HTMLButtonElement>('.ds-md-list .ds-row')].find((r) => text(r).includes('Resumen de ventas'))!;
  assert.ok(row, 'the recipe is a row of the list');
  assert.equal(row.querySelectorAll('button').length, 0, 'the row holds no action');
  assert.equal(md.getAttribute('data-pane'), 'list');
  await act(async () => { row.click(); });
  await flush();
  assert.equal(row.getAttribute('aria-current'), 'true', 'the row is the chosen one');
  assert.equal(md.getAttribute('data-pane'), 'detail', 'a phone shows the detail');
  const head = md.querySelector('.ds-md-detail .ds-canvas-bar')!;
  assert.match(text(head.querySelector('.ds-detail-title')), /Resumen de ventas/);
  const launch = md.querySelector<HTMLButtonElement>('.ds-md-detail .rc-form .rc-launch')!;
  assert.match(text(launch), new RegExp(t.value('recipes.launch')), 'the main action, at the end of its form');
  // From Ejecuciones it is one press away too: the bar's button brings the form.
  assert.equal(head.querySelector('.rc-to-form'), null, 'on its form there is one, at the end');
  await act(async () => { location.hash = `${location.hash.split('?')[0]}?tab=runs`; });
  await flush();
  assert.equal(md.querySelector('.rc-form'), null, 'on Ejecuciones');
  await act(async () => { md.querySelector<HTMLButtonElement>('.ds-canvas-bar .rc-to-form')!.click(); });
  await flush();
  assert.ok(md.querySelector('.ds-md-detail .rc-form .rc-launch'), 'back on the form');
  assert.ok(button(head, t.value('automate.canvas.editWithAi')), '«Editar con IA»');
  const menu = head.querySelector('.ds-action-menu')!;
  for (const label of [t.value('recipes.seeLibrary')]) assert.ok(button(menu, label), `«${label}» in «···»`);
  await act(async () => { button(md.querySelector('.ds-md-back')!, t.value('automate.backTo', { name: t.value('recipes.title') })).click(); });
  await flush();
  assert.equal(md.getAttribute('data-pane'), 'list', '«Volver» goes back to the list');
});

/** The recipes of every place, for the head and the groups (the fake server sends them, as the page reads them again). */
async function mountRecipes(list: RecipeView[], proposals: RecipesProposal[] = [], hash = '#/recipes') {
  server.routes['GET /api/recipes'] = { recipes: list, proposals, bridge };
  try {
    await mountScreen('recipes', ALL_MODULES, hash);
    recipesView.value = { recipes: list, proposals, bridge };
    await flush();
  } finally {
    server.routes['GET /api/recipes'] = { recipes: [recipe], proposals: [], bridge };
  }
}
type RecipesProposal = { id: string; sessionId: string; createdAt: number; draft: { name: string; description: string; instructions: string; replaces: boolean } };
const recipeOf = (name: string, layerKind: RecipeView['layerKind'], layer: string, extra: Partial<RecipeView> = {}): RecipeView => ({ ...recipe, name, title: name, layer, layerKind, writable: layerKind === 'library', ...extra });
const tienda = { path: '/w/tienda', name: 'tienda' };
const blog = { path: '/w/blog', name: 'blog' };

test('Recetas\' head: «···» beside the title with «Crear una receta a mano»; under the tabs, the search and «✦ Nueva receta»', async () => {
  await mountRecipes([]);
  const head = box.querySelector('.rc-screen .ds-col-head, .bt-automate-page .ds-col-head')!;
  // The title row: Automatizar, then the tab's «···».
  const actions = head.querySelector('.ds-col-title-row .ds-col-actions')!;
  assert.ok(actions, 'the tab\'s actions beside «Automatizar»');
  const more = actions.querySelector('.ds-action-trigger')!;
  assert.equal(more.getAttribute('aria-label'), t.value('automate.moreActions'));
  const items = [...actions.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
  assert.deepEqual(items.map((b) => text(b)), [t.value('recipes.createByHand')], 'Recetas\' «···»: by hand, and nothing else');
  await act(async () => { items[0]!.click(); });
  assert.equal(location.hash, '#/recipes/_new?tab=edit', 'the form, with nothing spent');
  // The tools row: the search (also with no recipe at all), then the create button with the AI's mark.
  const tools = head.querySelector('.ds-col-tools')!;
  const search = tools.querySelector<HTMLInputElement>('input.ds-col-search')!;
  assert.ok(search, 'the search, also with no recipe');
  assert.equal(search.getAttribute('aria-label'), t.value('recipes.search'));
  const create = button(tools as HTMLElement, t.value('recipes.new'));
  assert.ok(create.classList.contains('ds-btn--ai'), '«✦ Nueva receta» wears the accent and the ✦');
  assert.equal(tools.lastElementChild, create, 'the search first, the button at the end');
  assert.equal(tools.firstElementChild, search);
});

test('«✦ Nueva receta» opens the empty canvas, in the project chosen here', async () => {
  await mountRecipes([recipe]);
  await act(async () => { button(box.querySelector('.ds-col-tools') as HTMLElement, t.value('recipes.new')).click(); });
  assert.equal(location.hash, '#/recipes/_new');
  await mountRecipes([recipe], [], '#/recipes?project=p1');
  await act(async () => { button(box.querySelector('.ds-col-tools') as HTMLElement, t.value('recipes.new')).click(); });
  assert.equal(location.hash, '#/recipes/_new?project=p1');
});

test('Recetas\' groups, in this order and only with something: Propuestas · Tuyas · Tuyas en Claude Code · Del proyecto X · Incluidas en Battuta', async () => {
  const draft = { name: 'acta', description: 'Acta de una reunión', instructions: 'Escribe el acta.', replaces: false };
  await mountRecipes([
    recipeOf('kit-uno', 'builtin', 'kit'),
    recipeOf('de-tienda', 'project', 'project:/w/tienda', { project: tienda }),
    recipeOf('mia-uno', 'library', 'user-local'),
    recipeOf('de-claude', 'claude-user', 'claude-user'),
    recipeOf('de-blog', 'project', 'project:/w/blog', { project: blog }),
    recipeOf('mia-dos', 'library', 'user-local'),
    recipeOf('kit-dos', 'builtin', 'kit'),
  ], [{ id: 'pr1', sessionId: 's1', createdAt: 1, draft }]);
  const list = box.querySelector('.rc-screen .ds-md-list')!;
  const headings = [...list.querySelectorAll('.ds-group-heading h2')].map((x) => text(x));
  assert.deepEqual(headings, [
    `${t.value('automate.group.proposals')} · 1`,
    `${t.value('automate.group.mine')} · 2`,
    `${t.value('automate.group.claudeUser')} · 1`,
    `${t.value('automate.group.project', { name: 'tienda' })} · 1`,
    `${t.value('automate.group.project', { name: 'blog' })} · 1`,
    `${t.value('automate.group.builtin')} · 2`,
  ]);
  // Each group holds its own rows.
  const rowsOf = (i: number) => [...list.querySelectorAll('section.rc-group')[i]!.querySelectorAll('.ds-row')].map((r) => text(r.querySelector('.ds-row-title')) || text(r));
  assert.ok(rowsOf(1).some((r) => r.includes('mia-uno')) && rowsOf(1).some((r) => r.includes('mia-dos')), `Tuyas: ${rowsOf(1).join(' | ')}`);
  assert.ok(rowsOf(5).every((r) => r.includes('kit-')), 'Incluidas: the kit alone');
  // The sentence of «Incluidas en Battuta» is behind its ⓘ, no longer a paragraph in the list.
  const seen = list.cloneNode(true) as HTMLElement;
  for (const hidden of seen.querySelectorAll('[hidden]')) hidden.remove();
  assert.ok(!text(seen).includes(t.value('recipes.kit.lead')), 'not to be read in the list (only as the ⓘ\'s hidden description)');
  const kitInfo = list.querySelectorAll<HTMLButtonElement>('section.rc-group')[5]!.querySelector<HTMLButtonElement>('.ds-infotip-btn')!;
  assert.equal(kitInfo.getAttribute('aria-label'), t.value('automate.groupInfo', { name: t.value('automate.group.builtin') }));
  assert.equal(kitInfo.dataset.tip, t.value('recipes.kit.lead'));
  // Each group is a section named by its heading.
  for (const section of list.querySelectorAll('section.rc-group')) {
    const by = section.getAttribute('aria-labelledby');
    assert.ok(by && section.querySelector(`[id="${by}"]`)?.tagName === 'H2', 'named by its own heading');
  }
});

test('Recetas\' search narrows each group, leaves out the empty ones, and says when nothing matches', async () => {
  await mountRecipes([recipeOf('mia-uno', 'library', 'user-local'), recipeOf('kit-uno', 'builtin', 'kit')]);
  const search = box.querySelector<HTMLInputElement>('.ds-col-tools input.ds-col-search')!;
  search.value = 'kit';
  await act(async () => { search.dispatchEvent(new window.Event('input', { bubbles: true })); });
  await flush();
  const list = box.querySelector('.rc-screen .ds-md-list')!;
  assert.deepEqual([...list.querySelectorAll('.ds-group-heading h2')].map((x) => text(x)), [`${t.value('automate.group.builtin')} · 1`]);
  search.value = 'nada-de-esto';
  await act(async () => { search.dispatchEvent(new window.Event('input', { bubbles: true })); });
  await flush();
  assert.equal(list.querySelectorAll('.ds-group-heading').length, 0);
  assert.match(text(list), new RegExp(t.value('recipes.noMatch', { q: 'nada-de-esto' })));
});

test('#/recipes/<name> opens its detail, also on a phone', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes/resumen-ventas');
  const md = box.querySelector('.rc-screen.ds-md')!;
  assert.equal(md.getAttribute('data-pane'), 'detail');
  assert.match(text(md.querySelector('.ds-md-detail .ds-detail-title')), /Resumen de ventas/);
  await act(async () => { button(md.querySelector('.ds-md-back')!, t.value('automate.backTo', { name: t.value('recipes.title') })).click(); });
  await flush();
  assert.equal(location.hash, '#/recipes', 'back lets go of the address');
});

test('Rutinas on a phone: «Volver» marks and focuses the routine that was open, also where a click gives no focus', async () => {
  const wide = globalThis.matchMedia;
  globalThis.matchMedia = ((query: string) => ({ ...wide(query), matches: /max-width:\s*899/.test(query) })) as typeof globalThis.matchMedia;
  const before = server.routes['GET /api/routines'];
  try {
    const now = Date.now();
    const three = { routines: ['a', 'b', 'c'].map((id, i) => ({ ...routine, id, name: `rutina-${id}`, next: now + (i + 1) * 3_600_000 })), scheduled: [], proposals: [], attention: [] };
    server.routes['GET /api/routines'] = three;
    await mountScreen('routines', ALL_MODULES, '#/routines');
    routinesView.value = three;
    await flush();
    const rows = () => [...box.querySelectorAll<HTMLButtonElement>('.ds-md-list .rt-item')];
    const third = () => rows().find((r) => text(r).includes('rutina-c'))!;
    assert.notEqual(third().getAttribute('aria-current'), 'true', 'not the chosen one to begin with');
    // Safari and Firefox: a clicked button takes no focus, so no row is left holding it.
    (document.activeElement as HTMLElement | null)?.blur();
    await act(async () => { third().click(); });
    await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await flush();
    assert.equal(location.hash, '#/routines/r-c');
    assert.equal(document.activeElement, box.querySelector('.ds-md-back button'), 'the detail shows: the focus on its way back');
    await act(async () => { button(box.querySelector('.ds-md-back')!, t.value('automate.backTo', { name: t.value('routines.title') })).click(); });
    await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await flush();
    assert.equal(location.hash, '#/routines', 'no row in the address');
    assert.deepEqual(rows().filter((r) => r.getAttribute('aria-current') === 'true').map((r) => text(r.querySelector('.ds-row-title'))), ['rutina-c'], 'the routine that was open is the one marked');
    assert.equal(document.activeElement, third(), 'and the one with the focus');
  } finally {
    globalThis.matchMedia = wide;
    server.routes['GET /api/routines'] = before;
  }
});

test('a name in the address that matches nothing starts a phone on the list', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes/no-existe');
  assert.equal(box.querySelector('.rc-screen.ds-md')!.getAttribute('data-pane'), 'list', 'Recetas');
  await mountScreen('skills', ALL_MODULES, '#/library/no-existe');
  assert.equal(box.querySelector('.lb-screen.ds-md')!.getAttribute('data-pane'), 'list', 'Skills');
  await mountScreen('routines', ALL_MODULES, '#/routines/r-no-existe');
  assert.equal(box.querySelector('.rt-screen.ds-md')!.getAttribute('data-pane'), 'list', 'Rutinas');
});

test('a scheduled message and a session’s cron open their session from their own row', async () => {
  const prevSessions = sessions.value;
  const prevRoutines = routinesView.value;
  const s = summaryOf({
    id: 's1', name: 'Sesión con cron', projectPath: project.path,
    crons: [{ id: 'c1', schedule: '0 9 * * *', recurring: true, prompt: 'Vigila el despliegue: cada mañana', next: null }],
  });
  const scheduled = { id: 'sc1', sessionId: 's1', text: 'Mándame el resumen del día', at: Date.now() + 3_600_000, createdAt: 1, attempts: 0 };
  const withCron = { routines: [], scheduled: [scheduled], proposals: [], attention: [] };
  try {
    server.routes['GET /api/routines'] = withCron;
    await mountScreen('routines', ALL_MODULES, '#/routines/s-sc1');
    routinesView.value = withCron;
    sessions.value = [s];
    await flush();
    const toSession = [...box.querySelectorAll<HTMLButtonElement>('.ac-canvas .ds-btn--link')].find((b) => text(b).includes('Sesión con cron'));
    assert.ok(toSession, 'the scheduled message’s session');
    assert.equal(box.querySelector('.ac-canvas [role="tab"]'), null, 'scheduled: Vista only, no tabs');
    await act(async () => { toSession.click(); });
    await flush();
    assert.equal(location.hash, '#/session/s1?from=routines%3As-sc1', 'its row, not a made-up key');

    await navigate('#/routines/c-s1-c1');
    const seeIn = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === t.value('routines.seeIn', { name: s.name }));
    assert.ok(seeIn, 'the cron’s session');
    await act(async () => { seeIn.click(); });
    await flush();
    assert.equal(location.hash, '#/session/s1?from=routines%3Ac-s1-c1');
  } finally {
    sessions.value = prevSessions;
    routinesView.value = prevRoutines;
    server.routes['GET /api/routines'] = { routines: [routine], scheduled: [], proposals: [], attention: [] };
  }
});

test('a recipe row says what it does and, when it asks for data, what for', async () => {
  await mountScreen('recipes', ALL_MODULES, '#/recipes');
  recipesView.value = { recipes: [{ ...recipe, fields: [{ id: 'mes', title: 'Mes', required: true }] }], proposals: [], bridge };
  await flush();
  const sub = text(box.querySelector('.rc-item .ds-row-sub'));
  assert.match(sub, /Resume las ventas del día/);
  assert.match(sub, new RegExp(t.value('recipes.asks', { list: 'Mes' })));
});

test('Rutinas is a list and a detail; selecting a row shows its actions in the detail', async () => {
  await mountScreen('routines', ALL_MODULES, '#/routines');
  const md = box.querySelector('.ds-md')!;
  assert.ok(md, 'a list and a detail');
  const list = md.querySelector('.ds-md-list')!;
  const detail = md.querySelector('.ds-md-detail')!;
  const row = [...list.querySelectorAll<HTMLButtonElement>('.ds-row')].find((r) => text(r).includes('informe-diario'))!;
  assert.ok(row, 'the routine is a row of the list');
  assert.equal(row.querySelectorAll('button').length, 0, 'the row holds no action');
  await act(async () => { row.click(); });
  await flush();
  assert.equal(location.hash, '#/routines/r-r1');
  assert.equal(row.getAttribute('aria-current'), 'true', 'the row is the chosen one');
  assert.ok(detail.querySelector('.ds-sheet'), 'the detail is on a sheet');
  assert.match(text(detail.querySelector('.ds-detail-title')), /informe-diario/);
  const head = detail.querySelector('.ds-canvas-bar')!;
  assert.ok(button(head, t.value('routines.runNow')).classList.contains('ds-btn--primary'), 'the main action, in the head');
  assert.deepEqual([...head.querySelectorAll('[role="tab"]')].map((x) => text(x)), [t.value('automate.canvas.runs'), t.value('automate.canvas.settings')], 'the runs first, then Ajustes');
  const menu = head.querySelector('.ds-action-menu')!;
  assert.ok(menu, 'the rest in one «···»');
  for (const label of [t.value('routines.pause'), t.value('routines.remove')]) assert.ok(button(menu, label), `«${label}» in «···»`);
});

test('a routine that will not start says the reason in visible text, and Ajustes repeats it without announcing on every pick', async () => {
  const before = appState.value;
  try {
    await mountRoutines([routine]);
    appState.value = { ...appState.value!, ready: [], claudeCode: { on: true, chosen: true, forced: false } };
    await flush();
    const row = [...box.querySelectorAll<HTMLButtonElement>('.ds-md-list .ds-row')].find((r) => text(r).includes('informe-diario'))!;
    const reason = t.value('routines.blockedAssistantNotReady', { assistant: 'Claude Code' });
    assert.match(text(row.querySelector('.ds-row-sub')!), new RegExp(reason), 'the reason is visible, not only in a tooltip');
    assert.match(text(row), new RegExp(t.value('routines.wontStart')));
    await act(async () => { row.click(); });
    await flush();
    const settingsTab = box.querySelector<HTMLButtonElement>('#ac-tab-settings');
    assert.ok(settingsTab, 'Ajustes is a tab of the routine');
    await act(async () => { settingsTab.click(); });
    await flush();
    const detail = box.querySelector('.ds-md-detail')!;
    const note = detail.querySelector('.rt-blocked-detail')!;
    assert.ok(note, 'Ajustes says it');
    assert.match(text(note), new RegExp(reason));
    assert.equal(note.getAttribute('role'), null, 'not announced again on every selection');
    assert.ok(button(note as HTMLElement, t.value('startup.act.providers')), 'how to fix it');
  } finally {
    appState.value = before;
  }
});

test('a routine whose last run started without its folder settings says so in its row', async () => {
  const prev = sessions.value;
  try {
    sessions.value = [summaryOf({ id: 's1', projectPath: project.path, withoutSettings: true })];
    await mountRoutines([{ ...routine, runs: [{ id: 'run1', routineId: 'r1', at: Date.now(), status: 'ok', recovered: false, seen: true, sessionId: 's1' }] }]);
    const row = [...box.querySelectorAll<HTMLButtonElement>('.ds-md-list .ds-row')].find((r) => text(r).includes('informe-diario'))!;
    assert.match(text(row.querySelector('.ds-row-sub')!), new RegExp(t.value('folderTrust.routineMark')), 'the mark is visible text');
  } finally {
    sessions.value = prev;
  }
});

/** Rutinas with these routines (the fake server sends them, as the page reads them again). */
async function mountRoutines(list: RoutineView[], hash = '#/routines', on = ALL_MODULES) {
  server.routes['GET /api/routines'] = { routines: list, scheduled: [], proposals: [], attention: [] };
  try {
    await mountScreen('routines', on, hash);
    routinesView.value = { routines: list, scheduled: [], proposals: [], attention: [] };
    await flush();
  } finally {
    server.routes['GET /api/routines'] = { routines: [routine], scheduled: [], proposals: [], attention: [] };
  }
}

/** Flujos with these routines (the fake server sends them, as the page reads them again). */
async function mountFlows(list: RoutineView[], hash = '#/flows', on = ALL_MODULES) {
  server.routes['GET /api/routines'] = { routines: list, scheduled: [], proposals: [], attention: [] };
  try {
    await mountScreen('flows', on, hash);
    routinesView.value = { routines: list, scheduled: [], proposals: [], attention: [] };
    await flush();
  } finally {
    server.routes['GET /api/routines'] = { routines: [routine], scheduled: [], proposals: [], attention: [] };
  }
}
const nightly: RoutineView = { ...routine, id: 'r2', name: 'copia-nocturna', projectPath: '/w/blog', kind: 'script', command: ['rsync', '-a', 'datos/', 'copia/'], prompt: undefined };
const flowRoutine: RoutineView = { ...routine, id: 'rf', name: 'Auditoría de facturas', kind: 'flow', flow: { name: 'facturas', version: 'a'.repeat(64) }, prompt: undefined, command: undefined };
const flowView: FlowRoutineView = {
  flow: 'facturas', print: 'a'.repeat(64), noun: { one: 'factura', many: 'facturas' },
  steps: [{ id: 'revisar', kind: 'approval', explica: 'Te pide tu decisión.', fields: ['Número'], outputs: [{ id: 'ok', text: 'Aceptar' }] }],
  cases: { folder: 'facturas', pattern: '*.pdf' }, reads: [], writes: [], libraries: [], examples: null,
  enclosure: { hasCode: false, coverage: 'full', needsConfirmation: false },
  acceptance: 'enclosed', acceptedBy: 'local', acceptedAt: Date.now(), draftChanged: false, runs: 'ok',
};
const menuItems = (root: Element) => [...root.querySelectorAll<HTMLElement>('[role="menuitem"], [role="separator"]')].map((x) => (x.getAttribute('role') === 'separator' ? '—' : text(x)));
async function typeIn(input: HTMLInputElement, value: string) {
  input.value = value;
  await act(async () => { input.dispatchEvent(new window.Event('input', { bubbles: true })); });
  await flush();
}

test('a flow routine: «Qué hace» first, Ajustes without what does not apply, and deleting with cards waiting asks first', async () => {
  const previousFlow = server.routes['GET /api/routines/rf/flow'];
  const previousRemove = server.routes['POST /api/routines/rf/remove'];
  let calls: unknown[] = [];
  try {
    server.routes['GET /api/routines/rf/flow'] = flowView;
    server.routes['POST /api/routines/rf/remove'] = (c: { body: unknown }) => {
      calls.push(c.body);
      return calls.length === 1 ? failure(409, 'cards-waiting', { waiting: 4 }) : { closed: 4 };
    };
    await mountFlows([flowRoutine], '#/flows');
    const row = [...box.querySelectorAll<HTMLButtonElement>('.ds-md-list .ds-row')].find((r) => text(r).includes('Auditoría de facturas'))!;
    await act(async () => { row.click(); });
    await flush();
    assert.equal(location.hash, '#/flows/r-rf');
    // What it does comes first (its steps as a list or a drawing), then its runs and Ajustes.
    assert.equal(text(box.querySelector('#ac-tab-what')), t.value('flows.what.tab'));
    assert.equal(box.querySelector('#ac-tab-drawing'), null, 'the drawing is inside «Qué hace», not a tab');
    assert.equal(text(box.querySelector('#ac-tab-runs')), t.value('automate.canvas.runs'));
    assert.equal(text(box.querySelector('#ac-tab-settings')), t.value('automate.canvas.settings'));
    // Ajustes does not offer the AI edit of a routine with steps (it is in «···»), and starts with
    // when it runs: no note sending back to «Qué hace», no «Dónde» that cannot change.
    await act(async () => { box.querySelector<HTMLButtonElement>('#ac-tab-settings')!.click(); });
    await flush();
    const settings = box.querySelector('.ds-md-detail')!;
    assert.equal(buttonOrNull(settings, t.value('routines.settings.change')), null, 'no «Cambiarlo con IA»');
    assert.equal(settings.querySelector('#rt-what-h'), null, 'no «Qué hace» section in Ajustes');
    assert.doesNotMatch(text(settings), new RegExp(t.value('routines.whereFolder')));
    assert.equal(settings.querySelector('.rt-settings-sec h2')?.id, 'rt-when-h', 'when it runs comes first');
    // Deleting: the server first says how many cards wait; «Eliminar» sends that number back.
    const head = box.querySelector('.ds-canvas-bar')!;
    const menu = head.querySelector('.ds-action-menu')!;
    const remove = button(menu as HTMLElement, t.value('routines.remove'));
    await act(async () => { remove.click(); });
    await flush();
    const first = box.querySelector('.rt-confirm')!;
    await act(async () => { button(first as HTMLElement, t.value('routines.removeShort')).click(); });
    await flush();
    assert.deepEqual(calls[0], {}, 'the first delete carries no number');
    const second = box.querySelector('.rt-confirm')!;
    assert.match(text(second), /4 casos esperando tu decisión/);
    await act(async () => { button(second as HTMLElement, t.value('routines.removeShort')).click(); });
    await flush();
    assert.deepEqual(calls[1], { waiting: 4 });
    assert.equal(toast.value?.text, t.value('routines.removedCards', { n: 4 }));
  } finally {
    if (previousFlow === undefined) delete server.routes['GET /api/routines/rf/flow'];
    else server.routes['GET /api/routines/rf/flow'] = previousFlow;
    if (previousRemove === undefined) delete server.routes['POST /api/routines/rf/remove'];
    else server.routes['POST /api/routines/rf/remove'] = previousRemove;
  }
});

/** A button by its visible text, or null: a test says when one must not be there. */
function buttonOrNull(root: ParentNode, label: string): HTMLButtonElement | null {
  return [...root.querySelectorAll<HTMLButtonElement>('button')].find((x) => text(x) === label) ?? null;
}

test('Flujos lists the routines with steps, by days, and Rutinas leaves them out', async () => {
  const previous = server.routes['GET /api/routines'];
  server.routes['GET /api/routines'] = { routines: [routine, flowRoutine], scheduled: [], proposals: [], attention: [] };
  try {
    await mountScreen('routines', ALL_MODULES, '#/routines');
    routinesView.value = { routines: [routine, flowRoutine], scheduled: [], proposals: [], attention: [] };
    await flush();
    const rows = () => [...box.querySelectorAll('.ds-md-list .ds-row')].map((r) => text(r.querySelector('.ds-row-title')));
    assert.deepEqual(rows(), ['informe-diario'], 'Rutinas does not list the routine with steps');
    await navigate('#/flows');
    assert.equal(activeTabLabel(), 'Flujos');
    assert.deepEqual(rows(), ['Auditoría de facturas'], 'Flujos lists it');
    assert.ok(box.querySelector('.ds-md-list .ds-group-heading'), 'by days, as Rutinas');
    // An old link to it (`#/routines/r-<id>`, from a card or a document) opens it in Flujos, in place.
    await navigate('#/routines/r-rf');
    await until(async () => { await flush(); return location.hash === '#/flows/r-rf'; }, 'the old link moved to Flujos');
    assert.equal(activeTabLabel(), 'Flujos');
    assert.equal(box.querySelector('#ac-tab-what')?.textContent, t.value('flows.what.tab'), 'the same sheet of today');
  } finally {
    server.routes['GET /api/routines'] = previous;
  }
});

test('the tab counts split the runs that wait by the kind of their routine', async () => {
  const previous = server.routes['GET /api/routines'];
  const failed = (id: string, routineId: string): RunView => ({ id, routineId, at: Date.now(), status: 'failed', recovered: false, seen: false });
  const view = {
    routines: [routine, flowRoutine], scheduled: [], proposals: [],
    attention: [failed('a1', 'r1'), failed('a2', 'rf'), failed('a3', 'rf')],
  };
  server.routes['GET /api/routines'] = view;
  try {
    await mountScreen('routines', ALL_MODULES, '#/routines');
    routinesView.value = view;
    await flush();
    const count = (tab: string) => box.querySelector(`#bt-automate-tab-${tab} .ds-page-tab-count`)?.textContent ?? '';
    assert.equal(count('routines'), '1', 'Rutinas counts only the run of the routine without steps');
    assert.equal(count('flows'), '2', 'Flujos has its own number');
  } finally {
    server.routes['GET /api/routines'] = previous;
  }
});

test('Rutinas with only routines with steps: it says it has none and still offers the calendar of both', async () => {
  await mountRoutines([flowRoutine]);
  assert.match(text(box), new RegExp(t.value('routines.emptyTitle')));
  const actions = box.querySelector('.ds-col-head .ds-col-actions')!;
  assert.ok(menuItems(actions).includes(t.value('routines.seeCalendar')), 'the calendar, which shows both lists');
});

test('the calendar shows the routines with steps and opens one in Flujos', async () => {
  const now = Date.now();
  const previous = server.routes['GET /api/routines/calendar'];
  server.routes['GET /api/routines/calendar'] = (c: { query: URLSearchParams }) => {
    const from = Number(c.query.get('from'));
    const to = Number(c.query.get('to'));
    const unit = c.query.get('unit') === 'hour' ? 'hour' : 'day';
    return {
      from, to, now, unit, kept: 20,
      sources: [{ key: 'r-rf', cls: 'local', title: 'Auditoría de facturas', kind: 'flow' }],
      items: [{ key: 'r-rf', at: now, state: 'next' }],
    };
  };
  try {
    await mountRoutines([routine, flowRoutine], '#/routines/calendar');
    const chip = [...box.querySelectorAll<HTMLButtonElement>('.cal-chip')].find((c) => text(c).includes('Auditoría de facturas'));
    assert.ok(chip, 'the flow, with the routines, in the calendar');
    await act(async () => { chip!.click(); });
    await flush();
    assert.equal(location.hash, '#/flows/r-rf', 'a flow opens in its own tab');
  } finally {
    if (previous === undefined) delete server.routes['GET /api/routines/calendar'];
    else server.routes['GET /api/routines/calendar'] = previous;
  }
});

test('Flujos\' head: the search and «✦ Nuevo flujo», which opens the flow\'s own session', async () => {
  await mountFlows([flowRoutine]);
  const tools = box.querySelector('.ds-col-head .ds-col-tools')!;
  const search = tools.querySelector<HTMLInputElement>('input.ds-col-search')!;
  assert.equal(search.getAttribute('aria-label'), t.value('flows.search'));
  const create = button(tools as HTMLElement, t.value('flows.new'));
  assert.ok(create.classList.contains('ds-btn--ai'), '«✦ Nuevo flujo» wears the accent and the ✦');
  await act(async () => { create.click(); });
  assert.equal(location.hash, '#/flows/new', 'the flow\'s own screen: no form, its drawing beside the chat');
  // In the project chosen here, which the flow's own screen reads from the address.
  await mountFlows([flowRoutine], '#/flows?project=p1');
  await act(async () => { button(box.querySelector('.ds-col-head .ds-col-tools') as HTMLElement, t.value('flows.new')).click(); });
  assert.equal(location.hash, '#/flows/new?project=p1');
});

test('Flujos\' empty state: what a flow is and the create button in the column, with the home beside it', async () => {
  await mountFlows([]);
  assert.match(text(box), new RegExp(t.value('flows.emptyTitle')));
  assert.match(text(box), new RegExp(t.value('flows.whatIs')));
  assert.ok(button(box.querySelector('.ds-col-head .ds-col-tools') as HTMLElement, t.value('flows.new')), 'the create button');
  assert.ok(text(box.querySelector('.ds-md-list')).includes(t.value('flows.emptyTitle')), 'said in the column');
  assert.ok(box.querySelector('.ds-md-detail .ah-home'), 'and the big pane is the box');
});

test('Rutinas\' head: Filtros and «···» beside the title; under the tabs, the search and «✦ Nueva rutina»; no «Lista | Calendario»', async () => {
  await mountRoutines([routine]);
  const head = box.querySelector('.ds-col-head')!;
  const actions = head.querySelector('.ds-col-title-row .ds-col-actions')!;
  assert.ok(actions.querySelector('.ds-filter-trigger'), 'Filtros, beside the title');
  assert.deepEqual(menuItems(actions), [t.value('routines.createByHand'), '—', t.value('routines.seeCalendar')], '«···»: by hand, then the calendar');
  assert.ok(actions.querySelector('.ds-filter-trigger')!.compareDocumentPosition(actions.querySelector('.ds-action-trigger')!) & Node.DOCUMENT_POSITION_FOLLOWING, 'Filtros, then «···»');
  const tools = head.querySelector('.ds-col-tools')!;
  const search = tools.querySelector<HTMLInputElement>('input.ds-col-search')!;
  assert.equal(search.getAttribute('aria-label'), t.value('routines.search'));
  const create = button(tools as HTMLElement, t.value('routines.new.title'));
  assert.ok(create.classList.contains('ds-btn--ai'), '«✦ Nueva rutina» wears the accent and the ✦');
  assert.equal(tools.firstElementChild, search);
  assert.equal(tools.lastElementChild, create);
  assert.equal(box.querySelector('.rt-views'), null, 'no «Lista | Calendario» row');
  assert.equal(box.querySelector('[role="radiogroup"][aria-label]:not(.cal-modes)'), null);
  // «Nueva rutina» goes to the empty canvas; «Crear una rutina a mano» to the form; «Ver el calendario» to it.
  await act(async () => { create.click(); });
  assert.equal(location.hash, '#/routines/new');
  await act(async () => { [...actions.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => text(x) === t.value('routines.createByHand'))!.click(); });
  assert.equal(location.hash, '#/routines/new?tab=edit');
  await navigate('#/routines');
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.ds-col-actions [role="menuitem"]')].find((x) => text(x) === t.value('routines.seeCalendar'))!.click(); });
  assert.equal(location.hash, '#/routines/calendar');
});

test('Rutinas\' «···» is there always: with no routine, with a project chosen, without the calendar module', async () => {
  await mountRoutines([]);
  let actions = box.querySelector('.ds-col-head .ds-col-actions')!;
  assert.deepEqual(menuItems(actions), [t.value('routines.createByHand')], 'no routine: by hand alone, no calendar to see');
  assert.equal(actions.querySelector('.ds-filter-trigger'), null, 'nothing to filter');
  assert.ok(box.querySelector('.ds-col-tools input.ds-col-search'), 'the search, also with no routine');
  await mountRoutines([routine], '#/routines?project=p1');
  actions = box.querySelector('.ds-col-head .ds-col-actions')!;
  assert.deepEqual(menuItems(actions), [t.value('routines.createByHand')], 'a chosen project keeps the calendar out, as before; by hand stays');
  await act(async () => { [...actions.querySelectorAll<HTMLElement>('[role="menuitem"]')][0]!.click(); });
  assert.equal(location.hash, '#/routines/new?project=p1&tab=edit', 'the form by hand, in the chosen project (as «✦ Nueva rutina»)');
  await mountRoutines([routine], '#/routines', ALL_MODULES.filter((m) => m !== 'calendar'));
  actions = box.querySelector('.ds-col-head .ds-col-actions')!;
  assert.deepEqual(menuItems(actions), [t.value('routines.createByHand')], 'the calendar module off: no calendar');
});

test('Rutinas\' search: by name, by order or command and by project, the rule of Recetas; nothing found is said', async () => {
  await mountRoutines([{ ...routine, prompt: 'Resume las ventas del día' }, nightly]);
  const search = box.querySelector<HTMLInputElement>('.ds-col-tools input.ds-col-search')!;
  const rows = () => [...box.querySelectorAll('.ds-md-list .ds-row')].map((r) => text(r.querySelector('.ds-row-title')));
  assert.deepEqual(rows().sort(), ['copia-nocturna', 'informe-diario']);
  await typeIn(search, 'RSYNC');
  assert.deepEqual(rows(), ['copia-nocturna'], 'by its command, whatever the case');
  await typeIn(search, 'ventas');
  assert.deepEqual(rows(), ['informe-diario'], 'by its order');
  await typeIn(search, ' tienda ');
  assert.deepEqual(rows(), ['informe-diario'], 'by its project');
  await typeIn(search, 'nocturna');
  assert.deepEqual(rows(), ['copia-nocturna'], 'by its name');
  await typeIn(search, 'zzz');
  assert.deepEqual(rows(), []);
  assert.match(text(box.querySelector('.ds-md-list')), new RegExp(t.value('routines.noMatch', { q: 'zzz' })));
  assert.equal(box.querySelectorAll('.ds-md-list .ds-group-heading').length, 0, 'no empty group');
});

test('Rutinas\' day groups are group headings, with no ⓘ', async () => {
  await mountRoutines([routine, nightly]);
  const headings = [...box.querySelectorAll('.ds-md-list .rt-lgroup .ds-group-heading')];
  assert.ok(headings.length > 0);
  for (const g of headings) {
    assert.match(text(g.querySelector('h2')), /^\S.* · \d+$/, '«NOMBRE · n»');
    assert.equal(g.querySelector('button'), null, 'no ⓘ');
  }
  const counted = headings.reduce((n, g) => n + Number(text(g.querySelector('h2')).split(' · ').at(-1)), 0);
  assert.equal(counted, 2, 'each routine counted once');
});

test('the calendar: «‹ Lista» on top goes back to the list; the search is not shown there and its words stay', async () => {
  await mountRoutines([routine, nightly]);
  await typeIn(box.querySelector<HTMLInputElement>('.ds-col-tools input.ds-col-search')!, 'copia');
  await navigate('#/routines/calendar');
  assert.ok(box.querySelector('.cal'), 'the calendar');
  assert.equal(box.querySelector('.ds-col-tools input.ds-col-search'), null, 'the calendar is not filtered by words: no search');
  assert.ok(button(box.querySelector('.ds-col-tools') as HTMLElement, t.value('routines.new.title')), '«✦ Nueva rutina» stays');
  const back = button(box.querySelector('.cal') as HTMLElement, t.value('calendar.toList'));
  assert.equal(box.querySelector('.cal')!.querySelector('button'), back, 'the first thing of the calendar');
  assert.ok(!menuItems(box.querySelector('.ds-col-head .ds-col-actions')!).includes(t.value('routines.seeCalendar')), 'in the calendar, no «Ver el calendario»');
  await act(async () => { back.click(); });
  await flush();
  assert.equal(location.hash, '#/routines');
  const search = box.querySelector<HTMLInputElement>('.ds-col-tools input.ds-col-search')!;
  assert.equal(search.value, 'copia', 'what was typed, kept');
  assert.equal(document.activeElement, search, 'the focus on the search, never lost to the page');
  assert.deepEqual([...box.querySelectorAll('.ds-md-list .ds-row')].map((r) => text(r.querySelector('.ds-row-title'))), ['copia-nocturna']);
  // And «Ver el calendario» puts the focus on «‹ Lista».
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.ds-col-actions [role="menuitem"]')].find((x) => text(x) === t.value('routines.seeCalendar'))!.click(); });
  await navigate('#/routines/calendar');
  assert.equal(document.activeElement, box.querySelector('.cal .cal-list'), 'the focus on «‹ Lista»');
});

test('a project in the address that is not known yet: the calendar and «‹ Lista» keep it', async () => {
  // An id no project has (the list not scanned yet): the address keeps it, and so does the round trip.
  await mountRoutines([routine], '#/routines?project=p-later');
  await act(async () => { [...box.querySelectorAll<HTMLElement>('.ds-col-actions [role="menuitem"]')].find((x) => text(x) === t.value('routines.seeCalendar'))!.click(); });
  assert.equal(location.hash, '#/routines/calendar?project=p-later');
  await navigate('#/routines/calendar?project=p-later');
  await act(async () => { button(box.querySelector('.cal') as HTMLElement, t.value('calendar.toList')).click(); });
  assert.equal(location.hash, '#/routines?project=p-later');
});

test('the search does not look at a cloud routine\'s hidden id', async () => {
  const { cloudView } = await import('../web/src/usage.ts');
  cloudView.value = { routines: [{ id: 'trig_A1', name: 'Nube diaria', schedule: '0 9 * * *', runOnceAt: null, enabled: true, next: null, ended: null }], at: Date.now(), busy: false, incomplete: false };
  try {
    await mountRoutines([routine]);
    const search = box.querySelector<HTMLInputElement>('.ds-col-tools input.ds-col-search')!;
    const rows = () => [...box.querySelectorAll('.ds-md-list .ds-row')].map((r) => text(r.querySelector('.ds-row-title')));
    assert.ok(rows().includes('Nube diaria'));
    await typeIn(search, 'trig');
    assert.deepEqual(rows(), [], 'its id is not what it shows');
    await typeIn(search, 'diaria');
    assert.deepEqual(rows(), ['Nube diaria']);
  } finally {
    cloudView.value = { routines: [], at: null, busy: false, incomplete: false };
  }
});

test('Rutinas on a phone: one pane at a time, the address opens the detail and «Volver» the list', async () => {
  await mountScreen('routines', ALL_MODULES, '#/routines');
  assert.equal(box.querySelector('.ds-md')!.getAttribute('data-pane'), 'list', 'no row in the address: the list');
  await navigate('#/routines/r-r1');
  assert.equal(box.querySelector('.ds-md')!.getAttribute('data-pane'), 'detail', 'a row in the address: its detail');
  assert.match(text(box.querySelector('.ds-md-detail .ds-detail-title')), /informe-diario/);
  await act(async () => { button(box.querySelector('.ds-md-back')!, t.value('automate.backTo', { name: t.value('routines.title') })).click(); });
  await flush();
  assert.equal(location.hash, '#/routines');
  assert.equal(box.querySelector('.ds-md')!.getAttribute('data-pane'), 'list');
});

test('«Hacer mi copia» of a piece that is already yours says so and opens the copy', async () => {
  const builtin: LibraryLayerView = {
    id: 'battuta-kit', kind: 'builtin', writable: false, folder: '',
    pieces: [skill('kit-resumen', { recipe: true, title: 'Resumen incluido' })],
  };
  server.routes['POST /api/recipes/copy'] = failure(409, 'exists');
  try {
    await mountLibrary([libraryLayer, builtin], '#/library/kit-resumen?layer=battuta-kit');
    await flush();
    const copy = [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === t.value('automate.canvas.copy'))!;
    assert.ok(copy, '«Hacer mi copia»');
    await act(async () => { copy.click(); });
    await flush();
    assert.equal(toast.value?.text, t.value('recipes.copyExists', { name: 'kit-resumen' }), 'said, not the raw code');
    assert.equal(location.hash, '#/library/kit-resumen', 'and its copy, open');
  } finally {
    delete server.routes['POST /api/recipes/copy'];
  }
});

test('a routine row\'s name takes two lines at most, and its small line keeps its own ellipsis', () => {
  const css = readFileSync(new URL('../web/src/screens/automate-screen.css', import.meta.url), 'utf8');
  const rows = readFileSync(new URL('../web/src/design/tokens.css', import.meta.url), 'utf8');
  const title = /\.ds-row--wrap \.ds-row-title \{([^}]*)\}/.exec(rows)?.[1] ?? '';
  assert.match(title, /-webkit-line-clamp:\s*2/, 'the whole name, in up to two lines');
  assert.match(title, /white-space:\s*normal/, 'it wraps, it does not cut in one line');
  assert.match(title, /overflow-wrap:\s*anywhere/, 'a name with no spaces wraps too');
  const facts = /\.rt-item-facts \{([^}]*)\}/.exec(css)?.[1] ?? '';
  assert.match(facts, /text-overflow:\s*ellipsis/, 'when and project cut at the end, never over the runs');
  assert.match(facts, /white-space:\s*nowrap/, 'one small line');
});

test('«Pasarla a pasos» in the «···» of an AI routine: its dialog opens the session with what the person adds; not on a flow', async () => {
  let sent: unknown = null;
  server.routes['POST /api/routines/r1/session'] = (c: { body: unknown }) => { sent = c.body; return { sessionId: 's9' }; };
  await mountScreen('routines', ALL_MODULES, '#/routines/r-r1');
  const menuItem = async (label: string) => {
    await act(async () => { box.querySelector<HTMLButtonElement>(`[aria-label="${t.value('automate.moreActions')}"]`)!.click(); });
    await flush();
    return [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find((x) => text(x) === label);
  };
  const item = await menuItem('Pasarla a pasos');
  assert.ok(item, 'offered on an AI routine');
  await act(async () => { item.click(); });
  await flush();
  const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  assert.match(text(dialog), /muchos casos/);
  assert.match(text(dialog), /no cambia hasta que aceptes/);
  const field = dialog.querySelector<HTMLTextAreaElement>('textarea')!;
  await act(async () => { field.value = 'las sumas'; field.dispatchEvent(new Event('input', { bubbles: true })); });
  const go = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Pasarla a pasos')!;
  await act(async () => { go.click(); });
  await flush();
  assert.deepEqual(sent, { purpose: 'steps', text: 'las sumas' });
  assert.match(location.hash, /^#\/session\/s9/, 'the session opens');
  assert.equal(document.querySelector('[role="dialog"]'), null, 'the dialog closes');

  // A routine with steps is not offered it.
  await act(async () => { render(null, box); });
  routinesView.value = { routines: [{ ...routine, kind: 'flow', flow: { name: 'facturas', version: 'a'.repeat(64) } }], scheduled: [], proposals: [], attention: [] };
  await navigate('#/routines/r-r1?tab=runs');
  await act(async () => { render(h(AutomateScreen, { initialTab: 'routines' }), box); });
  await flush();
  routinesView.value = { routines: [{ ...routine, kind: 'flow', flow: { name: 'facturas', version: 'a'.repeat(64) } }], scheduled: [], proposals: [], attention: [] };
  await flush();
  assert.equal(await menuItem('Pasarla a pasos'), undefined);
  await act(async () => { document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  // «Buscar mejoras» only when asked: its dialog says what it does and opens the session.
  let improve: unknown = null;
  server.routes['POST /api/routines/r1/session'] = (c: { body: unknown }) => { improve = c.body; return { sessionId: 's10' }; };
  const ask = await menuItem('Buscar mejoras');
  assert.ok(ask, 'a routine with steps offers it');
  await act(async () => { ask.click(); });
  await flush();
  const improveDialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
  assert.match(text(improveDialog), /Nunca se aplica sola/);
  await act(async () => { [...improveDialog.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'Buscar mejoras')!.click(); });
  await flush();
  assert.deepEqual(improve, { purpose: 'improve' });
});
