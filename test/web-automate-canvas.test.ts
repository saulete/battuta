import './web-dom.ts';
import { beforeEach, describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES, failure, dialogs } from './web-dom.ts';
import { until } from './until.ts';
import type { DeliverableRow, ProjectView, RecipeView, RoutineView, RunView } from '../src/shared/api.ts';

/**
 * The canvas of a piece of Automatizar (4B): its bar with the tabs that apply, the Vista as a
 * document (only with data that exists), the runs with their documents opening in the canvas, and
 * the row a run's file matches.
 */

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/deliverables': { delivered: [], suggested: [], projects: [] },
  'GET /api/library/piece': { text: '---\nname: redactor-claro\ndescription: Escribe claro.\n---\n\n# Redactor claro\n\nEscribe frases cortas.', etag: 'e1', editable: true },
  'GET /api/runs/*': { text: 'hecho\n', truncated: false },
  'GET /api/routines': { routines: [], scheduled: [], proposals: [], attention: [] },
});

const { appState, t, routeQuery, route, routeId, go } = await import('../web/src/store.ts');
const { projects, sessions } = await import('../web/src/sessions.ts');
const { deliverablesTick } = await import('../web/src/deliverables.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { AutomateCanvas, canvasTabOf, runFileRow } = await import('../web/src/screens/automate-canvas.tsx');
const { RoutineDraftVista, RecipeVista, SkillVista } = await import('../web/src/screens/automate-vista.tsx');
const { RecipeRuns } = await import('../web/src/screens/automate-recipe-runs.tsx');
const { PieceEdit } = await import('../web/src/screens/automate-edit.tsx');
const { LocalRuns } = await import('../web/src/screens/routines/index.ts');
const { sessionCanvasFor } = await import('../web/src/screens/automate-session.tsx');
const { applyAutomation, automationTab } = await import('../web/src/automation.ts');
const { SessionView } = await import('../web/src/screens/SessionView.tsx');
const { toast } = await import('../web/src/toast.ts');

const tr = (k: Parameters<typeof t.value>[0], v?: Parameters<typeof t.value>[1]) => t.value(k, v);
const box = document.createElement('div');
document.body.append(box);
const draw = async (vnode: Parameters<typeof render>[0]) => {
  await act(async () => { render(vnode, box); });
  await act(() => settle(4));
};
const flush = async () => { await act(() => settle(6)); };

beforeEach(async () => {
  await act(async () => { render(null, box); });
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['routines', 'recipes', 'library', 'deliverables'], ask: false } });
  projects.value = [];
  route.value = 'routines';
  routeId.value = 'r-r1';
  routeQuery.value = new URLSearchParams();
  location.hash = '#/routines/r-r1';
  server.calls.length = 0;
});

const routine = (over: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'informe-ventas', projectPath: '/w/informes', kind: 'ai', prompt: 'Lee las ventas del día anterior y escribe un informe corto.',
  schedule: '0 9 * * 1-5', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [],
  model: 'claude/opus', effort: 'high', permissionMode: 'auto', where: 'main', ...over,
});
const run = (over: Partial<RunView> = {}): RunView => ({ id: 'run1', routineId: 'r1', at: Date.now() - 3_600_000, status: 'ok', recovered: false, seen: true, files: [], ...over });
const row = (over: Partial<DeliverableRow> = {}): DeliverableRow => ({
  id: 'd1', marked: true, path: '/w/informes/informe.md', rel: 'informe.md', kind: 'file', at: Date.now(), caption: null, origin: 'routine',
  sessionId: null, sessionName: null, handedOut: null, routineId: 'r1', routineName: 'informe-ventas', projectPath: '/w/informes', exists: true, kept: true, notKept: null, state: null, open: null, ...over,
});
const recipe = (over: Partial<RecipeView> = {}): RecipeView => ({
  layer: 'user-local', layerKind: 'library', name: 'revisar-contrato', title: 'Revisar un contrato', description: 'Revisa un contrato y dice qué falta.',
  invocation: '/battuta:revisar-contrato', writable: true, enabled: true, hint: false, modelMayUse: false, fields: [], needsFiles: false, problems: [], canLaunch: true, ...over,
});

