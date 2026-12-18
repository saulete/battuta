import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AutomationView, ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * Recipes and skills in a session's «Automatizar» (spec 6, phases 2 and 3, the page): one «nueva» per
 * kind whose module is on, the Library editor's form in the tab, proposals that fill it as a routine's
 * do (asking before overwriting hand edits), «Probar» with a one-line task, «Guardar» naming only a
 * piece the server offered, the marks and the created list by kind, and «Pedir un cambio».
 */
mock.timers.enable({ apis: ['setInterval'] });
const media = (q: string) => ({ matches: !/max-width/.test(q), media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false });
(globalThis as { matchMedia?: unknown }).matchMedia = media;
(window as unknown as { matchMedia: unknown }).matchMedia = media;
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const s1: SessionSummary = summaryOf({
  id: 's1', name: 'informe', projectPath: p1.path, cwd: p1.path,
  automations: [{ kind: 'recipe', id: 'revisar', name: 'Revisar un contrato' }, { kind: 'skill', id: 'resumen', name: 'resumen' }, { kind: 'skill', id: 'actas', name: 'actas' }],
});
const empty = (): AutomationView => ({ sessionId: 's1', draft: null, creations: [] });
type Draft = NonNullable<AutomationView['draft']>;
const pieceDraft = (kind: 'recipe' | 'skill', over: Partial<Draft> = {}): AutomationView => ({
  sessionId: 's1',
  draft: { id: 'd-1', kind, form: null, proposal: null, savedAt: null, trials: [], pieceForm: null, ...over },
  creations: [],
});
const skillProposal = (id: string, name = 'resumen') => ({ id, kind: 'skill' as const, draft: { name, description: 'Resume un texto', instructions: 'Resume en tres líneas.' }, at: 1 });
let automation: AutomationView = empty();
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions': [s1],
  'GET /api/projects': [p1],
  'GET /api/sessions/s1': { summary: s1, items: [], seq: 1 },
  'GET /api/sessions/s1/automation': () => automation,
  'POST /api/sessions/s1/automation/draft': (c: { body: unknown }) => { automation = pieceDraft((c.body as { kind: 'recipe' | 'skill' }).kind); return automation; },
  'POST /api/sessions/s1/automation/discard': () => { automation = empty(); return { ok: true }; },
  'POST /api/sessions/s1/automation/form': () => ({ ok: true }),
  'POST /api/sessions/s1/automation/save': (c: { body: unknown }) => {
    const f = (c.body as { form: { piece: 'recipe' | 'skill'; name: string } }).form;
    automation = { ...empty(), creations: [{ kind: f.piece, id: f.name, name: f.name }] };
    return { kind: f.piece, id: f.name, name: f.name, etag: 'e2' };
  },
  'POST /api/sessions/s1/automation/try': () => ({ trialId: 'tr1', sessionId: 't1' }),
  'POST /api/sessions/s1/messages': () => ({ ok: true }),
  'GET /api/sessions/s1/usage': { turns: [] },
  'GET /api/sessions/s1/generated': { files: [], partial: false },
  'GET /api/sessions/s1/context': { context: null },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
});
const { appState, t, tab, route, routeId } = await import('../web/src/store.ts');
const { sessions, chats, projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { toast } = await import('../web/src/toast.ts');
const { automationViews, automationDrafts, automationPieces, automationLocked, automationTab, automationProposing, automationAsked, automationSeen, resetAutomationVisit, KEEP_FORM_MS } = await import('../web/src/automation.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { EditButton } = await import('../web/src/builder/PieceChange.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);

async function show(on = ['routines', 'recipes', 'library', 'worktrees', 'vcs']): Promise<void> {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on, ask: false } });
  sessions.value = [s1];
  chats.value = { s1: [] };
  projects.value = [p1];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  recipesView.value = { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } } as never;
  automationViews.value = {};
  automationDrafts.value = {};
  automationPieces.value = {};
  automationLocked.value = {};
  automationSeen.value = {};
  resetAutomationVisit();
  automationProposing.value = {};
  automationAsked.value = {};
  automationTab.value = { sessionId: 's1', tab: 'automate' };
  route.value = 'session';
  routeId.value = 's1';
  tab.value = 'chat';
  location.hash = '#/session/s1';
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  // The tab's view comes from the server: it is in once the panel shows it.
  for (let i = 0; i < 20 && !box.querySelector('.automate-tab .automate'); i++) await act(() => settle(30));
}
const pane = () => box.querySelector('.automate-tab')!;
const button = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === label || text(b) === label || text(b).startsWith(label));
const taskField = () => [...pane().querySelectorAll<HTMLInputElement>('input')].find((i) => !!i.labels?.[0] && text(i.labels[0]) === tr()('builder.piece.task'))!;
async function click(el: Element | undefined | null) { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await act(() => settle(30)); }
async function type(el: Element | null, value: string) { assert.ok(el, 'the field is there'); await act(async () => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }); await act(() => settle(20)); }
const kept = () => new Promise<void>((r) => setTimeout(r, KEEP_FORM_MS + 100));

afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  confirmState.value = null;
  server.calls.length = 0;
  automation = empty();
  tab.value = 'chat';
});

test('the empty tab offers one «nueva» per kind whose module is on, with its icon', async () => {
  await show();
  for (const k of ['session.automateNew', 'session.automateNewRecipe', 'session.automateNewSkill'] as const) assert.ok(button(pane(), tr()(k)), k);
  await show(['routines', 'worktrees']);
  assert.ok(button(pane(), tr()('session.automateNew')));
  assert.equal(button(pane(), tr()('session.automateNewRecipe')), undefined, 'Recetas off: no «Receta nueva»');
  assert.equal(button(pane(), tr()('session.automateNewSkill')), undefined, 'Biblioteca off: no «Skill nueva»');
});

test('«Receta nueva» opens the Library editor\'s form in the tab, without spending', async () => {
  await show();
  await click(button(pane(), tr()('session.automateNewRecipe')));
  const call = server.to('POST /api/sessions/s1/automation/draft')[0]!;
  assert.deepEqual(call.body, { kind: 'recipe' });
  assert.equal(server.to('POST /api/sessions/s1/messages').length, 0, 'nothing spent');
  assert.match(text(pane().querySelector('.automate-title')), new RegExp(tr()('builder.automate.draftRecipe')));
  assert.ok(pane().querySelector('#re-title'), 'a recipe\'s title');
  assert.ok(pane().querySelector('#re-instructions'), 'its instructions');
  assert.equal(pane().querySelector('#rn-name'), null, 'not a routine\'s form');
  const kind = [...pane().querySelectorAll('.re-kind [role=radio]')].find((b) => b.getAttribute('aria-checked') === 'true');
  assert.equal(text(kind), tr()('recipes.editor.kindRecipe'));
});