describe('AutomateCanvas', () => {
  it('draws only the tabs that apply, and hands the chosen one to its caller', async () => {
    let picked: string | null = null;
    await draw(h(AutomateCanvas, {
      item: { kind: 'routine', title: 'informe-ventas', meta: 'Local · con IA', readOnly: false, tabs: ['vista', 'runs'], runs: 12 },
      tab: 'vista',
      onTab: (x) => { picked = x; },
      actions: h('button', { type: 'button' }, 'Ejecutar ahora'),
    }, h('p', {}, 'El documento')));
    const bar = box.querySelector('.ds-canvas-bar')!;
    assert.equal(bar.getAttribute('aria-label'), tr('automate.canvas.label', { name: 'informe-ventas' }));
    assert.equal(bar.getAttribute('data-rows'), 'two', 'the title and the tabs, each in its row');
    assert.equal(text(bar.querySelector('.ds-detail-title')), 'informe-ventas');
    assert.ok([...bar.querySelectorAll('button')].some((b) => text(b) === 'Ejecutar ahora'), 'its actions, at the end');
    const tabs = [...bar.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    assert.deepEqual(tabs.map((x) => text(x)), [tr('automate.canvas.vista'), `${tr('automate.canvas.runs')}12`]);
    await act(async () => { tabs[1]!.click(); });
    assert.equal(picked, 'runs');
    assert.equal(text(box.querySelector('.ac-body')), 'El documento');
    assert.equal(box.querySelector('.ac-body')!.getAttribute('role'), 'tabpanel');
  });

  it('a piece with one tab draws no tab strip at all', async () => {
    await draw(h(AutomateCanvas, { item: { kind: 'skill', title: 'redactor-claro', readOnly: true, tabs: ['vista'] }, tab: 'vista', onTab: () => {} }, 'x'));
    assert.equal(box.querySelector('.ds-canvas-bar [role="tab"]'), null);
    assert.equal(box.querySelector('.ds-page-tabs'), null);
  });

  it('the tab lives in the address; with none, the first of the list opens', () => {
    routeQuery.value = new URLSearchParams('tab=runs&project=p1');
    assert.equal(canvasTabOf(['runs', 'vista']), 'runs');
    routeQuery.value = new URLSearchParams('tab=vista&project=p1');
    assert.equal(canvasTabOf(['runs', 'vista', 'edit']), 'vista', 'the old address still works');
    routeQuery.value = new URLSearchParams('tab=edit&project=p1');
    assert.equal(canvasTabOf(['runs', 'vista', 'edit']), 'edit', 'and Editar too');
    routeQuery.value = new URLSearchParams('tab=nope');
    assert.equal(canvasTabOf(['runs', 'vista']), 'runs', 'an unknown one falls back to the first');
    routeQuery.value = new URLSearchParams();
    assert.equal(canvasTabOf(['runs', 'vista', 'edit']), 'runs', 'a routine opens on Ejecuciones');
    assert.equal(canvasTabOf(['vista', 'runs']), 'vista', 'a recipe still opens on Vista');
    assert.equal(canvasTabOf(['vista']), 'vista');
  });
});

describe('the draft of a routine in its session', () => {
  it('with AI: its order, when, project and settings', async () => {
    await draw(h(RoutineDraftVista, { r: routine({ runs: [run({ status: 'ok', files: [{ path: 'informe.md', at: Date.now() }] })] }) }));
    const doc = text(box);
    assert.match(doc, /Lee las ventas del día anterior/);
    assert.match(doc, /informe-ventas/);
    assert.match(doc, /in-formes|informes/);
    assert.doesNotMatch(doc, /Lo que dejó la última ejecución/, 'the draft has no runs section');
    assert.ok(doc.includes(tr('routines.perms')));
  });

  it('a script: its command in a code block, no order and no model', async () => {
    await draw(h(RoutineDraftVista, { r: routine({ kind: 'script', prompt: undefined, command: ['node', 'scripts/informe.ts'], model: undefined, effort: undefined, permissionMode: undefined }) }));
    assert.ok(box.querySelector('.ds-sheet pre.code code, .ds-sheet pre.code'));
    assert.match(text(box.querySelector('pre.code')), /node scripts\/informe\.ts/);
    assert.equal(box.querySelector('.ac-fact dt') === null, false);
    assert.doesNotMatch(text(box), /Lee las ventas/);
    assert.doesNotMatch(text(box.querySelector('.ac-facts')), new RegExp(tr('routines.model')));
  });

  it('with no runs yet, draws no last-run section at all', async () => {
    await draw(h(RoutineDraftVista, { r: routine() }));
    assert.ok(!text(box).includes('Lo que dejó la última ejecución'), 'no runs section in a draft');
    assert.ok(!text(box).includes('Aún no ha corrido'), 'nor an empty section');
  });
});

describe('the Vista of a recipe and of a skill', () => {
  it('a recipe: description, what it asks for, and its instructions without the front matter', async () => {
    server.routes['GET /api/library/piece'] = { text: '---\nname: revisar-contrato\n---\n\n# Revisar\n\n1. Lee el contrato.', etag: 'e', editable: true };
    await draw(h(RecipeVista, { r: recipe({ fields: [{ id: 'quien', title: 'Para quién', required: true, options: ['empresa', 'particular'], optionLabels: ['Empresa', 'Particular'] }], needsFiles: true }) }));
    await flush();
    const doc = text(box);
    assert.match(doc, /Revisa un contrato y dice qué falta/);
    assert.match(doc, /Para quién/);
    assert.match(doc, /Empresa/);
    assert.match(doc, /Necesita al menos un fichero/);
    assert.match(doc, /Lee el contrato/);
    assert.doesNotMatch(doc, /name: revisar-contrato/, 'the front matter is not shown');
  });

  it('a skill: its body with format, never the raw file, and its invocation', async () => {
    await draw(h(SkillVista, {
      piece: { kind: 'skill', name: 'redactor-claro', description: 'Escribe claro.', enabled: true, recipe: false, modelMayUse: false, problems: [], invocation: '/battuta:redactor-claro', sameNameIn: [] },
      layer: 'Tuyas',
      text: '---\nname: redactor-claro\n---\n\n# Redactor claro\n\nEscribe frases cortas.',
    }));
    await flush();
    assert.match(text(box), /Escribe frases cortas/);
    assert.doesNotMatch(text(box), /name: redactor-claro/);
    assert.ok(box.querySelector('.ac-doc-text article, .ac-doc-text'), 'the reader\'s Markdown renderer');
    assert.match(text(box), /\/battuta:redactor-claro/);
  });
});

describe('a run\'s document matches its deliverable row', () => {
  it('by the same path inside the folder it ran in, from that run until the next one', () => {
    const a = run({ id: 'run1', at: 1_000, files: [{ path: 'informe.md', at: 1_000 }] });
    const b = run({ id: 'run2', at: 4_000, files: [{ path: 'informe.md', at: 4_000 }] });
    const r = routine({ runs: [a, b] });
    const ofThisRun = row({ id: 'a', at: 1_100 });
    const ofTheNextRun = row({ id: 'b', at: 4_500 });
    const before = row({ id: 'c', at: 900 });
    assert.equal(runFileRow(a, r, [before, ofThisRun, ofTheNextRun], 'informe.md')?.id, 'a', 'its own, not the next run\'s');
    assert.equal(runFileRow(b, r, [before, ofThisRun, ofTheNextRun], 'informe.md')?.id, 'b', 'the next run takes the later one');
    assert.equal(runFileRow(a, r, [ofTheNextRun], 'informe.md'), null, 'a showing from a later run is not its row');
    assert.equal(runFileRow(a, r, [before], 'informe.md'), null, 'nor one from before it');
    assert.equal(runFileRow(a, r, [row({ id: 'x', at: 1_100 })], 'otro.md'), null, 'another path is not its row');
    assert.equal(runFileRow(a, r, [row({ id: 'x', routineId: 'r2', at: 1_100 })], 'informe.md'), null, 'another routine does not lend its row');
    // The shape the server sends without `group`: one row per showing, a later one at the same path.
    assert.equal(runFileRow(a, r, [row({ id: 'v1', at: 1_100 }), row({ id: 'v2', at: 1_900 })], 'informe.md')?.id, 'v1', 'the closest showing of this run');
    // A skipped run was made while the one before still went: it does not close this run's window.
    const late = row({ id: 'late', at: 3_000 });
    const withSkip = routine({ runs: [a, run({ id: 'skip', at: 2_000, status: 'skipped', skipped: 1 }), b] });
    assert.equal(runFileRow(a, withSkip, [late], 'informe.md')?.id, 'late', 'a document after the skip, still this run\'s');
  });
});

describe('the runs tab', () => {
  it('lists each run with its state, its time and the documents it left', async () => {
    server.routes['GET /api/deliverables'] = { delivered: [row()], suggested: [], projects: [] };
    const r = routine({ runs: [run({ status: 'failed', exitCode: 2, files: [{ path: 'informe.md', at: Date.now() }] })] });
    await draw(h(LocalRuns, { r }));
    await flush();
    const rows = [...box.querySelectorAll('.rc-run')];
    assert.equal(rows.length, 1);
    assert.match(text(rows[0]), new RegExp(tr('routines.run.failed')));
    assert.ok([...rows[0]!.querySelectorAll('button')].some((b) => text(b) === 'informe.md'), 'its document');
    assert.match(text(rows[0]), new RegExp(tr('routines.exit', { code: 2 })));
  });

  it('a document opens in the canvas (its address names it) with the reader of Entregables and its ×', async () => {
    server.routes['GET /api/deliverables'] = { delivered: [row()], suggested: [], projects: [] };
    const r = routine({ runs: [run({ files: [{ path: 'informe.md', at: Date.now() }] })] });
    await draw(h(LocalRuns, { r }));
    await flush();
    await act(async () => { box.querySelector<HTMLButtonElement>('.rc-run-docs .run-left-file')!.click(); });
    await flush();
    assert.match(location.hash, /tab=runs/);
    assert.match(location.hash, /doc=d1/, 'the row, in the address');
    assert.ok(box.querySelector('.bt-deliv-reader'), 'the reader, in the canvas');
    const close = box.querySelector<HTMLButtonElement>('.bt-deliv-reader .bt-reader-close')!;
    assert.equal(close.getAttribute('aria-label'), tr('deliverables.closeCopy'));
    await act(async () => { close.click(); });
    await flush();
    assert.doesNotMatch(location.hash, /doc=d1/, 'back to the list');
    assert.ok(box.querySelector('.rc-runs'), 'the runs again');
  });

  it('a script with no session opens its whole log in the canvas', async () => {
    const r = routine({ kind: 'script', runs: [run({ status: 'ok', logPath: '/runs/run1.log' })] });
    location.hash = '#/routines/r-r1?tab=runs&run=run1';
    await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await draw(h(LocalRuns, { r }));
    await act(() => settle(10));
    const pre = box.querySelector('.ac-file-slot pre.code');
    assert.ok(pre, text(box));
    assert.match(text(pre), /hecho/);
  });
});

describe('the element canvas of a session', () => {
  const session = (id: string) => ({ id, name: 'Editar', projectPath: '/w' }) as never;
  const view = (draft: Record<string, unknown>) => ({ sessionId: 's1', draft: { form: null, proposal: null, savedAt: null, trials: [], ...draft }, creations: [] }) as never;

  it('only when the open draft is the element the session was opened from', () => {
    const routineDraft = view({ routineId: 'r1' });
    assert.deepEqual(sessionCanvasFor(session('s1'), routineDraft, { kind: 'routines', key: 'r-r1' })?.tabs.map((x) => x.label), [t.value('automate.canvas.vista'), t.value('automate.canvas.edit')]);
    assert.equal(sessionCanvasFor(session('s1'), routineDraft, { kind: 'routines', key: 'r-r2' }), null, 'another routine');
    const pieceDraft = view({ pieceName: 'informe', pieceKind: 'recipe' });
    assert.ok(sessionCanvasFor(session('s1'), pieceDraft, { kind: 'recipes', name: 'informe' }));
    assert.ok(sessionCanvasFor(session('s1'), pieceDraft, { kind: 'library', name: 'informe' }));
    assert.equal(sessionCanvasFor(session('s1'), pieceDraft, { kind: 'recipes', name: 'otra' }), null);
    assert.equal(sessionCanvasFor(session('s1'), view({}), { kind: 'routines', key: 'r-r1' }), null, 'no draft');
  });

  it('a proposal that arrives while Vista is in front fills it, without opening Editar', async () => {
    const s = summaryOf({ id: 's1', name: 'Editar', projectPath: '/w' });
    const origin = { kind: 'routines' as const, key: 'r-r1' };
    const form = { projectPath: '/w', name: 'Informe', kind: 'text', prompt: 'Antes.', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main' };
    const base = { sessionId: 's1', draft: { form, proposal: null, savedAt: 1, trials: [], routineId: 'r1' }, creations: [] };
    await act(async () => { applyAutomation(base as never); });
    await draw(sessionCanvasFor(s, base as never, origin)!.render('vista'));
    await flush();
    assert.match(text(box), /Antes\./, 'the draft as it was');
    // The assistant proposes another text while the person is in Vista (not in Editar).
    const proposed = {
      ...base,
      draft: { ...base.draft, proposal: { id: 'p1', at: 2, draft: { ...form, prompt: 'Después.', schedule: '0 8 * * *' } } },
    };
    await act(async () => { applyAutomation(proposed as never); });
    await draw(sessionCanvasFor(s, proposed as never, origin)!.render('vista'));
    await flush();
    assert.match(text(box), /Después\./, 'the Vista follows the proposal');
    assert.match(text(box), /Cada día a las 08:00/, 'and its schedule');
    assert.ok(box.querySelector('.ac-automate-hidden form#automate-form'), 'the panel is behind Vista, not in front');
  });

  it('Editar is the Automatizar panel in its own tab, with the room its sticky actions need', async () => {
    const s = summaryOf({ id: 's1', name: 'Editar', projectPath: '/w' });
    const form = { projectPath: '/w', name: 'Informe', kind: 'text', prompt: 'Antes.', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main' };
    const view = { sessionId: 's1', draft: { form, proposal: null, savedAt: 1, trials: [], routineId: 'r1' }, creations: [] };
    await act(async () => { applyAutomation(view as never); });
    await draw(sessionCanvasFor(s, view as never, { kind: 'routines', key: 'r-r1' })!.render('edit'));
    await flush();
    assert.ok(box.querySelector('.automate-tab form#automate-form'), 'the form inside its tab');
    assert.ok(box.querySelector('.automate-tab .automate-actions'), 'its actions inside the tab');
  });

  it('a session tab asked in the address leaves the canvas and keeps the origin', async () => {
    const s = summaryOf({ id: 's1', name: 'Con lienzo', projectPath: '/w/demo' });
    sessions.value = [s];
    const canvas = {
      tabs: [{ value: 'vista', label: 'Vista' }, { value: 'edit', label: 'Editar' }],
      active: 'vista',
      onSelect: () => {},
      render: (v: string) => h('div', { class: 'the-canvas' }, `Lienzo ${v}`),
    };
    await act(async () => { go('session', 's1', undefined, { from: 'routines:r-a' }); });
    await settle();
    await draw(h(SessionView, {
      target: { kind: 'session', id: 's1' },
      back: { label: 'Rutinas', href: '#/routines', go: () => {} },
      syncRoute: true,
      canvas,
      onOpenSession() {},
      onGone() {},
    }));
    await flush();
    assert.ok(box.querySelector('.bt-session-canvas'), 'the canvas first');
    await act(async () => { go('session', 's1', 'git'); });
    await settle();
    assert.equal(box.querySelector('.bt-session-canvas'), null, 'the session tab replaces the canvas');
    assert.equal(location.hash, '#/session/s1/git?from=routines%3Ar-a', 'and the origin stays');
  });
});describe('editing a recipe or skill by hand', () => {
  const editView = {
    name: 'revisar-contrato', kind: 'recipe' as const, description: 'Revisa un contrato.', instructions: '# Revisar\n\nLee el contrato.',
    etag: 'e1', recipe: { title: 'Revisar un contrato', fields: [], needsFiles: false, modelMayUse: false },
  };
  beforeEach(() => {
    server.routes['GET /api/library/edit'] = () => editView;
    server.routes['POST /api/library/save'] = { name: 'revisar-contrato', etag: 'e2' };
  });

  it('loads the piece as it was opened and saves with its fingerprint', async () => {
    await draw(h(PieceEdit, { name: 'revisar-contrato', kind: 'recipe', origin: { kind: 'recipes', name: 'revisar-contrato' }, onGone: () => {} }));
    await flush();
    assert.equal((box.querySelector('#re-name') as HTMLInputElement).value, 'revisar-contrato');
    assert.equal((box.querySelector('#re-desc') as HTMLTextAreaElement).value, 'Revisa un contrato.');
    const description = box.querySelector<HTMLTextAreaElement>('#re-desc')!;
    await act(async () => { description.value = 'Revisa un contrato y dice qué falta.'; description.dispatchEvent(new Event('input', { bubbles: true })); });
    const form = box.querySelector<HTMLFormElement>('form.ac-edit')!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    const body = server.to('POST /api/library/save').at(-1)!.body as Record<string, unknown>;
    assert.equal(body.mode, 'change');
    assert.equal(body.kind, 'recipe');
    assert.equal(body.etag, 'e1', 'the fingerprint it was opened with');
    assert.equal(body.description, 'Revisa un contrato y dice qué falta.');
    assert.equal(body.name, 'revisar-contrato', 'the name never changes');
  });

  it('400 fields go next to their field', async () => {
    server.routes['POST /api/library/save'] = failure(400, 'invalid', { fields: [{ path: 'instructions', code: 'empty' }] });
    await draw(h(PieceEdit, { name: 'revisar-contrato', kind: 'recipe', origin: { kind: 'recipes', name: 'revisar-contrato' }, onGone: () => {} }));
    await flush();
    const form = box.querySelector<HTMLFormElement>('form.ac-edit')!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    assert.equal(box.querySelector('#re-instructions')!.getAttribute('aria-invalid'), 'true');
    assert.ok(box.querySelector('#re-instructions-help'), 'its field says it');
  });

  it('409 changed: it says so, re-reads the piece, and only writes again when asked', async () => {
    let reads = 0;
    server.routes['GET /api/library/edit'] = () => { reads++; return reads === 1 ? editView : { ...editView, description: 'Ahora dice otra cosa.', etag: 'e9' }; };
    server.routes['POST /api/library/save'] = failure(409, 'changed');
    await draw(h(PieceEdit, { name: 'revisar-contrato', kind: 'recipe', origin: { kind: 'recipes', name: 'revisar-contrato' }, onGone: () => {} }));
    await flush();
    const form = box.querySelector<HTMLFormElement>('form.ac-edit')!;
    await act(async () => { form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true })); });
    await flush();
    assert.match(text(box), /Ha cambiado mientras tanto/);
    assert.ok(text(box).includes(tr('automate.edit.changedFields', { fields: tr('automate.canvas.description') })), 'what changed, named');
    assert.equal(reads, 2, 'the piece as it is now was read');
    const reload = [...box.querySelectorAll<HTMLButtonElement>('.ac-edit-changed button')].find((b) => text(b) === t.value('automate.edit.reload'))!;
    await act(async () => { reload.click(); });
    await flush();
    assert.equal((box.querySelector('#re-desc') as HTMLTextAreaElement).value, 'Ahora dice otra cosa.');
  });
});

describe('the runs of a recipe', () => {
  it('only the sessions it launched, with their state and documents; «Abrir la sesión» keeps its origin', async () => {
    sessions.value = [
      summaryOf({ id: 's1', name: 'Acta', createdAt: 3_000, recipe: { name: 'revisar-contrato', layer: 'user-local' } }),
      summaryOf({ id: 's2', name: 'Otra capa', createdAt: 2_000, recipe: { name: 'revisar-contrato', layer: 'project:/w' } }),
      summaryOf({ id: 's3', name: 'Sin receta', createdAt: 1_000 }),
    ];
    server.routes['GET /api/deliverables'] = { delivered: [row({ id: 'd1', sessionId: 's1', path: '/w/acta.md', rel: 'acta.md' })], suggested: [], projects: [] };
    await draw(h(RecipeRuns, { r: recipe() }));
    await flush();
    const rows = [...box.querySelectorAll('.ac-run')];
    assert.equal(rows.length, 1, 'only the one launched from this recipe and layer');
    assert.match(text(rows[0]!), /acta\.md/, 'its document');
    assert.match(text(rows[0]!), new RegExp(tr('automate.canvas.openSession')));
    // The document opens in the canvas with the reader of Entregables and its ×.
    await act(async () => { [...rows[0]!.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === 'acta.md')!.click(); });
    await flush();
    assert.ok(box.querySelector('.bt-deliv-reader'), 'the reader');
    await act(async () => { box.querySelector<HTMLButtonElement>('.bt-deliv-reader .bt-reader-close')!.click(); });
    await flush();
    // The session, with the recipe as where it comes from.
    await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.ac-run-open')].find((b) => text(b) === tr('automate.canvas.openSession'))!.click(); });
    assert.equal(location.hash, '#/session/s1?from=recipes%3Arevisar-contrato');
  });

  it('with none yet, says so', async () => {
    sessions.value = [summaryOf({ id: 's3', name: 'Sin receta' })];
    await draw(h(RecipeRuns, { r: recipe() }));
    await flush();
    assert.equal(box.querySelectorAll('.ac-run').length, 0);
    assert.match(text(box), new RegExp(tr('automate.runs.noneRecipe')));
  });
});