test('a skill proposal fills the form unasked; «Guardar» names the piece it offered, and the created list opens it in Skills', async () => {
  automation = pieceDraft('skill', { pieceProposal: skillProposal('p1'), pieceOffers: [{ name: 'resumen', kind: 'skill' }] });
  await show();
  assert.equal((pane().querySelector('#re-name') as HTMLInputElement).value, 'resumen');
  assert.match((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, /tres líneas/);
  await click(button(pane(), tr()('builder.automate.save')));
  const body = server.to('POST /api/sessions/s1/automation/save')[0]!.body as { form: { piece: string; name: string }; proposalId?: string; replaces?: string };
  assert.deepEqual([body.form.piece, body.form.name, body.proposalId, body.replaces], ['skill', 'resumen', 'p1', 'resumen']);
  const link = [...pane().querySelectorAll<HTMLButtonElement>('.automate-created-list button')].find((b) => /resumen/.test(text(b)));
  assert.ok(link, 'listed as made in this session');
  await click(link);
  assert.match(location.hash, /^#\/library\/resumen/);
});

test('a proposal over hand edits asks first, naming both; «no» keeps what was written', async () => {
  automation = pieceDraft('skill', { pieceForm: { piece: 'skill', name: 'mia', description: 'La mía', instructions: 'Lo mío.' } });
  await show();
  await type(pane().querySelector('#re-instructions'), 'Lo mío, cambiado.');
  automation = pieceDraft('skill', { pieceForm: { piece: 'skill', name: 'mia', description: 'La mía', instructions: 'Lo mío.' }, pieceProposal: skillProposal('p2', 'otra') });
  automationViews.value = { s1: automation };
  await act(() => settle(30));
  assert.equal(confirmState.value?.title, tr()('builder.automate.replaceTitle'));
  assert.match(confirmState.value!.body, /mia[\s\S]*otra|otra[\s\S]*mia/);
  await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
  await act(() => settle(20));
  assert.match((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, /cambiado/);
});

test('«Probar» a skill asks for its one-line task, then tries it Manual unless the person chose another', async () => {
  automation = pieceDraft('skill', { pieceForm: { piece: 'skill', name: 'resumen', description: 'Resume', instructions: 'Resume.' } });
  await show();
  const task = taskField();
  assert.ok(task.labels?.[0] && text(task.labels[0]) === tr()('builder.piece.task'), 'the task field has its label');
  await click(button(box.querySelector('.automate-actions')!, tr()('builder.trial.try')));
  assert.equal(server.to('POST /api/sessions/s1/automation/try').length, 0, 'not without a task');
  assert.equal(taskField().getAttribute('aria-invalid'), 'true', 'the task says it is missing');
  await type(taskField(), 'resume el último acta');
  await click(button(box.querySelector('.automate-actions')!, tr()('builder.trial.try')));
  const body = server.to('POST /api/sessions/s1/automation/try')[0]!.body as { task: string; choice: { permissionMode: string } };
  assert.equal(body.task, 'resume el último acta');
  assert.equal(body.choice.permissionMode, 'default');
});

/** The form save as the server keeps it: the piece's form and the marks, read back on the next load. */
function keepPieceRoute(): void {
  server.routes['POST /api/sessions/s1/automation/form'] = (c: { body: unknown }) => {
    const { draft: _which, form, ...marks } = c.body as { draft: unknown; form: NonNullable<Draft['pieceForm']> } & Record<string, unknown>;
    automation = { ...automation, draft: { ...automation.draft!, kind: form.piece, pagePieceForm: form, page: { form: null, ...marks, at: 100 } as never } };
    return { ok: true };
  };
}
const saves = () => server.to('POST /api/sessions/s1/automation/form').map((c) => c.body as { form: { piece: string; name: string; instructions: string }; appliedFrom?: string; handled?: string; touched?: string[] });
const emptyPiece = (kind: 'recipe' | 'skill') => ({ piece: kind, name: '', description: '', instructions: '', ...(kind === 'recipe' ? { fields: [], needsFiles: false, modelMayUse: false } : {}) }) as NonNullable<Draft['pieceForm']>;
const proposalOf = (kind: 'recipe' | 'skill', id: string) => ({ id, kind, draft: { name: 'resumen', description: 'Resume un texto', instructions: 'Resume en tres líneas.', ...(kind === 'recipe' ? { recipe: { title: 'Resumen', fields: [] } } : {}) }, at: 1 }) as never;

for (const kind of ['recipe', 'skill'] as const) {
  test(`${kind}: clicking the kind already chosen is no hand edit: only what is typed is kept as touched`, async () => {
    automation = pieceDraft(kind);
    keepPieceRoute();
    await show();
    const word = tr()(kind === 'recipe' ? 'recipes.editor.kindRecipe' : 'recipes.editor.kindSkill');
    await click([...pane().querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find((b) => text(b) === word));
    await type(pane().querySelector('#re-instructions'), 'Lo escribo yo.');
    await kept();
    assert.deepEqual(saves().at(-1)!.touched, ['instructions']);
  });

  test(`${kind}: an empty form with «kind» touched takes the proposal unasked, in the same visit, on coming back and after a reload`, async () => {
    automation = pieceDraft(kind, { pagePieceForm: emptyPiece(kind), page: { form: null, touched: ['kind'], at: 9 } as never, pieceProposal: proposalOf(kind, 'p30') });
    keepPieceRoute();
    await show();
    assert.equal(confirmState.value, null, 'nothing asked');
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.');
    await kept();
    // The applied form, appliedFrom and handled reach the server in one save, never handled alone.
    assert.ok(saves().length > 0);
    assert.ok(saves().every((b) => !b.handled || (b.appliedFrom === b.handled && b.form.instructions === 'Resume en tres líneas.')));
    assert.equal(saves().at(-1)!.appliedFrom, 'p30');
    assert.equal(saves().at(-1)!.form.piece, kind);
    await act(async () => { render(null, box); });
    await act(async () => { render(h(SessionsWorkspace, {}), box); });
    await act(() => settle(30));
    assert.equal(confirmState.value, null, 'nothing asked on coming back');
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.');
    await show();
    assert.equal(confirmState.value, null, 'nothing asked after a reload');
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.', 'the server kept the applied form');
  });

  test(`${kind}: recovery: an empty kept form with the proposal handled but never applied nor declined takes it again`, async () => {
    automation = pieceDraft(kind, { pagePieceForm: emptyPiece(kind), page: { form: null, handled: 'p31', at: 9 } as never, pieceProposal: proposalOf(kind, 'p31') });
    keepPieceRoute();
    await show();
    assert.equal(confirmState.value, null);
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.');
    await kept();
    assert.equal(saves().at(-1)!.appliedFrom, 'p31');
  });

  test(`${kind}: a declined proposal over an empty form is never applied by itself: offered, applied with one click, kept after a reload`, async () => {
    automation = pieceDraft(kind, { pagePieceForm: emptyPiece(kind), page: { form: null, handled: 'p32', declined: ['p32'], at: 9 } as never, pieceProposal: proposalOf(kind, 'p32') });
    keepPieceRoute();
    await show();
    assert.equal(confirmState.value, null, 'nothing asked');
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, '', 'not applied by itself');
    const offer = pane().querySelector<HTMLButtonElement>('.automate-offer button');
    assert.equal(offer?.getAttribute('aria-label'), tr()('builder.automate.offerApplyLabel', { name: 'resumen' }));
    await click(offer);
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.');
    assert.equal(pane().querySelector('.automate-offer'), null);
    await kept();
    const last = saves().at(-1)! as ReturnType<typeof saves>[number] & { declined?: string[] };
    assert.equal(last.appliedFrom, 'p32');
    assert.equal(last.handled, 'p32');
    assert.ok(!(last.declined ?? []).includes('p32'));
    await show();
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.', 'a reload finds it applied');
  });

  const mine = () => pieceDraft(kind, { pagePieceForm: { ...emptyPiece(kind), name: 'mia', description: 'La mía', instructions: 'Lo mío.' }, page: { form: null, touched: ['instructions'], at: 9 } as never, pieceProposal: proposalOf(kind, 'p33') });
  const declinedKept = () => saves().some((b) => ((b as { declined?: string[] }).declined ?? []).includes('p33'));

  for (const how of ['Esc', 'a click outside'] as const) {
    test(`${kind}: closing the question with ${how} is no «no»: nothing declined, asked again next time`, async () => {
      automation = mine();
      keepPieceRoute();
      await show();
      assert.equal(confirmState.value?.title, tr()('builder.automate.replaceTitle'));
      await act(async () => {
        if (how === 'Esc') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
        else (document.querySelector('.ds-dialog-back') as HTMLElement).click();
      });
      await act(() => settle(20));
      assert.equal(confirmState.value, null);
      await kept();
      assert.equal(declinedKept(), false, 'nothing declined');
      assert.match((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, /Lo mío/);
      // In the same visit the proposal stays within reach: «Aplicarla» asks again.
      await click(offerBtn());
      assert.equal(askedTitle(), tr()('builder.automate.replaceTitle'), 'asked again in the same visit');
      await click(modalButton(tr()('builder.automate.replace')));
      assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.', 'applied');
      assert.equal(pane().querySelector('.automate-offer'), null);
    });
  }

  test(`${kind}: closed unanswered, the question comes back on the next visit too`, async () => {
    automation = mine();
    keepPieceRoute();
    await show();
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    await act(() => settle(20));
    await show();
    assert.equal(askedTitle(), tr()('builder.automate.replaceTitle'), 'asked again');
    await act(async () => { confirmState.value?.onDismiss?.(); confirmState.value = null; });
  });

  test(`${kind}: «Cancelar» is the person's «no»: declined, kept, not asked by itself again; «Aplicarla» stays and asks first`, async () => {
    automation = mine();
    keepPieceRoute();
    await show();
    await click(modalButton(tr()('life.cancel')));
    await kept();
    assert.equal(declinedKept(), true);
    await show();
    assert.equal(confirmState.value, null, 'not asked by itself again');
    await click(offerBtn());
    assert.equal(askedTitle(), tr()('builder.automate.replaceTitle'), 'the click asks first over the person\'s work');
    await click(modalButton(tr()('builder.automate.replace')));
    assert.equal((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, 'Resume en tres líneas.');
  });

  test(`${kind}: across kinds: a routine proposed over a ${kind} typed by hand asks; Esc declines nothing and «Aplicarla» asks again; «Cancelar» declines`, async () => {
    automation = pieceDraft(kind, { pagePieceForm: { ...emptyPiece(kind), name: 'mia', description: 'La mía', instructions: 'Lo mío.' }, page: { form: null, touched: ['instructions'], at: 9 } as never,
      proposal: { id: 'pr1', at: 5, draft: { name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume' } as never } });
    keepPieceRoute();
    await show();
    assert.equal(askedTitle(), tr()('builder.automate.replaceTitle'));
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
    await act(() => settle(20));
    await kept();
    assert.ok(!saves().some((b) => ((b as { declined?: string[] }).declined ?? []).includes('pr1')), 'nothing declined');
    assert.match(text(pane().querySelector('.automate-offer')), /informe/);
    await click(offerBtn());
    assert.equal(askedTitle(), tr()('builder.automate.replaceTitle'), 'asked again in the same visit');
    await click(modalButton(tr()('life.cancel')));
    await kept();
    assert.ok(saves().some((b) => ((b as { declined?: string[] }).declined ?? []).includes('pr1')), 'declined');
    assert.match((pane().querySelector('#re-instructions') as HTMLTextAreaElement).value, /Lo mío/, 'the piece stays');
  });
}

const offerBtn = () => pane().querySelector<HTMLButtonElement>('.automate-offer button');
const modalButton = (label: string) => [...document.querySelectorAll<HTMLButtonElement>('.ds-dialog button')].find((b) => text(b) === label);
const askedTitle = () => (confirmState.value as { title: string } | null)?.title;

// The question as the person sees it: the real dialog, with its «Cancelar», Esc and the outside.
const { ConfirmDialog } = await import('../web/src/components/ConfirmDialog.tsx');
const dialogBox = document.createElement('div');
document.body.append(dialogBox);
await act(async () => { render(h(ConfirmDialog, {}), dialogBox); });

test('«Probar» a recipe: off with what is missing while empty, on once it can be tried', async () => {
  const tryBtn = () => [...box.querySelectorAll<HTMLButtonElement>('.automate-actions button')].find((b) => text(b) === tr()('builder.trial.try'))!;
  const note = () => text(box.querySelector('#automate-try-note'));
  automation = pieceDraft('recipe');
  await show();
  assert.equal(tryBtn().getAttribute('aria-disabled'), 'true');
  assert.ok(note() && note() !== tr()('routines.new.tryCost'));
  assert.equal(tryBtn().getAttribute('data-tip'), note(), 'the reason in its tooltip');
  assert.equal(tryBtn().getAttribute('aria-describedby'), 'automate-try-note', 'and read from the note');
  automation = pieceDraft('recipe', { pieceForm: { piece: 'recipe', name: 'resumen', title: 'Resumen', description: 'Resume', instructions: 'Resume.', fields: [], needsFiles: false, modelMayUse: false } });
  await show();
  assert.equal(tryBtn().getAttribute('aria-disabled'), null);
  assert.equal(tryBtn().getAttribute('aria-label'), null);
  assert.equal(note(), tr()('routines.new.tryCost'));
});

test('«Probar» a recipe or skill is off with its reason while the form cannot be tried', async () => {
  const tryBtn = () => [...box.querySelectorAll<HTMLButtonElement>('.automate-actions button')].find((b) => text(b) === tr()('builder.trial.try'))!;
  const note = () => text(box.querySelector('#automate-try-note'));
  automation = pieceDraft('skill');
  await show();
  assert.equal(tryBtn().getAttribute('aria-disabled'), 'true', 'an empty form');
  assert.ok(note().length > 0 && note() !== tr()('routines.new.tryCost'), 'it says what is missing');
  assert.equal(tryBtn().getAttribute('data-tip'), note());
  assert.equal(tryBtn().getAttribute('aria-label'), null, 'no second copy of the reason');
  automation = pieceDraft('skill', { pieceForm: { piece: 'skill', name: 'resumen', description: 'Resume', instructions: 'Resume.' } });
  await show();
  assert.equal(note(), tr()('builder.automate.taskRequired'), 'whole, but no example task yet');
  await type(taskField(), 'resume el acta');
  assert.equal(tryBtn().getAttribute('aria-disabled'), null);
  assert.equal(note(), tr()('routines.new.tryCost'));
});

test('a change of a piece keeps its name; its kind can be switched; saved from elsewhere with edits, it offers «Recargar»', async () => {
  automation = pieceDraft('recipe', {
    pieceName: 'revisar', savedAt: 3, pieceChanged: { edited: true },
    pieceForm: { piece: 'recipe', name: 'revisar', description: 'Revisa', instructions: 'Lee.', title: 'Revisar', fields: [] },
  });
  await show();
  assert.match(text(pane().querySelector('.automate-title')), new RegExp(tr()('builder.automate.changeRecipe')));
  const skill = [...pane().querySelectorAll<HTMLButtonElement>('.re-kind [role=radio]')].find((b) => text(b) === tr()('recipes.editor.kindSkill'));
  assert.equal(skill?.disabled, false, 'a recipe can be turned into a skill');
  assert.match(text(pane()), new RegExp(tr()('builder.automate.pieceMoved')));
  assert.ok(button(pane(), tr()('builder.automate.reload')));
});

test('«Guardar» of a change leaves the person in the session, with the chat and the «Automatizar» panel on screen', async () => {
  automation = pieceDraft('skill', {
    pieceName: 'resumen', savedAt: 3, pieceKind: 'skill',
    pieceForm: { piece: 'skill', name: 'resumen', description: 'Resume un texto', instructions: 'Resume en tres líneas.' },
  });
  await show();
  await click(button(pane(), tr()('builder.automate.save')));
  assert.equal(server.to('POST /api/sessions/s1/automation/save').length, 1, 'saved');
  await act(() => settle(30));
  assert.match(location.hash, /^#\/session\/s1/, 'still the session');
  assert.ok(box.querySelector('.automate-tab'), 'the «Automatizar» panel is still there');
  assert.ok(box.querySelector('.bt-composer-textarea'), 'and the session\'s box, to keep talking');
  assert.ok(toast.value, 'a notice says it was saved');
});

test('a recipe turned into a skill in the tab, with the Library list missing: it asks, saves with `convert` and «Deshacer» goes back over exactly what it wrote', async () => {
  const { libraryView } = await import('../web/src/library.ts');
  // The page's own list of «Tuya» is missing: the conversion is told by the server (`pieceKind`).
  libraryView.value = null;
  const before = { name: 'revisar', kind: 'recipe', description: 'Revisa', instructions: 'Lee.', etag: 'e1', recipe: { title: 'Revisar', fields: [{ id: 'c', title: 'Contrato' }], needsFiles: false, modelMayUse: true } };
  server.routes['GET /api/library/edit'] = before;
  server.routes['GET /api/library'] = { layers: [], proposals: [] };
  server.routes['POST /api/library/save'] = { name: 'revisar' };
  automation = pieceDraft('recipe', {
    pieceName: 'revisar', pieceKind: 'recipe', savedAt: 3,
    pieceForm: { piece: 'recipe', name: 'revisar', description: 'Revisa', instructions: 'Lee.', title: 'Revisar', fields: [{ id: 'c', title: 'Contrato' }] },
  });
  try {
    await show();
    const skill = [...pane().querySelectorAll<HTMLButtonElement>('.re-kind [role=radio]')].find((b) => text(b) === tr()('recipes.editor.kindSkill'));
    await click(skill);
    await click(button(pane(), tr()('builder.automate.save')));
    // Turning it into a skill loses its form: asked first, with the editor's own words.
    assert.equal(confirmState.value?.title, tr()('recipes.editor.warnTitle'));
    assert.match(String(confirmState.value?.body), new RegExp(tr()('recipes.editor.warnToSkill').slice(0, 20)));
    await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
    await act(() => settle(60));
    const saved = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { form: { piece: string; name: string }; convert?: boolean };
    assert.deepEqual([saved.form.piece, saved.form.name, saved.convert], ['skill', 'revisar', true]);
    // «Deshacer»: the recipe as it was, saved back only over the fingerprint the conversion's save answered.
    const undo = toast.value?.actions?.find((a) => a.label === tr()('builder.change.undo'));
    assert.ok(undo, 'a conversion can be undone');
    await act(async () => { undo!.run(); });
    await act(() => settle(60));
    const back = server.to('POST /api/library/save').at(-1)!.body as { mode: string; kind: string; name: string; etag: string; fields?: unknown[] };
    assert.deepEqual([back.mode, back.kind, back.name, back.etag], ['change', 'recipe', 'revisar', 'e2']);
    assert.equal(back.fields?.length, 1, 'with its form');
  } finally {
    libraryView.value = null;
    delete server.routes['GET /api/library/edit'];
    delete server.routes['GET /api/library'];
    delete server.routes['POST /api/library/save'];
  }
});

test('a skill turned into a recipe in the tab: it asks first and saves with `convert`', async () => {
  server.routes['GET /api/library/edit'] = { name: 'notas', kind: 'skill', description: 'Notas', instructions: 'Toma notas.', etag: 'e1' };
  server.routes['GET /api/library'] = { layers: [], proposals: [] };
  automation = pieceDraft('skill', {
    pieceName: 'notas', pieceKind: 'skill', savedAt: 3,
    pieceForm: { piece: 'skill', name: 'notas', description: 'Notas', instructions: 'Toma notas.' },
  });
  try {
    await show();
    const recipe = [...pane().querySelectorAll<HTMLButtonElement>('.re-kind [role=radio]')].find((b) => text(b) === tr()('recipes.editor.kindRecipe'));
    await click(recipe);
    await click(button(pane(), tr()('builder.automate.save')));
    assert.equal(confirmState.value?.title, tr()('recipes.editor.warnTitle'), 'a conversion always asks');
    assert.match(String(confirmState.value?.body), /notas/);
    await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
    await act(() => settle(60));
    const saved = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { form: { piece: string }; convert?: boolean };
    assert.deepEqual([saved.form.piece, saved.convert], ['recipe', true]);
  } finally {
    delete server.routes['GET /api/library/edit'];
    delete server.routes['GET /api/library'];
  }
});

// A change of a recipe that takes a field away, or changes its type, while routines launch it with a value
// for that field: said before it goes, with those routines by name; a field no routine fills is not.
const recipeBefore = { name: 'revisar', kind: 'recipe', description: 'Revisa', instructions: 'Lee.', etag: 'e1', recipe: { title: 'Revisar', fields: [{ id: 'c', title: 'Contrato' }, { id: 'n', title: 'Notas' }], needsFiles: false, modelMayUse: true } };
const usingRoutines = [
  { id: 'r1', name: 'Informe del lunes', recipe: { name: 'revisar', values: { c: 'contrato.pdf' } } },
  { id: 'r2', name: 'Otra cosa', recipe: { name: 'otra', values: { c: 'x' } } },
];
async function withRecipeChange(form: { fields: { id: string; title: string; options?: string[] }[] }, run: () => Promise<void>, over: Partial<Draft> = {}) {
  server.routes['GET /api/library/edit'] = recipeBefore;
  server.routes['GET /api/library'] = { layers: [], proposals: [] };
  server.routes['GET /api/routines'] = { routines: usingRoutines, scheduled: [], proposals: [], attention: [] };
  routinesView.value = { routines: usingRoutines as never, scheduled: [], proposals: [], attention: [] };
  automation = pieceDraft('recipe', {
    pieceName: 'revisar', pieceKind: 'recipe', savedAt: 3,
    pieceForm: { piece: 'recipe', name: 'revisar', description: 'Revisa', instructions: 'Lee.', title: 'Revisar', fields: recipeBefore.recipe.fields },
    pagePieceForm: { piece: 'recipe', name: 'revisar', description: 'Revisa', instructions: 'Lee.', title: 'Revisar', fields: form.fields },
    ...over,
  });
  try { await show(); await run(); } finally {
    delete server.routes['GET /api/library/edit'];
    delete server.routes['GET /api/library'];
    delete server.routes['GET /api/routines'];
  }
}
const saveCount = () => server.to('POST /api/sessions/s1/automation/save').length;

test('a recipe change that takes away a field a routine fills asks first, naming the routine; «Cancelar» saves nothing', async () => {
  await withRecipeChange({ fields: [{ id: 'n', title: 'Notas' }] }, async () => {
    const before = saveCount();
    await click(button(pane(), tr()('builder.automate.save')));
    assert.equal(confirmState.value?.title, tr()('recipes.editor.warnTitle'));
    const body = String(confirmState.value?.body);
    assert.match(body, /Contrato/, 'which field');
    assert.match(body, /Informe del lunes/, 'the routine that fills it, by name');
    assert.doesNotMatch(body, /Otra cosa/, 'never a routine of another recipe');
    await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
    await act(() => settle(30));
    assert.equal(saveCount(), before, 'nothing saved');
  });
});

test('confirming it saves the change', async () => {
  await withRecipeChange({ fields: [{ id: 'n', title: 'Notas' }] }, async () => {
    const before = saveCount();
    await click(button(pane(), tr()('builder.automate.save')));
    await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
    await act(() => settle(60));
    assert.equal(saveCount(), before + 1);
  });
});

test('a field that changes type, filled by a routine, asks too', async () => {
  await withRecipeChange({ fields: [{ id: 'c', title: 'Contrato', options: ['uno', 'dos'] }, { id: 'n', title: 'Notas' }] }, async () => {
    await click(button(pane(), tr()('builder.automate.save')));
    assert.equal(confirmState.value?.title, tr()('recipes.editor.warnTitle'));
    assert.match(String(confirmState.value?.body), new RegExp(tr()('recipes.editor.warnRetyped', { list: 'Contrato' }).slice(0, 12)));
    assert.match(String(confirmState.value?.body), /Informe del lunes/);
    await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
  });
});

test('taking away a field no routine fills saves without asking', async () => {
  await withRecipeChange({ fields: [{ id: 'c', title: 'Contrato' }] }, async () => {
    const before = saveCount();
    await click(button(pane(), tr()('builder.automate.save')));
    await act(() => settle(60));
    assert.equal(confirmState.value, null, 'nothing to ask');
    assert.equal(saveCount(), before + 1);
  });
});

test('the same when the assistant proposed the change: the proposal applied to the form asks before saving', async () => {
  // The form untouched, a proposal of the same recipe without «Contrato»: applied unasked, then «Guardar» asks.
  const proposal = { id: 'p9', kind: 'recipe' as const, at: 1, draft: { name: 'revisar', description: 'Revisa', instructions: 'Lee.', recipe: { title: 'Revisar', fields: [{ id: 'n', title: 'Notas' }], needsFiles: false, modelMayUse: true } } };
  await withRecipeChange({ fields: recipeBefore.recipe.fields }, async () => {
    await click(button(pane(), tr()('builder.automate.save')));
    assert.equal(confirmState.value?.title, tr()('recipes.editor.warnTitle'));
    assert.match(String(confirmState.value?.body), /Informe del lunes/);
    await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
  }, { pagePieceForm: null, pieceProposal: proposal as never, pieceOffers: [{ name: 'revisar', kind: 'recipe' }] });
});

test('a recipe\'s proposal on a routine draft with nothing written turns it into that recipe', async () => {
  automation = {
    sessionId: 's1',
    draft: {
      id: 'd-1', kind: 'routine', form: null, proposal: null, savedAt: null, trials: [],
      pieceProposal: { id: 'p3', kind: 'recipe', draft: { name: 'revisar', description: 'Revisa', instructions: 'Lee.', recipe: { title: 'Revisar', fields: [], needsFiles: false, modelMayUse: false } }, at: 1 },
    },
    creations: [],
  };
  await show();
  await act(kept);
  const keep = server.to('POST /api/sessions/s1/automation/form').at(-1)!.body as { form: { piece?: string; name: string } };
  assert.deepEqual([keep.form.piece, keep.form.name], ['recipe', 'revisar'], 'the tab keeps the recipe: the server makes the draft one');
});

test('the title marks what the session made, one mark per kind', async () => {
  await show();
  const marks = [...box.querySelectorAll('.auto-marks .auto-mark')];
  assert.equal(marks.length, 2, 'a recipe and two skills: two marks');
  assert.equal(marks[0]!.getAttribute('aria-label'), tr()('session.automateIconRecipe', { name: 'Revisar un contrato' }));
  assert.equal(marks[1]!.getAttribute('aria-label'), tr()('session.automateIconsSkill', { n: 2 }));
  await show(['routines', 'library']);
  assert.equal(box.querySelectorAll('.auto-marks .auto-mark').length, 1, 'Recetas off: no recipe mark');
});

test('«Editar» of a recipe or skill opens its session\'s tab with its form, and never says it spends', async () => {
  server.routes['POST /api/library/pieces/revisar/change'] = { sessionId: 's1' };
  automation = pieceDraft('recipe', { pieceName: 'revisar', pieceForm: { piece: 'recipe', name: 'revisar', description: 'Revisa', instructions: 'Lee.', fields: [] } });
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines', 'recipes', 'library'], ask: false } });
  await act(async () => { render(h(EditButton, { target: { kind: 'recipe', name: 'revisar', projectPath: p1.path } }), box); });
  await act(() => settle(30));
  assert.doesNotMatch(text(box), /tiene coste/, 'nothing said about spending');
  await click(button(box, tr()('builder.edit')));
  assert.deepEqual(server.to('POST /api/library/pieces/revisar/change')[0]!.body, { projectPath: p1.path });
  assert.equal(automationTab.value?.tab, 'automate');
  assert.match(location.hash, /^#\/session\/s1/);
});

test('a recipe\'s or skill\'s draft is never kept as a routine form: the routine panel\'s default permissions stay out of it', async () => {
  // The models known (the routine panel fixes its default permissions then): a piece's draft must not
  // get a routine form kept on it, which would make the server turn it into a routine's draft.
  const { catalog } = await import('../web/src/catalog.ts');
  const before = catalog.value;
  catalog.value = { ...before, models: [{ value: 'default', displayName: 'Default', description: '', efforts: [], auto: true }] as never };
  try {
    for (const kind of ['skill', 'recipe'] as const) {
      automation = pieceDraft(kind, { pieceName: 'notas', pieceForm: { piece: kind, name: 'notas', description: 'Notas', instructions: 'Lee.', ...(kind === 'recipe' ? { fields: [] } : {}) } });
      await show();
      await kept();
      await act(() => settle(30));
      const routineKeeps = server.to('POST /api/sessions/s1/automation/form').filter((c) => !('piece' in ((c.body as { form: object }).form)));
      assert.deepEqual(routineKeeps, [], `no routine form kept on a ${kind}'s draft`);
      assert.ok(pane().querySelector('.re-kind'), 'its own panel, with the kind of piece');
      server.calls.length = 0;
    }
  } finally { catalog.value = before; }
});

test('a routine proposal applied on an empty skill draft says the person turned it into a routine\'s (`switchKind`)', async () => {
  automation = pieceDraft('skill', { proposal: { id: 'pr1', at: 9, draft: { name: 'resumen', schedule: '0 9 * * *', kind: 'ai', prompt: 'Resume' } as never } });
  await show();
  await kept();
  await act(() => settle(30));
  const keeps = server.to('POST /api/sessions/s1/automation/form').map((c) => c.body as { form: object; switchKind?: true });
  const routine = keeps.filter((b) => !('piece' in b.form));
  assert.ok(routine.length >= 1, 'the routine form is kept');
  assert.equal(routine[0]!.switchKind, true, 'with the person\'s switch said');
});

test('«Cerrar» keeps the «Automatizar» form first: a change made a moment before is on the server before the close', async () => {
  server.routes['POST /api/sessions/s1/close'] = () => ({ ok: true });
  automation = pieceDraft('skill', { pieceName: 'resumen', savedAt: 3, pieceKind: 'skill', pieceForm: { piece: 'skill', name: 'resumen', description: 'Resume un texto', instructions: 'Resume en tres líneas.' } });
  await show();
  await type(pane().querySelector('#re-instructions'), 'Resume en dos líneas.');
  const { closeSession } = await import('../web/src/components/SessionActions.tsx');
  server.calls.length = 0;
  await act(async () => { closeSession(sessions.value[0]!); });
  await act(() => settle(50));
  const order = server.calls.filter((c) => c.method === 'POST').map((c) => c.path);
  const form = order.indexOf('/api/sessions/s1/automation/form');
  const close = order.indexOf('/api/sessions/s1/close');
  assert.ok(form >= 0 && close > form, `the form kept before the close: ${order.join(', ')}`);
});

test('closing a waiting session the server removed offers no «Deshacer»: there is nothing to reopen; a kept one does', async () => {
  const { closeSession } = await import('../web/src/components/SessionActions.tsx');
  try {
    server.routes['POST /api/sessions/s1/close'] = { removed: true };
    await act(async () => { closeSession(sessions.value[0]!); });
    await act(() => settle(50));
    assert.ok(toast.value, 'the close is said');
    assert.equal(toast.value?.undo, undefined, 'removed: no «Deshacer»');
    assert.equal((toast.value?.actions ?? []).some((a) => a.label === tr()('builder.change.undo')), false);
    toast.value = null;
    // Kept: the close answers 204, nothing to say.
    server.routes['POST /api/sessions/s1/close'] = () => undefined;
    await act(async () => { closeSession(sessions.value[0]!); });
    await act(() => settle(50));
    assert.ok((toast.peek() as { undo?: unknown } | null)?.undo, 'kept: «Deshacer» reopens it');
  } finally { delete server.routes['POST /api/sessions/s1/close']; toast.value = null; }
});

test('«Editar» of a piece from a screen with no project names the project worked in last, never a hidden or gone one', async () => {
  server.routes['POST /api/library/pieces/notas/change'] = { sessionId: 's1' };
  const older = { ...p1, id: 'p-old', path: '/w/old', name: 'old', lastActivity: 1 };
  const recent = { ...p1, id: 'p-new', path: '/w/new', name: 'new', lastActivity: 9_999_999_999_999 };
  const hidden = { ...p1, id: 'p-hid', path: '/w/hid', name: 'hid', hidden: true, lastActivity: 99_999_999_999_999 };
  const gone = { ...p1, id: 'p-gone', path: '/w/gone', name: 'gone', exists: false, lastActivity: 99_999_999_999_999 };
  projects.value = [older, hidden, gone, recent];
  await act(async () => { render(h(EditButton, { target: { kind: 'skill', name: 'notas' } }), box); });
  await act(() => settle(30));
  await click(button(box, tr()('builder.edit')));
  assert.deepEqual(server.to('POST /api/library/pieces/notas/change')[0]!.body, { projectPath: '/w/new' });
  projects.value = [p1];
});