describe('the regressions of the runs table', () => {
  it('a document being read is not unmounted when the tray ticks', async () => {
    server.routes['GET /api/deliverables'] = { delivered: [row()], suggested: [], projects: [] };
    location.hash = '#/routines/r-r1?tab=runs&doc=d1';
    await act(async () => { window.dispatchEvent(new HashChangeEvent('hashchange')); });
    await draw(h(LocalRuns, { r: routine({ runs: [run({ files: [{ path: 'informe.md', at: Date.now() }] })] }) }));
    await flush();
    assert.ok(box.querySelector('.bt-deliv-reader'), 'the reader, open');
    await act(async () => { deliverablesTick.value++; });
    await flush();
    assert.ok(box.querySelector('.bt-deliv-reader'), 'the reader stays while its rows come again');
  });

  it('a skipped run: its streak, its time and the session it links to, as a thin line', async () => {
    const r = routine({ runs: [run({ status: 'skipped', skipped: 3, lastSkipAt: Date.now() - 1_000, skippedSession: 's9' })] });
    await draw(h(LocalRuns, { r }));
    const rowEl = box.querySelector('.rc-skip')!;
    assert.ok(rowEl, 'the streak, as a thin line');
    assert.equal(box.querySelector('.rc-run'), null, 'never a card');
    assert.match(text(rowEl), new RegExp(tr('routines.skippedMany', { n: 3 })));
    const see = [...rowEl.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr('routines.skippedSee'))!;
    assert.ok(see, 'the session that goes');
    await act(async () => { see.click(); });
    assert.equal(location.hash, '#/session/s9?from=routines%3Ar-r1');
  });

  it('a recovered run says so, with its cost and its worktree', async () => {
    sessions.value = [summaryOf({ id: 's1', name: 'Sesión', projectPath: '/w/informes', totalCostUsd: 0.42 })];
    projects.value = [{ id: 'p1', path: '/w/informes', name: 'informes', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 } as ProjectView];
    const r = routine({ runs: [run({ recovered: true, sessionId: 's1', worktree: '/w/informes/.claude/worktrees/x' })] });
    await draw(h(LocalRuns, { r }));
    const rowEl = box.querySelector('.rc-run')!;
    assert.match(text(rowEl), new RegExp(tr('routines.recovered')));
    assert.match(text(rowEl), /0,42/, `the cost: ${text(rowEl)}`);
    assert.ok(rowEl.querySelector('.rc-run-wt'), 'its worktree');
  });

  it('shows five documents, and «y N más» unfolds the rest in the card', async () => {
    const files = Array.from({ length: 7 }, (_, i) => ({ path: `f${i}.md`, at: 1 }));
    await draw(h(LocalRuns, { r: routine({ runs: [run({ files })] }) }));
    assert.equal(box.querySelectorAll('.rc-run-docs .run-left-file').length, 5);
    const more = [...box.querySelectorAll<HTMLButtonElement>('.rc-run-docs .run-left-more')].find((b) => text(b) === tr('routines.leftMore', { n: 2 }))!;
    assert.ok(more, '«y 2 más», a button');
    await act(async () => { more.click(); });
    await flush();
    assert.equal(box.querySelectorAll('.rc-run-docs .run-left-file').length, 7, 'the sixth and the seventh, in the card');
    assert.equal(box.querySelector('.rc-run-docs .run-left-more'), null, 'nothing left to unfold');
  });

  it('opens a document with its × focused, and Esc in «Pedir un cambio» closes only the form', async () => {
    server.routes['GET /api/deliverables'] = { delivered: [row()], suggested: [], projects: [] };
    const r = routine({ runs: [run({ files: [{ path: 'informe.md', at: Date.now() }] })] });
    await draw(h(LocalRuns, { r }));
    await flush();
    await act(async () => { box.querySelector<HTMLButtonElement>('.run-left-file')!.click(); });
    await flush();
    assert.ok(box.querySelector('.bt-deliv-reader'));
    assert.equal((document.activeElement as HTMLElement | null)?.getAttribute('aria-label'), tr('deliverables.closeCopy'), 'the focus, on the ×');
    const ask = [...box.querySelectorAll<HTMLButtonElement>('.bt-deliv-reader button')].find((b) => b.getAttribute('aria-label') === tr('deliverables.askChange'))!;
    await act(async () => { ask.click(); });
    const input = box.querySelector<HTMLInputElement>('.bt-reader-ask-input')!;
    assert.ok(input, 'the form');
    await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
    await flush();
    assert.equal(box.querySelector('.bt-reader-ask'), null, 'the form closes');
    assert.ok(box.querySelector('.bt-deliv-reader'), 'the document stays');
  });

  it('keeps the list scroll across a document and gives the focus back to its file', async () => {
    server.routes['GET /api/deliverables'] = { delivered: [row()], suggested: [], projects: [] };
    const scroller = document.createElement('div');
    scroller.className = 'ac-body';
    document.body.append(scroller);
    scroller.scrollTop = 120;
    try {
      const r = routine({ runs: [run({ files: [{ path: 'informe.md', at: Date.now() }] })] });
      await draw(h(LocalRuns, { r }));
      await flush();
      const file = box.querySelector<HTMLButtonElement>('[data-run-doc="informe.md"]')!;
      await act(async () => { file.click(); });
      await flush();
      assert.ok(box.querySelector('.bt-deliv-reader'));
      const close = box.querySelector<HTMLButtonElement>('.bt-reader-close')!;
      await act(async () => { close.click(); });
      await flush();
      // The entry was pushed from this list: its × goes back, and the list comes as it was.
      assert.doesNotMatch(location.hash, /doc=d1/);
      await until(() => scroller.scrollTop === 120 && (document.activeElement as HTMLElement | null)?.getAttribute('data-run-doc') === 'informe.md', 'the list as it was, the focus on its file');
      assert.equal(scroller.scrollTop, 120, 'the scroll');
      assert.equal((document.activeElement as HTMLElement | null)?.getAttribute('data-run-doc'), 'informe.md', 'the focus, back on its file');
    } finally {
      scroller.remove();
    }
  });

  it('a file with no deliverable row — or with Entregables off — opens under the reader bar', async () => {
    server.routes['GET /api/deliverables'] = { delivered: [], suggested: [], projects: [] };
    projects.value = [{ id: 'p1', path: '/w/informes', name: 'informes', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 } as ProjectView];
    const r = routine({ runs: [run({ files: [{ path: 'informe.md', at: Date.now() }] })] });
    await draw(h(LocalRuns, { r }));
    await flush();
    await act(async () => { box.querySelector<HTMLButtonElement>('[data-run-doc="informe.md"]')!.click(); });
    await flush();
    assert.match(location.hash, /run=run1/);
    assert.match(location.hash, /file=informe\.md/);
    assert.ok(box.querySelector('.ac-file-slot .bt-reader-head'), 'the reader bar');
    assert.ok(box.querySelector('.ac-file-slot .ac-file-body'), 'the Files viewer, inside the canvas');
  });

  it('the model switch is in the Vista, reachable without launching', async () => {
    let toggled = 0;
    await draw(h(RecipeVista, { r: recipe({ canLaunch: false }), onModelMayUse: () => { toggled++; } }));
    const sw = box.querySelector<HTMLButtonElement>('.ds-sheet [role="switch"]');
    assert.ok(sw, 'the switch, in the document');
    await act(async () => { sw!.click(); });
    assert.equal(toggled, 1);
  });

  it('a recipe with nothing to ask for draws no «What it asks for»', async () => {
    await draw(h(RecipeVista, { r: recipe({ fields: [], needsFiles: false }) }));
    assert.ok(!text(box).includes(tr('automate.canvas.fields')));
  });

  it('a routine with a recipe: its values, attachments and indications; unknown, said', async () => {
    await draw(h(RoutineDraftVista, { r: routine({ recipe: { name: 'informe', values: { mes: 'Octubre' }, attachments: [{ path: 'ventas.csv', folder: false }], indications: 'Solo la tienda de Valencia.' } }) }));
    const doc = text(box);
    assert.match(doc, new RegExp(tr('recipes.run.attachments')));
    assert.match(doc, /ventas\.csv/);
    assert.match(doc, /Solo la tienda de Valencia/);
    assert.ok(doc.includes(tr('automate.canvas.recipe')));
    await draw(h(RoutineDraftVista, { r: routine({ recipe: { no: 'name' } }) }));
    assert.ok(text(box).includes(tr('recipes.run.unknown')), 'an unknown one, said');
    assert.ok(text(box).includes(tr('automate.canvas.recipe')), 'not «La orden»');
  });
});

describe('the runs as cards', () => {
  const MD = '**Verda** (antes de ayer)\n# Hecho\nMira [el informe](http://x.test/i) y `ventas.csv`, _todo_ bien';

  it('a run\'s said text is its last message as plain text, without the Markdown marks', async () => {
    const r = routine({ runs: [run({ said: MD })] });
    await draw(h(LocalRuns, { r }));
    const said = text(box.querySelector('.rc-run-said-text'));
    assert.equal(said, 'Verda (antes de ayer) · Hecho · Mira el informe y ventas.csv, todo bien');
  });

  it('a recipe run\'s note too', async () => {
    sessions.value = [summaryOf({ id: 's1', name: 'Acta', createdAt: 3_000, lastText: MD, recipe: { name: 'revisar-contrato', layer: 'user-local' } })];
    await draw(h(RecipeRuns, { r: recipe() }));
    await flush();
    assert.equal(text(box.querySelector('.ac-run-note')), 'Verda (antes de ayer) · Hecho · Mira el informe y ventas.csv, todo bien');
  });

  it('a script run draws no cost at all; a session with its cost does; a zero cost is no cost', async () => {
    sessions.value = [
      summaryOf({ id: 's1', name: 'Sesión', projectPath: '/w/informes', totalCostUsd: 0.42 }),
      summaryOf({ id: 's2', name: 'Gratis', projectPath: '/w/informes', totalCostUsd: 0 }),
    ];
    const r = routine({ runs: [run({ id: 'a', logPath: '/runs/a.log' }), run({ id: 'b', at: Date.now() - 7_200_000, sessionId: 's1' }), run({ id: 'c', at: Date.now() - 7_300_000, sessionId: 's2' })] });
    await draw(h(LocalRuns, { r }));
    const [script, ai, free] = [...box.querySelectorAll('.rc-run')];
    assert.equal(script!.querySelector('.rc-run-cost'), null, 'no cost, not even «—», for a script');
    assert.doesNotMatch(text(script), /—/);
    assert.match(text(ai!.querySelector('.rc-run-cost')), /0,42/);
    assert.equal(free!.querySelector('.rc-run-cost'), null, 'a zero cost is not shown');
    assert.doesNotMatch(text(free), /0,00/);
  });

  it('the documents are chips in their own line, each keeping its whole name in its tip', async () => {
    const files = [{ path: 'carpeta/informe-trimestral-muy-largo.md', at: 1 }, { path: 'otro.csv', at: 1 }];
    await draw(h(LocalRuns, { r: routine({ runs: [run({ files, logPath: '/runs/run1.log' })] }) }));
    const card = box.querySelector('.rc-run')!;
    const docs = card.querySelector('.rc-run-docs')!;
    assert.equal(docs.querySelectorAll('.run-left-file').length, 2);
    assert.match(docs.querySelector('.run-left-file')!.getAttribute('data-tip') ?? '', /carpeta\/informe-trimestral-muy-largo\.md/);
    assert.equal(docs.querySelector('.rc-run-actions'), null, 'the actions are not among the documents');
    assert.ok(card.querySelector('.rc-run-actions'), 'they are on their own side of the line');
  });

  it('«Arreglarla» and «Qué hizo» stay at the right of every card, also with no documents', async () => {
    await draw(h(LocalRuns, { r: routine({ runs: [run()] }) }));
    const card = box.querySelector('.rc-run')!;
    assert.equal(text(card.querySelector('.rc-run-nodocs')), tr('automate.canvas.noDocs'));
    assert.ok(card.querySelector('.rc-run-actions .run-fix'), '«Arreglarla», where it was');
    const what = [...card.querySelectorAll<HTMLButtonElement>('.rc-run-actions button')].find((b) => text(b) === tr('automate.canvas.whatDid'))!;
    assert.equal(what.getAttribute('aria-expanded'), 'false');
  });
});

describe('Editar of a recipe or skill sits on the desk and sheet of Vista', () => {
  it('its form, and the note of a draft open elsewhere, too', async () => {
    server.routes['GET /api/library/edit'] = { kind: 'recipe', name: 'revisar-contrato', description: 'Revisa.', instructions: 'Lee.', etag: 'e1', recipe: { title: 'Revisar', fields: [], needsFiles: false, modelMayUse: false } };
    await draw(h(PieceEdit, { name: 'revisar-contrato', kind: 'recipe', origin: { kind: 'recipes', name: 'revisar-contrato' }, onGone: () => {} }));
    await flush();
    assert.ok(box.querySelector(':scope > .ds-desk > .ds-sheet > form.ac-edit'), box.innerHTML.slice(0, 300));
    sessions.value = [summaryOf({ id: 's1', name: 'Otra' })];
    await draw(h(PieceEdit, { name: 'revisar-contrato', kind: 'recipe', editing: { sessionId: 's1' }, origin: { kind: 'recipes', name: 'revisar-contrato' }, onGone: () => {} }));
    assert.ok(box.querySelector(':scope > .ds-desk > .ds-sheet > .ac-edit-elsewhere'), box.innerHTML.slice(0, 300));
  });
});
