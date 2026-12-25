import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { buttons, fakeServer, failure, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AutomationView, ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Automatizar» in a session (spec 6, piece 2): the empty state, «Rutina nueva» without spending,
 * the draft with its form, the tab below 1100, the proposal that fills it and the created list.
 */
mock.timers.enable({ apis: ['setInterval'] });
let width = 1400;
const media = (q: string) => {
  const m = /max-width:\s*(\d+(?:\.\d+)?)px/.exec(q);
  const max = m ? Number(m[1]) : Infinity;
  return { matches: width <= max, media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false };
};
(globalThis as { matchMedia?: unknown }).matchMedia = media;
(window as unknown as { matchMedia: unknown }).matchMedia = media;
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const s1: SessionSummary = summaryOf({ id: 's1', name: 'informe', projectPath: p1.path, cwd: p1.path, automations: [{ kind: 'routine', id: 'r1', name: 'informe diario' }] });
const empty = (): AutomationView => ({ sessionId: 's1', draft: null, creations: [] });
const withDraft = (over: Partial<NonNullable<AutomationView['draft']>> = {}): AutomationView => ({
  sessionId: 's1',
  draft: {
    form: { projectPath: p1.path, name: 'resumen', kind: 'text', prompt: 'Resume lo de ayer', schedule: '0 9 * * *', notify: 'files', missed: 'once', where: 'main' },
    id: 'd-1', proposal: null, savedAt: null, trials: [], ...over,
  },
  creations: [],
});
let automation: AutomationView = empty();
let routineForm: Record<string, unknown> | null = null;
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions': [s1],
  'GET /api/projects': [p1],
  'GET /api/sessions/s1': { summary: s1, items: [], seq: 1 },
  'GET /api/sessions/s1/automation': () => automation,
  'POST /api/sessions/s1/automation/draft': () => { automation = withDraft(); return automation; },
  'POST /api/sessions/s1/automation/discard': () => { automation = empty(); return { ok: true }; },
  'POST /api/sessions/s1/automation/save': (c: { body: unknown }) => { routineForm = (c.body as { draft: Record<string, unknown> }).draft; automation = { ...empty(), creations: [{ kind: 'routine', id: 'r2', name: 'resumen' }] }; return { id: 'r2', name: 'resumen' }; },
  'POST /api/sessions/s1/automation/try': () => ({ trialId: 'tr1', sessionId: 't1' }),
  'POST /api/sessions/s1/messages': () => ({ ok: true }),
  'GET /api/sessions/s1/usage': { turns: [] },
  'GET /api/sessions/s1/generated': { files: [], partial: false },
  'GET /api/sessions/s1/context': { context: null },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
});
const { appState, t, tab, route, routeId } = await import('../web/src/store.ts');
const { sessions, chats, loadSessions } = await import('../web/src/sessions.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { toast } = await import('../web/src/toast.ts');
const { automationViews, automationDrafts, automationLocked, automationTab, automationProposing, automationAsked, automationSeen, resetAutomationVisit } = await import('../web/src/automation.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);

async function show(hash = '#/session/s1', list: SessionSummary[] = [s1], _panel = true): Promise<void> {
  appState.value = stateOf({ lang: 'es', ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines', 'recipes', 'worktrees', 'vcs'], ask: false } });
  sessions.value = list;
  server.routes['GET /api/sessions'] = list;
  server.routes['GET /api/sessions/s1'] = { summary: list[0], items: [], seq: 1 };
  chats.value = { s1: [] };
  projects.value = [p1];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] };
  recipesView.value = { recipes: [], proposals: [], bridge: { state: 'ok', claude: { version: '2.0.0', min: '1.0.0', tooOld: false, usingBundled: false } } } as never;
  automationViews.value = {};
  automationDrafts.value = {};
  automationLocked.value = {};
  automationSeen.value = {};
  resetAutomationVisit();
  automationProposing.value = {};
  automationAsked.value = {};
  automationTab.value = null;
  route.value = 'session';
  routeId.value = 's1';
  tab.value = hash.endsWith('/automate') ? 'automate' : hash.endsWith('/files') ? 'files' : 'chat';
  location.hash = hash;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  await act(() => settle(30));
}
const automateTabs = () => [...box.querySelectorAll<HTMLButtonElement>('.bt-session-panels [role=tab], .ds-work-tabs [role=tab]')];
const automateTabButton = () => automateTabs().find((b) => (b.getAttribute('aria-label') ?? text(b)).startsWith(tr()('tabs.automate')));
async function openAutomate() { if (!box.querySelector('.automate-tab')) await click(automateTabButton()); }
async function closeWork() { await click(box.querySelector<HTMLButtonElement>(`[aria-label="${tr()('shell.closeWorkPanel')}"]`)); }
const button = (root: ParentNode, label: string) => [...root.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.getAttribute('aria-label') === label || text(b) === label);
async function click(el: Element | undefined | null) { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await act(() => settle(30)); }
async function type(el: Element | null, value: string) { assert.ok(el); await act(async () => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }); await act(() => settle(20)); }

afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  server.calls.length = 0;
  automation = empty();
  routineForm = null;
  width = 1400;
  tab.value = 'chat';
});

test('the empty state offers the proposal, the new draft and no «Creado» when nothing was made', async () => {
  await show();
  assert.equal(box.querySelector('.automate-tab'), null, 'no draft: the chat is in front');
  assert.ok(automateTabButton(), 'its panel tab');
  await openAutomate();
  assert.ok(box.querySelector('.automate-tab'), 'the Automatizar panel');
  assert.ok(button(box, tr()('builder.automate.propose')), 'Proponme');
  assert.equal(box.querySelectorAll('.automate-tab .rn-step').length, 0, 'no nested numbered cards');
  assert.match(text(box.querySelector('.automate-tab')), /tiene coste/);
  assert.ok(button(box, tr()('session.automateNew')), 'Rutina nueva');
  assert.match(text(box.querySelector('#automate-created-section')), new RegExp(tr()('builder.automate.nothing')), 'nothing created: an empty list');
});

test('the draft going (saved or discarded) leaves the Automatizar tab in front, with what was created', async () => {
  const { applyAutomation } = await import('../web/src/automation.ts');
  automationTab.value = null;
  await act(async () => { applyAutomation(withDraft()); });
  assert.equal(automationTab.value, null, 'nothing chosen yet');
  await act(async () => { applyAutomation(empty()); });
  assert.deepEqual(automationTab.value, { sessionId: 's1', tab: 'automate' }, 'the tab, not the chat');
});

test('«Rutina nueva» makes an empty draft without spending; the form and «Crear» are there', async () => {
  await show();
  await openAutomate();
  await click(button(box, tr()('session.automateNew')));
  assert.equal(server.to('POST /api/sessions/s1/automation/draft').length, 1);
  assert.equal(server.to('POST /api/sessions/s1/messages').length, 0, 'nothing spent');
  assert.ok(box.querySelector('#rn-name'), 'the routine form is in the panel');
  assert.ok(box.querySelector('.automate-tab .rn-compact'), 'the compact form');
  assert.ok(box.querySelector('#rn-notify-compact'), 'the notice as one select');
  assert.ok(box.querySelector('select#rn-sched-mode'), '«Cuándo» is one dropdown');
  assert.ok(box.querySelector('details.rn-how-compact'), '«Cómo corre» folded in one line');
  assert.ok(box.querySelector('.automate-actions button[form=automate-form]'), 'the actions bar');
  assert.ok(text(box.querySelector('.automate-actions')).includes(tr()('routines.facts.lineAi')), 'what it spends, and that Battuta must be running, beside «Probar»');
  assert.ok(button(box, tr()('builder.automate.create')), 'Crear');
  assert.ok(button(box, tr()('builder.automate.discard')), 'Descartar');
});

test('«Proponme» sends the fixed text, opens the tab and spends a turn', async () => {
  await show();
  await openAutomate();
  await click(button(box, tr()('builder.automate.propose')));
  const call = server.to('POST /api/sessions/s1/messages')[0]!;
  assert.equal((call.body as { text: string }).text, tr()('routine.proposePrompt'));
  assert.equal(server.to('POST /api/sessions/s1/automation/draft').length, 0, 'no draft is made by the page');
});

test('«Esperando la propuesta…» shows from the click and goes when the turn has run and ended', async () => {
  await show();
  await openAutomate();
  const waiting = () => [...box.querySelectorAll('[role=status]')].some((x) => text(x).includes(tr()('builder.automate.waiting')));
  assert.equal(waiting(), false);
  await click(button(box, tr()('builder.automate.propose')));
  assert.ok(waiting(), 'right after the click, before the server says the session is busy');
  await act(async () => { sessions.value = [{ ...s1, state: 'running' }]; });
  await act(() => settle(20));
  assert.ok(waiting(), 'while its turn runs');
  await act(async () => { sessions.value = [{ ...s1, state: 'idle' }]; });
  await act(() => settle(20));
  assert.equal(waiting(), false, 'the turn ended without a proposal: nothing is left waiting');
});

test('an address to another work tab keeps it: a draft in front on arrival does not take its place', async () => {
  const base = withDraft();
  automation = { ...base, draft: { ...base.draft!, proposal: { id: 'p1', at: 1, draft: { name: 'resumen', schedule: '0 8 * * *', kind: 'ai', prompt: 'Resume lo de ayer' } as never } } };
  await show('#/session/s1/files');
  assert.equal(box.querySelector('.automate-tab'), null, 'Automatizar is not put in place of Ficheros');
  const open = [...box.querySelectorAll('.ds-work-tabs [role=tab][aria-selected="true"]')].map((b) => b.getAttribute('aria-label'));
  assert.deepEqual(open, [tr()('tabs.files')], 'Ficheros stays the open tab, as its address says');
  assert.ok(automateTabButton()?.querySelector('.ds-work-tab-dot'), 'the unseen proposal is still marked on its tab');
});

test('a proposal fills the draft, marks its fields and offers «Deshacer»', async () => {
  const base = withDraft();
  automation = { ...base, draft: { ...base.draft!, form: { ...base.draft!.form!, name: '', prompt: '' }, proposal: { id: 'p1', at: 1, draft: { name: 'resumen', schedule: '0 8 * * *', kind: 'ai', prompt: 'Resume lo de ayer' } as never } } };
  await show();
  assert.ok(box.querySelector('.automate-tab'), 'the tab opens by itself with a draft');
  const name = box.querySelector<HTMLInputElement>('#rn-name')!;
  assert.equal(name.value, 'resumen');
  assert.match(text(box.querySelector('.automate-tab .builder-change-line')), new RegExp(tr()('builder.automate.changed')), 'one line of the draft\'s head');
  assert.ok(button(box, tr()('builder.change.undo')), 'Deshacer');
  assert.ok(name.closest('.ds-field')?.classList.contains('bd-new-field'), 'the field the proposal filled is marked');
  assert.match(text(name.closest('.ds-field')!.querySelector('.ds-field-label')), new RegExp(tr()('builder.fieldNew')), 'and says so in words');
  assert.match(text(box.querySelector('.automate-head')), new RegExp(tr()('builder.automate.unsaved')), 'the draft\'s head says it is not saved');
});

test('«Cuándo» starts unchosen in a new draft; the time appears only once a mode is chosen', async () => {
  // The server's new draft has no form yet: the page starts it empty.
  server.routes['POST /api/sessions/s1/automation/draft'] = () => { automation = withDraft({ form: null }); return automation; };
  await show();
  await openAutomate();
  await click(button(box, tr()('session.automateNew')));
  const when = box.querySelector<HTMLSelectElement>('#rn-sched-mode')!;
  assert.equal(when.value, '', 'nothing chosen');
  assert.equal(text(when.selectedOptions[0]!), tr()('routines.picker.pick'), 'it says to choose');
  assert.equal(when.getAttribute('aria-labelledby'), 'rn-when', 'named by its section');
  assert.equal(box.querySelector('#rn-sched-time'), null, 'no time before a mode');
  await act(async () => { when.value = 'daily'; when.dispatchEvent(new Event('change', { bubbles: true })); });
  await act(() => settle(30));
  assert.ok(box.querySelector('#rn-sched-time'), 'the time, under it');
  assert.equal(box.querySelector<HTMLSelectElement>('#rn-sched-mode')!.value, 'daily');
  server.routes['POST /api/sessions/s1/automation/draft'] = () => { automation = withDraft(); return automation; };
});

test('a proposal\'s schedule fills «Cuándo»; it is not left unchosen', async () => {
  automation = withDraft();
  await show();
  assert.equal(box.querySelector<HTMLSelectElement>('#rn-sched-mode')!.value, 'daily', 'the saved schedule');
  assert.ok(box.querySelector('#rn-sched-time'));
});

test('«Crear» and «Probar» with «Cuándo» unchosen say it next to it and take the focus there', async () => {
  automation = withDraft();
  automation = { ...automation, draft: { ...automation.draft!, form: { ...automation.draft!.form!, schedule: '' } } };
  await show();
  const when = box.querySelector<HTMLSelectElement>('#rn-sched-mode')!;
  assert.equal(when.value, '');
  await click(button(box, tr()('builder.automate.create')));
  assert.equal(server.to('POST /api/sessions/s1/automation/save').length, 0, 'nothing saved');
  const note = box.querySelector('#rn-schedule-note');
  assert.equal(text(note), tr()('builder.form.schedule'), 'the note next to the field');
  const select = box.querySelector<HTMLSelectElement>('#rn-sched-mode')!;
  assert.equal(select.getAttribute('aria-invalid'), 'true');
  assert.match(select.getAttribute('aria-describedby') ?? '', /rn-schedule-note/);
  assert.equal(document.activeElement, select, 'the focus goes to it');
  await click(button(box, tr()('builder.trial.try')));
  assert.equal(server.to('POST /api/sessions/s1/automation/try').length, 0, 'no trial either');
  assert.equal(document.activeElement, box.querySelector('#rn-sched-mode'));
});

test('the actions sit in one bar at the foot of the tab, outside the form, always there', async () => {
  automation = withDraft();
  await show();
  const panel = box.querySelector('.automate-tab .automate')!;
  const bar = panel.lastElementChild!;
  assert.ok(bar.classList.contains('automate-actions'), 'the bar is the last thing of the tab');
  assert.equal(bar.closest('form'), null, 'outside the form that scrolls');
  const names = [...bar.querySelectorAll('button')].map((b) => text(b));
  assert.deepEqual(names, [tr()('builder.automate.create'), tr()('builder.trial.try'), tr()('builder.automate.discard')], 'Crear first, then Probar and Descartar');
  assert.equal(text(bar.querySelector('#automate-try-note')), tr()('routines.new.tryCost'), 'what a trial costs, in one line with its subject');
  assert.equal(bar.querySelector('button[type=submit]')?.getAttribute('form'), 'automate-form', '«Crear» submits the form from the bar');
  assert.ok(panel.querySelector('.automate-body #automate-form'), 'the form lives in the body above it');
  assert.match(text(panel.querySelector('.automate-head')), new RegExp(tr()('builder.automate.draftRoutine')), 'the draft\'s head');
});

test('on a wide window, the address #/session/<id>/automate brings the panel\'s tab in front, even empty', async () => {
  await show('#/session/s1/automate');
  assert.ok(box.querySelector('.automate-tab'), 'the tab, not «Sesión»');
  assert.ok(button(box, tr()('builder.automate.propose')), 'its empty state');
  await closeWork();
  assert.equal(box.querySelector('.automate-tab'), null, 'the person can still go back to «Sesión»');
});

test('a trial running opens the tab; a finished one stays in its card', async () => {
  automation = withDraft({ trials: [{ id: 'tr1', kind: 'ai', startedAt: 1, cwd: p1.path, status: 'running', sessionId: 't1' }] });
  await show();
  assert.ok(box.querySelector('.automate-tab'));
  const trial = box.querySelector('.automate-tab .automate-trial');
  assert.ok(trial, 'a flat section «Prueba», not a card');
  assert.match(text(trial!.querySelector('.ctx-title')), new RegExp(tr()('builder.trial.section')));
  assert.ok(button(box, tr()('builder.trial.cancel')), 'Cancelar, named for what it cancels');
  assert.ok(button(box, tr()('builder.trial.seeLive')), 'what it does, in the present while it runs');
});

test('a script trial\'s card says how it ended, tells that the chat heard a failure, and shows its log on demand', async () => {
  automation = withDraft({ trials: [{ id: 'ts1', kind: 'script', startedAt: 1, endedAt: 2, cwd: p1.path, status: 'failed', exitCode: 3, durationMs: 1200, said: 'se rompe' }] });
  server.routes['GET /api/sessions/s1/automation/trials/ts1/log'] = { text: 'se rompe\nadiós', truncated: false };
  await show();
  // A finished trial does not open the tab by itself: the person opens it.
  await openAutomate();
  const trial = box.querySelector('.automate-tab .automate-trial')!;
  assert.ok(trial, 'its card');
  assert.match(text(trial), new RegExp(tr()('builder.trial.scriptExit', { code: 3, seconds: 1 }).slice(0, 20)));
  assert.match(text(trial), new RegExp(tr()('builder.trial.told').slice(0, 20)), 'it says the chat heard it');
  await click(button(box, tr()('builder.trial.seeLog')));
  assert.match(text(box.querySelector('.builder-trial-log')), /adiós/);
});

test('«Crear» of an OpenCode draft keeps the chosen effort for a model whose levels lack it, as the form shows (its engine translates it)', async () => {
  const { opencodeLevels } = await import('../web/src/models.ts');
  opencodeLevels.value = { seen: true, models: { 'opencode/deep': ['low', 'high', 'max'] } };
  automation = withDraft();
  automation = { ...automation, draft: { ...automation.draft!, form: { ...automation.draft!.form!, assistant: 'opencode', model: 'opencode/deep', effort: 'medium' } as never } };
  try {
    await show();
    await act(async () => { appState.value = { ...appState.value!, ready: ['claude-code', 'opencode'], opencode: { on: true, allowed: true, why: 'allowed', freeModels: true } as never }; });
    await act(() => settle(30));
    await click(button(box, tr()('builder.automate.create')));
    const body = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { choice: { assistant?: string; model?: string; effort?: string } };
    assert.equal(body.choice.assistant, 'opencode');
    assert.equal(body.choice.model, 'opencode/deep');
    assert.equal(body.choice.effort, 'medium');
  } finally { opencodeLevels.value = { seen: false, models: {} }; }
});

test('«Crear» saves the form and the choice, clears the draft and grows «Creado en esta sesión»', async () => {
  automation = withDraft();
  await show();
  await click(button(box, tr()('builder.automate.create')));
  assert.equal(server.to('POST /api/sessions/s1/automation/save').length, 1);
  assert.equal(routineForm?.name, 'resumen');
  assert.equal(routineForm?.prompt, 'Resume lo de ayer');
  assert.ok(box.querySelector('#automate-created'), 'the list');
  assert.ok([...box.querySelectorAll('.automate-created-list button')].some((b) => text(b).includes('resumen')), 'the created routine');
  assert.ok(toast.value?.actions?.some((a) => a.label === tr()('builder.automate.view')), 'next step');
});

test('«Descartar» empties the tab and says it with «Deshacer»', async () => {
  automation = withDraft();
  await show();
  await click(button(box, tr()('builder.automate.discard')));
  assert.equal(server.to('POST /api/sessions/s1/automation/discard').length, 1);
  assert.ok(button(box, tr()('builder.automate.propose')), 'the empty state');
  assert.equal(toast.value?.text, tr()('builder.automate.discarded'));
  assert.ok(toast.value?.undo, 'Deshacer');
});

test('the form waits only while its turn runs; «Crear» and «Descartar» stay alive', async () => {
  automation = withDraft();
  await show();
  automationLocked.value = { s1: true };
  await act(() => settle(20));
  assert.ok(box.querySelector('fieldset[disabled]'), 'the form is disabled');
  assert.equal(button(box, tr()('builder.automate.create'))?.disabled, false, 'Crear stays alive');
  assert.equal(button(box, tr()('builder.automate.discard'))?.disabled, false, 'Descartar is alive');
  assert.match(text(box.querySelector('#automate-locked')), new RegExp(tr()('builder.routine.locked')));
});

test('below 1100, «Automatizar» is a tab of the session bar with its counter', async () => {
  width = 390;
  const noForm = withDraft({ proposal: { id: 'p2', at: 2, draft: { name: 'otra', schedule: '0 9 * * *', kind: 'ai', prompt: 'x' } as never } });
  automation = { ...noForm, draft: { ...noForm.draft!, form: null } };
  // The number comes from the server: a proposal in the draft the tab has not shown.
  await show();
  const auto = automateTabButton()!;
  assert.ok(auto, 'the tab');
  assert.equal(box.querySelector('.automate-tab'), null, 'no form: the chat stays in front');
  assert.ok(auto.querySelector('.ds-work-tab-dot'), 'the unseen mark');
});

test('a routine\'s run and a session from outside have no tab; one that answers to another has it', async () => {
  for (const s of [summaryOf({ id: 's1', name: 'corrida', origin: 'routine' }), summaryOf({ id: 's1', name: 'fuera', origin: 'adopted' })]) {
    await show('#/session/s1', [s]);
    assert.equal(automateTabButton(), undefined, s.origin);
  }
  await show('#/session/s1', [summaryOf({ id: 's1', name: 'hija', origin: 'child', parentId: 'parent' })]);
  assert.ok(automateTabButton(), 'a child has it');
});

test('a routine\'s run has no tab: its header points to «Editar» of its routine', async () => {
  await show('#/session/s1', [summaryOf({ id: 's1', name: 'corrida', origin: 'routine', routineId: 'r1' })]);
  routinesView.value = { routines: [{ id: 'r1', name: 'Resumen' } as never], scheduled: [], proposals: [], attention: [] };
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const edit = buttons(box).find((b) => text(b) === tr()('builder.edit'));
  assert.ok(edit, 'a run: «Editar»');
  server.routes['POST /api/routines/r1/change'] = { sessionId: 's0' };
  await click(edit);
  assert.equal(server.to('POST /api/routines/r1/change').length, 1, 'the same «Editar» as in Rutinas');
});

test('the created icons in the title open the routine when there is one', async () => {
  await show();
  const mark = box.querySelector('.auto-mark');
  assert.ok(mark, 'the mark');
  await click(mark);
  assert.equal(location.hash, '#/routines/r-r1', 'one creation: it opens');
});

test('with several created, an icon opens the tab on «Creado en esta sesión»', async () => {
  const many = { ...s1, automations: [{ kind: 'routine' as const, id: 'r1', name: 'a' }, { kind: 'routine' as const, id: 'r2', name: 'b' }] };
  automation = { ...empty(), creations: [{ kind: 'routine', id: 'r1', name: 'a' }, { kind: 'routine', id: 'r2', name: 'b' }] };
  await show('#/session/s1', [many]);
  assert.equal(box.querySelectorAll('.auto-marks .auto-mark').length, 1, 'one mark for the kind, not one per routine');
  assert.equal(text(box.querySelector('.auto-marks .auto-mark')), '2', 'with how many');
  await click(box.querySelector('.auto-mark'));
  assert.ok(box.querySelector('.automate-tab'), 'the tab');
  assert.ok(box.querySelector('#automate-created'), 'the list');
});


test('with a draft, a message carries its form as data, and the form waits for its turn', async () => {
  automation = withDraft();
  await show();
  const composer = box.querySelector<HTMLTextAreaElement>('.bt-composer-textarea')!;
  await type(composer, 'sube el horario una hora');
  await click([...box.querySelectorAll<HTMLButtonElement>('.bt-composer-bar button')].find((b) => text(b) === tr()('session.send')));
  const call = server.to('POST /api/sessions/s1/messages')[0]!;
  assert.equal((call.body as { text: string }).text, 'sube el horario una hora');
  assert.equal((call.body as { automation: { form: { name: string } } }).automation.form.name, 'resumen');
  assert.equal(automationLocked.value.s1, true, 'the form waits for its turn');
});

test('a form sent «Ahora» into a running turn waits for the turn that reads it, not the one already running', async () => {
  const { lockAutomation } = await import('../web/src/automation.ts');
  const running = { ...s1, state: 'running' as const, lastTurnAt: 100 };
  automation = withDraft();
  await show('#/session/s1', [running]);
  const mine = (pending: boolean) => ({ kind: 'user' as const, id: 'local-m1', text: 'sube el horario una hora', origin: 'human' as const, pending });
  const at = async (state: SessionSummary['state'], lastTurnAt: number, pending: boolean | null) => {
    await act(async () => {
      sessions.value = [{ ...running, state, lastTurnAt }];
      chats.value = { s1: pending === null ? [] : [mine(pending)] };
    });
    await act(() => settle(20));
  };
  // Sent while the turn runs: the message waits on its way.
  await act(async () => { lockAutomation('s1', 100); });
  await at('running', 100, true);
  // The turn that was already running ends; the engine has not taken the message yet.
  await at('idle', 200, true);
  assert.equal(automationLocked.value.s1, true, 'not freed by the turn that was already running');
  // The engine takes it (still between turns): its turn has not run yet.
  await at('idle', 200, false);
  assert.equal(automationLocked.value.s1, true, 'taken, but its turn has not run');
  // Its turn runs and ends: the form is free.
  await at('running', 200, false);
  assert.equal(automationLocked.value.s1, true);
  await at('idle', 300, false);
  assert.equal(automationLocked.value.s1, false, 'freed when the turn that read it ended');
});

test('a form sent «Ahora» that the engine takes inside the running turn is freed when that turn ends; one that failed, at once', async () => {
  const { lockAutomation } = await import('../web/src/automation.ts');
  const running = { ...s1, state: 'running' as const, lastTurnAt: 100 };
  automation = withDraft();
  await show('#/session/s1', [running]);
  const set = async (state: SessionSummary['state'], lastTurnAt: number, item: Record<string, unknown>) => {
    await act(async () => {
      sessions.value = [{ ...running, state, lastTurnAt }];
      chats.value = { s1: [{ kind: 'user', id: 'local-m1', text: 'cambia la hora', origin: 'human', ...item } as never] };
    });
    await act(() => settle(20));
  };
  await act(async () => { lockAutomation('s1', 100); });
  await set('running', 100, { pending: true });
  await set('running', 100, { pending: false });
  assert.equal(automationLocked.value.s1, true, 'taken: its turn still runs');
  await set('idle', 200, { pending: false });
  assert.equal(automationLocked.value.s1, false, 'the turn that took it ended');
  // A message that never got through (the process closed): nothing will read the form.
  await act(async () => { lockAutomation('s1', 200); });
  await set('running', 200, { pending: true });
  await set('idle', 200, { pending: false, failed: true });
  assert.equal(automationLocked.value.s1, false, 'freed: the message failed');
});

test('the lock follows the message sent with the form: an older one that failed, or one left on its way, says nothing', async () => {
  const { lockAutomation } = await import('../web/src/automation.ts');
  const running = { ...s1, state: 'running' as const, lastTurnAt: 100 };
  automation = withDraft();
  await show('#/session/s1', [running]);
  // Already in the chat: a message that failed long ago, and one of the queue left on its way.
  const old = [
    { kind: 'user', id: 'old-failed', text: 'antes', origin: 'human', pending: false, failed: true },
    { kind: 'user', id: 'old-stuck', text: 'receta', origin: 'human', pending: true, taken: true },
  ];
  const set = async (state: SessionSummary['state'], lastTurnAt: number, mine: Record<string, unknown> | null) => {
    await act(async () => {
      sessions.value = [{ ...running, state, lastTurnAt }];
      chats.value = { s1: [...old, ...(mine ? [{ kind: 'user', id: 'local-m2', text: 'cambia la hora', origin: 'human', ...mine }] : [])] as never };
    });
    await act(() => settle(20));
  };
  await set('running', 100, null);
  await act(async () => { lockAutomation('s1', 100); });
  await act(() => settle(20));
  assert.equal(automationLocked.value.s1, true, 'not freed by an older message that failed');
  await set('running', 100, { pending: true });
  await set('idle', 200, { pending: true });
  assert.equal(automationLocked.value.s1, true, 'its own message still on its way');
  await set('running', 200, { pending: false });
  await set('idle', 300, { pending: false });
  assert.equal(automationLocked.value.s1, false, 'freed when its turn ended, the older one left on its way notwithstanding');
});

test('a change whose routine was saved elsewhere reloads by itself when nothing was changed here', async () => {
  const stale = withDraft({ savedAt: 5, routineId: 'r1', routineChanged: { edited: false } });
  automation = stale;
  const fresh = withDraft({ savedAt: 6, routineId: 'r1' });
  fresh.draft!.form = { ...fresh.draft!.form!, prompt: 'Lo que dice ahora la rutina' };
  server.routes['POST /api/routines/r1/change'] = () => { automation = fresh; return { sessionId: 's1' }; };
  await show();
  await act(() => settle(40));
  assert.deepEqual(server.to('POST /api/routines/r1/change').map((c) => c.body), [{ reload: true }], 'taken again from the routine');
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Lo que dice ahora la rutina');
  assert.equal(text(box.querySelector('.automate-tab')).includes(tr()('builder.automate.routineMoved')), false, 'nothing to say once reloaded');
});

test('with edits of its own, the head says the routine changed and «Recargar» takes it only when asked', async () => {
  const stale = withDraft({ savedAt: 5, routineId: 'r1', routineChanged: { edited: true } });
  automation = stale;
  const fresh = withDraft({ savedAt: 6, routineId: 'r1' });
  fresh.draft!.form = { ...fresh.draft!.form!, prompt: 'Lo que dice ahora la rutina' };
  server.routes['POST /api/routines/r1/change'] = () => { automation = fresh; return { sessionId: 's1' }; };
  await show();
  await act(() => settle(40));
  assert.equal(server.to('POST /api/routines/r1/change').length, 0, 'never in silence');
  assert.match(text(box.querySelector('.automate-head ~ .automate-note')), new RegExp(tr()('builder.automate.routineMoved')));
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Resume lo de ayer', 'the edits stay');
  await click(button(box, tr()('builder.automate.reload')));
  assert.deepEqual(server.to('POST /api/routines/r1/change').map((c) => c.body), [{ reload: true }]);
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Lo que dice ahora la rutina');
});

test('inside a change, a proposal for another routine over fields typed by hand asks too', async () => {
  automation = withDraft({ savedAt: 5, routineId: 'r1' });
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const { confirmState } = await import('../web/src/confirm.ts');
  await type(box.querySelector('#rn-prompt'), 'Mi cambio');
  await act(async () => { applyAutomation(withDraft({ savedAt: 5, routineId: 'r1', proposal: { id: 'p20', at: 9, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'Otra' } as never } })); });
  await act(() => settle(20));
  assert.equal(confirmState.value?.title, tr()('builder.automate.replaceTitle'), 'it asks before overwriting');
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Mi cambio');
  await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
});

test('«no» after a proposal that replaces a routine was applied: saving still changes that routine', async () => {
  automation = withDraft();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const { confirmState } = await import('../web/src/confirm.ts');
  const a = withDraft({ proposal: { id: 'p21', at: 9, draft: { name: 'Resumen', schedule: '0 9 * * *', kind: 'ai', prompt: 'A', replaces: 'r9' } as never } });
  await act(async () => { applyAutomation(a); });
  await act(() => settle(20));
  assert.match(text(box.querySelector('.automate-head')), new RegExp(tr()('builder.automate.changeRoutine')), 'a change of r9');
  await type(box.querySelector('#rn-prompt'), 'A, a mi manera');
  const b = withDraft({ proposal: { id: 'p22', at: 10, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'B' } as never } });
  automation = b;
  await act(async () => { applyAutomation(b); });
  await act(() => settle(20));
  await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
  await act(() => settle(20));
  assert.match(text(box.querySelector('.automate-head')), new RegExp(tr()('builder.automate.changeRoutine')), 'still the change of what was applied');
  await click(button(box, tr()('builder.automate.save')));
  const body = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { draft: { replaces?: string; prompt: string }; proposalId?: string };
  assert.equal(body.draft.replaces, 'r9', 'it follows what was applied');
  assert.equal(body.proposalId, undefined, 'never the declined one');
  assert.equal(body.draft.prompt, 'A, a mi manera');
});

test('applying a proposal and pressing «Crear» at once: the form, with what it applied, reaches the server first', async () => {
  automation = withDraft();
  keepFormRoute();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const p = { id: 'p40', at: 9, draft: { name: 'Resumen', schedule: '0 9 * * *', kind: 'ai', prompt: 'Resume la semana' } as never };
  automation = { ...automation, draft: { ...automation.draft!, proposal: p } };
  await act(async () => { applyAutomation(automation); });
  await act(() => settle(5));
  // Well before the 600 ms the tab waits to keep its form.
  await click(button(box, tr()('builder.automate.create')));
  const calls = server.calls.map((x) => `${x.method} ${x.path}`);
  const kept = calls.lastIndexOf('POST /api/sessions/s1/automation/form');
  const saved = calls.lastIndexOf('POST /api/sessions/s1/automation/save');
  assert.ok(kept >= 0 && saved > kept, `the form is kept before the save: ${calls.slice(-4).join(', ')}`);
  assert.equal((server.calls[kept]!.body as { appliedFrom?: string }).appliedFrom, 'p40');
  assert.equal((server.calls[saved]!.body as { proposalId?: string }).proposalId, 'p40');
});

test('«Guardar» names the proposal the form applied, also the one the server kept once a newer one came, as «Probar» does', async () => {
  automation = withDraft({
    proposal: { id: 'p32', at: 10, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'B' } as never },
    page: { form: withDraft().draft!.form!, appliedFrom: 'p31', declined: ['p32'], at: 9 },
  } as never);
  await show();
  await openAutomate();
  await click(button(box, tr()('builder.automate.create')));
  const body = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { proposalId?: string };
  assert.equal(body.proposalId, 'p31', 'the applied one, kept by the server; never the declined newer one');
});

test('a proposal not asked for in this visit does not open the tab; the first after the person\'s message does, and the focus stays', async () => {
  const { applyAutomation } = await import('../web/src/automation.ts');
  const proposal = (id: string) => withDraft({ proposal: { id, at: 9, draft: { name: 'resumen', schedule: '0 9 * * *', kind: 'ai', prompt: 'Resume' } as never } });
  automation = empty();
  await show();
  assert.equal(box.querySelector('.automate-tab'), null, '«Sesión» in front');
  // Not asked: it arrives, the tab says so, nothing opens.
  await act(async () => { applyAutomation(proposal('q1')); });
  await act(() => settle(20));
  assert.equal(box.querySelector('.automate-tab'), null, 'not asked: it does not open');
  assert.ok(automateTabButton()!.querySelector('.ds-work-tab-dot'), 'its mark');
  // The person writes; the first proposal after it opens the tab, without taking the focus.
  automation = proposal('q1');
  const composer = box.querySelector<HTMLTextAreaElement>('.bt-composer-textarea')!;
  await type(composer, 'hazme otra rutina');
  await click([...box.querySelectorAll<HTMLButtonElement>('.bt-composer-bar button')].find((b) => text(b) === tr()('session.send')));
  composer.focus();
  await act(async () => { applyAutomation(proposal('q2')); });
  await act(() => settle(20));
  assert.ok(box.querySelector('.automate-tab'), 'the first after the message opens it');
  assert.equal(document.activeElement, composer, 'the focus stays in the box');
  // The next one, not asked again: it stays where it is.
  await closeWork();
  await act(async () => { applyAutomation(proposal('q3')); });
  await act(() => settle(20));
  assert.equal(box.querySelector('.automate-tab'), null, 'only the first one after the message');
});

test('an OpenCode session has the same tab and options', async () => {
  const oc = { ...s1, assistant: 'opencode' as const, provider: 'opencode' };
  automation = empty();
  await show('#/session/s1', [oc]);
  appState.value = { ...appState.value!, ready: ['opencode'], modules: { profile: 'office', start: 'office', on: ['routines', 'recipes'], ask: false } };
  await act(() => settle(20));
  assert.ok(automateTabButton(), 'the same «Automatizar» tab');
});

test('a proposal for another routine asks before replacing fields typed by hand, naming both', async () => {
  automation = withDraft();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const { confirmState } = await import('../web/src/confirm.ts');
  await type(box.querySelector('#rn-prompt'), 'Lo que escribí a mano');
  await act(async () => { applyAutomation({ ...withDraft(), draft: { ...withDraft().draft!, proposal: { id: 'p10', at: 4, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'Otra' } as never } } }); });
  await act(() => settle(20));
  assert.equal(confirmState.value?.title, tr()('builder.automate.replaceTitle'));
  assert.match(String(confirmState.value?.body ?? ''), /resumen/, 'the body names the draft typed by hand');
  assert.match(String(confirmState.value?.body ?? ''), /Otra cosa/, 'and the proposal');
  assert.ok(box.querySelector<HTMLInputElement>('#rn-name')!.value === 'resumen', 'not replaced until yes');
  await act(async () => { await confirmState.value?.onYes(); });
  await act(() => settle(20));
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Otra cosa');
});

test('«no» keeps the hand-typed draft, is never asked again, and «Crear» saves what the form shows', async () => {
  automation = withDraft();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const { confirmState } = await import('../web/src/confirm.ts');
  await type(box.querySelector('#rn-prompt'), 'Mi versión');
  const proposed = { ...withDraft(), draft: { ...withDraft().draft!, proposal: { id: 'p11', at: 5, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'Otra' } as never } } };
  automation = proposed;
  await act(async () => { applyAutomation(proposed); });
  await act(() => settle(20));
  assert.ok(confirmState.value, 'it asks');
  await act(async () => { confirmState.value?.onNo?.(); confirmState.value = null; });
  await act(() => settle(20));
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'resumen', 'the draft stays');
  // The same proposal again (another event, the tab shown again): never asked twice.
  await act(async () => { applyAutomation({ ...proposed }); });
  await act(() => settle(20));
  assert.equal(confirmState.value, null, 'not asked again');
  await click(button(box, tr()('builder.automate.create')));
  const call = server.to('POST /api/sessions/s1/automation/save').at(-1)!;
  const body = call.body as { draft: { prompt: string; name: string }; proposalId?: string };
  assert.equal(body.proposalId, undefined, 'a proposal not applied is never sent');
  assert.equal(body.draft.prompt, 'Mi versión', 'what is seen is what is created');
  assert.equal(body.draft.name, 'resumen');
});

test('a draft nobody touched by hand, or a refinement of the same routine, takes the proposal without asking', async () => {
  automation = withDraft();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const { confirmState } = await import('../web/src/confirm.ts');
  await act(async () => { applyAutomation({ ...withDraft(), draft: { ...withDraft().draft!, proposal: { id: 'p12', at: 6, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'Otra' } as never } } }); });
  await act(() => settle(20));
  assert.equal(confirmState.value, null, 'nothing by hand: no question');
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Otra cosa');
  await type(box.querySelector('#rn-prompt'), 'Un retoque mío');
  await act(async () => { applyAutomation({ ...withDraft(), draft: { ...withDraft().draft!, proposal: { id: 'p13', at: 7, draft: { name: 'otra cosa', schedule: '0 8 * * *', kind: 'ai', prompt: 'Otra, a las 8' } as never } } }); });
  await act(() => settle(20));
  assert.equal(confirmState.value, null, 'the same routine refined: no question');
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Otra, a las 8');
  await click(button(box, tr()('builder.automate.create')));
  assert.equal((server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { proposalId?: string }).proposalId, 'p13', 'the applied proposal goes with it');
});


/** The tab keeps its form on the server (E2): the fake route keeps it in the view, as the server does. */
function keepFormRoute(at = 100): void {
  server.routes['POST /api/sessions/s1/automation/form'] = (c: { body: unknown }) => {
    const { draft: _which, ...b } = c.body as { draft: unknown; form: NonNullable<AutomationView['draft']>['form'] } & Record<string, unknown>;
    automation = { ...automation, draft: { ...automation.draft!, page: { ...b, at } as never } };
    return { ok: true };
  };
}
const waitKeep = () => act(async () => { await new Promise((r) => setTimeout(r, 700)); await settle(10); });

test('E2: what was typed in the tab comes back after a reload, from the server', async () => {
  automation = withDraft();
  keepFormRoute();
  await show();
  await type(box.querySelector('#rn-prompt'), 'Escrito a mano');
  await waitKeep();
  const kept = server.to('POST /api/sessions/s1/automation/form').at(-1)!.body as { form: { prompt: string }; touched?: string[]; replacesOffered?: unknown };
  assert.equal(kept.form.prompt, 'Escrito a mano');
  assert.deepEqual(kept.touched, ['prompt']);
  assert.equal(kept.replacesOffered, undefined, 'the page never sends which routines may be replaced');
  await show();
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Escrito a mano', 'a reload finds it');
});

test('U1: a proposal declined stays declined after a reload: never applied nor asked again', async () => {
  automation = withDraft();
  keepFormRoute(3);
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const { confirmState } = await import('../web/src/confirm.ts');
  await type(box.querySelector('#rn-prompt'), 'Mi versión');
  const proposal = { id: 'p20', at: 5, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'Otra' } as never };
  automation = { ...automation, draft: { ...automation.draft!, proposal } };
  await act(async () => { applyAutomation(automation); });
  await act(() => settle(20));
  await act(async () => { confirmState.value?.onNo?.(); confirmState.value = null; });
  await waitKeep();
  assert.deepEqual((server.to('POST /api/sessions/s1/automation/form').at(-1)!.body as { declined?: string[] }).declined, ['p20']);
  await show();
  assert.equal(confirmState.value, null, 'not asked again');
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Mi versión', 'nor applied');
});

test('the draft as it was kept (empty form, «kind» touched, a proposal 40 s older, nothing handled): opening the tab applies it, unasked', async () => {
  const proposal = { id: 'd132eeee', at: 1795170418005, draft: { name: 'Parte diario de actividad y calidad', kind: 'script', schedule: '30 23 * * *', command: ['python3', 'scripts/parte-diario.py'], missed: 'once' } as never };
  automation = {
    sessionId: 's1',
    draft: {
      form: null, id: 'd-1', proposal, savedAt: null, trials: [],
      page: { form: { projectPath: p1.path, name: '', kind: 'text', prompt: '', schedule: '', notify: 'files', missed: 'once', where: 'main' }, touched: ['kind'], at: 1795170457776 },
    },
    creations: [],
  };
  keepFormRoute();
  await show();
  const { confirmState } = await import('../web/src/confirm.ts');
  assert.equal(confirmState.value, null, 'nothing asked: the form held nothing of the person');
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad');
  await waitKeep();
  // The applied form, appliedFrom and handled reach the server in one save, never handled alone.
  const saves = server.to('POST /api/sessions/s1/automation/form').map((c) => c.body as { appliedFrom?: string; handled?: string; form: { kind: string; name: string } });
  assert.ok(saves.every((b) => !b.handled || (b.appliedFrom === b.handled && b.form.name)), 'handled always travels with the applied form');
  const kept = saves.at(-1)!;
  assert.equal(kept.appliedFrom, 'd132eeee');
  assert.equal(kept.handled, 'd132eeee');
  assert.equal(kept.form.kind, 'script');
  assert.equal(kept.form.name, 'Parte diario de actividad y calidad');
  // Back to the session in the same visit: still filled, nothing asked.
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  await act(() => settle(30));
  assert.equal(confirmState.value, null, 'nothing asked on coming back');
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad');
  // A reload reads what the server kept: the same form, nothing asked.
  await show();
  assert.equal(confirmState.value, null, 'nothing asked after a reload');
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad', 'the server kept the applied form');
});

const scriptProposal = { id: 'd132eeee', at: 1795170418005, draft: { name: 'Parte diario de actividad y calidad', kind: 'script', schedule: '30 23 * * *', command: ['python3', 'scripts/parte-diario.py'], missed: 'once' } as never };
const emptyPage = { projectPath: p1.path, name: '', kind: 'text' as const, prompt: '', schedule: '', notify: 'files' as const, missed: 'once' as const, where: 'main' as const, permissionMode: 'auto' as const };
const keptPage = (page: Record<string, unknown>): AutomationView => ({ sessionId: 's1', draft: { form: null, id: 'd-1', proposal: scriptProposal, savedAt: null, trials: [], page: page as never }, creations: [] });
type Kept = { form: { name: string }; appliedFrom?: string; handled?: string; declined?: string[] };
const lastKept = () => server.to('POST /api/sessions/s1/automation/form').at(-1)?.body as Kept | undefined;
const offerButton = () => [...box.querySelectorAll<HTMLButtonElement>('.automate-offer button')][0];

test('recovery: an empty kept form with the proposal handled but never applied nor declined takes it again', async () => {
  automation = keptPage({ form: emptyPage, handled: 'd132eeee', at: 1795170702293 });
  keepFormRoute();
  await show();
  const { confirmState } = await import('../web/src/confirm.ts');
  assert.equal(confirmState.value, null);
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad');
  await waitKeep();
  assert.equal(lastKept()!.appliedFrom, 'd132eeee');
});

test('the person\'s draft (empty form, proposal handled and declined): never applied by itself; offered, applied with one click, and it stays after a reload', async () => {
  automation = keptPage({ form: emptyPage, handled: 'd132eeee', declined: ['d132eeee'], at: 1795170702293 });
  keepFormRoute();
  await show();
  const { confirmState } = await import('../web/src/confirm.ts');
  assert.equal(confirmState.value, null, 'nothing asked');
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, '', 'not applied by itself');
  assert.match(text(box.querySelector('.automate-offer')), /Parte diario de actividad y calidad/);
  assert.equal(offerButton()!.getAttribute('aria-label'), tr()('builder.automate.offerApplyLabel', { name: 'Parte diario de actividad y calidad' }));
  await click(offerButton());
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad');
  assert.equal(box.querySelector('.automate-offer'), null, 'the offer goes once applied');
  await waitKeep();
  const kept = lastKept()!;
  assert.equal(kept.appliedFrom, 'd132eeee');
  assert.equal(kept.handled, 'd132eeee');
  assert.ok(!(kept.declined ?? []).includes('d132eeee'), 'applied by the person: no longer declined');
  await show();
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad', 'a reload finds it applied');
});

// The question as the person sees it: the real dialog, with its «Cancelar», Esc and the outside.
const { ConfirmDialog } = await import('../web/src/components/ConfirmDialog.tsx');
const dialogBox = document.createElement('div');
document.body.append(dialogBox);
await act(async () => { render(h(ConfirmDialog, {}), dialogBox); });
const asked = async () => ((await import('../web/src/confirm.ts')).confirmState.value as { title: string } | null)?.title;
const mineAsked = () => keptPage({ form: { ...emptyPage, name: 'Mío', prompt: 'lo mío', schedule: '0 9 * * *' }, touched: ['name', 'prompt'], at: 9 });

for (const how of ['Esc', 'a click outside'] as const) {
  test(`closing the question with ${how} is no «no»: nothing is declined and it is asked again next time`, async () => {
    automation = mineAsked();
    keepFormRoute();
    await show();
    const { confirmState } = await import('../web/src/confirm.ts');
    assert.equal(confirmState.value?.title, tr()('builder.automate.replaceTitle'));
    await act(async () => {
      if (how === 'Esc') window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      else (document.querySelector('.ds-dialog-back') as HTMLElement).click();
    });
    await act(() => settle(20));
    assert.equal(confirmState.value, null, 'closed');
    await waitKeep();
    assert.ok(!(lastKept()?.declined ?? []).includes('d132eeee'), 'nothing declined');
    assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Mío', 'the form stays');
    // In the same visit the proposal stays within reach: «Aplicarla» asks again.
    assert.ok(offerButton(), 'offered');
    await click(offerButton());
    assert.equal(await asked(), tr()('builder.automate.replaceTitle'), 'asked again in the same visit');
    await click(button(document.body, tr()('builder.automate.replace')));
    assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad', 'applied');
    assert.equal(offerButton(), undefined, 'nothing offered once applied');
  });
}

test('closed unanswered, the question comes back on the next visit too', async () => {
  automation = mineAsked();
  keepFormRoute();
  await show();
  const { confirmState } = await import('../web/src/confirm.ts');
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  await act(() => settle(20));
  await show();
  assert.equal(await asked(), tr()('builder.automate.replaceTitle'), 'asked again');
  await act(async () => { confirmState.value?.onDismiss?.(); confirmState.value = null; });
});

test('«Cancelar» is the person\'s «no»: declined, kept, not asked by itself again; «Aplicarla» stays and asks first over the full form', async () => {
  automation = mineAsked();
  keepFormRoute();
  await show();
  const { confirmState } = await import('../web/src/confirm.ts');
  await click(button(document.body, tr()('life.cancel')));
  await waitKeep();
  assert.deepEqual(lastKept()!.declined, ['d132eeee']);
  await show();
  assert.equal(confirmState.value, null, 'not asked by itself again');
  // A «Cancelar» by mistake: the proposal is still within reach, through the question.
  assert.ok(offerButton(), 'offered');
  await click(offerButton());
  assert.equal(await asked(), tr()('builder.automate.replaceTitle'), 'the click asks first: the form holds the person\'s work');
  await click(button(document.body, tr()('builder.automate.replace')));
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Parte diario de actividad y calidad');
  await waitKeep();
  assert.ok(!(lastKept()!.declined ?? []).includes('d132eeee'), 'applied: no longer declined');
});

const pieceAsked = (): AutomationView => ({
  sessionId: 's1',
  draft: { form: null, id: 'd-1', proposal: null, savedAt: null, trials: [], page: { form: { ...emptyPage, name: 'Mío', prompt: 'lo mío', schedule: '0 9 * * *' }, touched: ['name', 'prompt'], at: 9 } as never,
    pieceProposal: { id: 'pk1', kind: 'skill', at: 5, draft: { name: 'resumen', description: 'Resume', instructions: 'Resume en tres líneas.' } } },
  creations: [],
});

test('across kinds: a skill proposed over a routine typed by hand asks; Esc declines nothing and «Aplicarla» asks again; «Cancelar» declines', async () => {
  automation = pieceAsked();
  keepFormRoute();
  await show();
  const { confirmState } = await import('../web/src/confirm.ts');
  assert.equal(await asked(), tr()('builder.automate.replaceTitle'));
  await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })); });
  await act(() => settle(20));
  await waitKeep();
  assert.ok(!(lastKept()?.declined ?? []).includes('pk1'), 'nothing declined');
  assert.match(text(box.querySelector('.automate-offer')), /resumen/);
  await click(offerButton());
  assert.equal(await asked(), tr()('builder.automate.replaceTitle'), 'asked again in the same visit');
  await click(button(document.body, tr()('life.cancel')));
  await waitKeep();
  assert.deepEqual(lastKept()!.declined, ['pk1']);
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'Mío', 'the routine stays');
  assert.equal(confirmState.value, null);
});

const tryButton = () => [...box.querySelectorAll<HTMLButtonElement>('.automate-actions button')].find((b) => text(b) === tr()('builder.trial.try'))!;

test('«Probar» follows whether the form can be tried: empty says what is missing, a script says how, a whole AI routine can', async () => {
  automation = withDraft({ form: { projectPath: p1.path, name: '', kind: 'text', prompt: '', schedule: '', notify: 'files', missed: 'once', where: 'main' } });
  await show();
  // The tab, opened by the person (it does not depend on what an earlier test left).
  if (!box.querySelector('.automate-tab')) await openAutomate();
  let b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  const missing = text(box.querySelector('#automate-try-note'));
  // The same fields «Crear» asks for, in the form's words.
  assert.equal(missing, tr()('recipes.missing', { list: [tr()('routines.editForm.name'), tr()('routines.new.promptLabel'), tr()('routines.when')].join(', ') }));
  assert.equal(b.getAttribute('data-tip'), missing, 'the reason in its tooltip');
  assert.equal(b.getAttribute('aria-describedby'), 'automate-try-note', 'and read from the note');
  // A click points at what is missing, takes the focus there, and launches nothing.
  await click(b);
  const name = box.querySelector<HTMLInputElement>('#rn-name')!;
  assert.equal(document.activeElement, name, 'the first missing field takes the focus');
  assert.equal(name.getAttribute('aria-invalid'), 'true', 'and says it is the one stopping it');
  assert.equal(server.to('POST /api/sessions/s1/automation/try').length, 0);

  const sendsForm = { projectPath: p1.path, name: 'Parte', kind: 'script' as const, command: ['python3', 'x.py'], schedule: '30 23 * * *', notify: 'files' as const, missed: 'once' as const, where: 'main' as const };
  const scriptProposal = (id: string, over: Record<string, unknown> = {}) => ({ id, at: 1, draft: { name: 'Parte', kind: 'script', schedule: '30 23 * * *', command: ['python3', 'x.py'], ...over } });
  const sentTry = () => server.to('POST /api/sessions/s1/automation/try').at(-1)!.body as { form: Record<string, unknown>; proposalId?: string };
  // A script whose order came from no applied proposal and no routine: nothing to try.
  automation = withDraft({ form: sendsForm });
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(text(box.querySelector('#automate-try-note')), tr()('builder.tryNoCommand'));
  // The proposal applied in the form: it is tried, named by its id, and the page never sends the order.
  automation = withDraft({ form: sendsForm, proposal: scriptProposal('pa'), page: { form: sendsForm, appliedFrom: 'pa' } } as never);
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), null, 'an applied script proposal can be tried');
  await click(b);
  assert.equal(sentTry().form.kind, 'script');
  assert.equal('command' in sentTry().form, false, 'the order stays with the server');
  assert.equal(sentTry().proposalId, 'pa', 'named as «Guardar» names it');
  // A newer proposal the person declined («No» in the dialog, kept with the form): never tried; the
  // one applied before (kept by the server with the form) is.
  automation = withDraft({ form: sendsForm, proposal: scriptProposal('pb'), page: { form: sendsForm, appliedFrom: 'pa', declined: ['pb'] } } as never);
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), null);
  await click(b);
  assert.equal(sentTry().proposalId, 'pa', 'the applied one, never the declined one');
  // A script proposal not applied, and none applied before: not tried, and said.
  automation = withDraft({ form: sendsForm, proposal: scriptProposal('pb'), page: { form: sendsForm, declined: ['pb'] } } as never);
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(text(box.querySelector('#automate-try-note')), tr()('builder.tryNotApplied'));
  // A change of a saved script routine with no proposal applied: its saved order, which the form shows; no id sent.
  automation = withDraft({ form: sendsForm, routineId: 'r1', savedAt: 1, proposal: scriptProposal('pc'), page: { form: sendsForm, declined: ['pc'] } } as never);
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), null, 'a change tries its saved order');
  assert.equal(text(box.querySelector('#automate-try-note')), tr()('routines.new.tryCost'));
  await click(b);
  assert.equal(sentTry().proposalId, undefined);
  // A change where the person applied A, then B came and was not applied: A is tried, by its id.
  automation = withDraft({ form: sendsForm, routineId: 'r1', savedAt: 1, proposal: scriptProposal('pe'), page: { form: sendsForm, appliedFrom: 'pd', declined: ['pe'] } } as never);
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), null);
  await click(b);
  assert.equal(sentTry().proposalId, 'pd', 'the applied proposal, not the saved order nor the newer one');
  // A script whose proposal sends or publishes something: not tried, and said.
  automation = withDraft({
    form: sendsForm,
    proposal: { id: 'ps', at: 1, draft: { name: 'Parte', kind: 'script', schedule: '30 23 * * *', command: ['python3', 'x.py'], sends: true } },
    // The proposal was applied to the form (kept with it, as a reload finds it).
    page: { form: sendsForm, appliedFrom: 'ps' },
  } as never);
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(text(box.querySelector('#automate-try-note')), tr()('builder.trySends'));
  assert.equal(b.getAttribute('data-tip'), tr()('builder.trySends'));
  assert.equal(b.getAttribute('aria-label'), null, 'the note carries the reason, not a second copy in its name');
  // The proposal applied before, kept by the server since a newer one came, sends something: greyed
  // out too, with its reason (the server says so without its order).
  automation = withDraft({ form: sendsForm, proposal: scriptProposal('pg'), page: { form: sendsForm, appliedFrom: 'pf', appliedSends: true, declined: ['pg'] } } as never);
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  assert.equal(text(box.querySelector('#automate-try-note')), tr()('builder.trySends'));

  automation = withDraft();
  await show();
  b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), null);
  assert.equal(b.getAttribute('aria-label'), null);
  assert.equal(text(box.querySelector('#automate-try-note')), tr()('routines.new.tryCost'));
});

test('«Probar» off with no name marks it and takes the focus there, and tries nothing', async () => {
  automation = withDraft({ form: { projectPath: p1.path, name: '', kind: 'text', prompt: '', schedule: '', notify: 'files', missed: 'once', where: 'main' } });
  await show();
  if (!box.querySelector('.automate-tab')) await openAutomate();
  const b = tryButton();
  assert.equal(b.getAttribute('aria-disabled'), 'true');
  await click(b);
  const name = box.querySelector<HTMLInputElement>('#rn-name')!;
  assert.equal(document.activeElement, name, 'the first missing field takes the focus');
  assert.equal(name.getAttribute('aria-invalid'), 'true', 'and is marked as the one stopping it');
  assert.equal(server.to('POST /api/sessions/s1/automation/try').length, 0, 'nothing is tried');
});

test('clicking the kind already chosen is no hand edit: nothing is kept as touched', async () => {
  automation = withDraft();
  keepFormRoute();
  await show();
  const textKind = [...box.querySelectorAll<HTMLButtonElement>('button[role="radio"]')].find((b) => text(b) === tr()('routines.new.kindText'));
  await click(textKind);
  await type(box.querySelector('#rn-prompt'), 'Escrito a mano');
  await waitKeep();
  assert.deepEqual((server.to('POST /api/sessions/s1/automation/form').at(-1)!.body as { touched?: string[] }).touched, ['prompt']);
});

test('E2: the last proposal the tab dealt with is not applied again after a reload, over a hand edit', async () => {
  const proposal = { id: 'p21', at: 5, draft: { name: 'resumen', schedule: '0 9 * * *', kind: 'ai', prompt: 'Lo que propuso' } as never };
  automation = withDraft({
    proposal,
    page: { form: { ...withDraft().draft!.form!, prompt: 'Lo cambié después' }, appliedFrom: 'p20', handled: 'p21', touched: ['prompt'], at: 9 },
  });
  await show();
  const { confirmState } = await import('../web/src/confirm.ts');
  assert.equal(confirmState.value, null, 'nothing asked');
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'Lo cambié después', 'the hand edit stays');
});

test('E1: after «Deshacer» of a proposal that changes a routine, «Crear» sends no routine to replace', async () => {
  automation = withDraft();
  keepFormRoute();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const proposal = { id: 'p22', at: 5, draft: { name: 'informe diario', schedule: '0 7 * * *', kind: 'ai', prompt: 'A las siete', replaces: 'r1' } as never };
  automation = { ...automation, draft: { ...automation.draft!, proposal } };
  await act(async () => { applyAutomation(automation); });
  await act(() => settle(20));
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'informe diario');
  await click(button(box, tr()('builder.change.undo')));
  await click(button(box, tr()('builder.automate.create')));
  const body = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { draft: { replaces?: string }; proposalId?: string };
  assert.equal(body.draft.replaces, undefined, 'no routine to replace');
  assert.equal(body.proposalId, undefined, 'and the undone proposal is not sent');
});

const changesX = { id: 'p30', at: 5, draft: { name: 'informe diario', schedule: '0 7 * * *', kind: 'ai', prompt: 'A las siete', replaces: 'r1' } as never };

test('E1 after a reload (A): a proposal that changes X, applied, still changes X: «Crear» names it with its proposal', async () => {
  automation = withDraft();
  keepFormRoute();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  automation = { ...automation, draft: { ...automation.draft!, proposal: changesX } };
  await act(async () => { applyAutomation(automation); });
  await act(() => settle(20));
  await waitKeep();
  const kept = server.to('POST /api/sessions/s1/automation/form').at(-1)!.body as { draft: { id: string }; replaces?: string; handled?: string };
  assert.deepEqual([kept.draft.id, kept.replaces, kept.handled], ['d-1', 'r1', 'p30'], 'the draft it edits, X and the proposal dealt with');
  await show();
  assert.equal(box.querySelector<HTMLInputElement>('#rn-name')!.value, 'informe diario');
  await click(button(box, tr()('builder.automate.save')) ?? button(box, tr()('builder.automate.create')));
  const body = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { draft: { replaces?: string }; proposalId?: string };
  assert.equal(body.draft.replaces, 'r1', 'X, as before the reload');
  assert.equal(body.proposalId, 'p30');
});

test('E1 after a reload (B): X applied, another proposal declined: «Crear» still changes X, never makes a second one', async () => {
  automation = withDraft();
  keepFormRoute();
  await show();
  const { applyAutomation } = await import('../web/src/automation.ts');
  const { confirmState } = await import('../web/src/confirm.ts');
  automation = { ...automation, draft: { ...automation.draft!, proposal: changesX } };
  await act(async () => { applyAutomation(automation); });
  await act(() => settle(20));
  await type(box.querySelector('#rn-prompt'), 'A las siete y cuarto');
  const other = { id: 'p31', at: 6, draft: { name: 'Otra cosa', schedule: '0 9 * * *', kind: 'ai', prompt: 'Otra' } as never };
  automation = { ...automation, draft: { ...automation.draft!, proposal: other } };
  await act(async () => { applyAutomation(automation); });
  await act(() => settle(20));
  await act(async () => { confirmState.value?.onNo?.(); confirmState.value = null; });
  await waitKeep();
  await show();
  assert.equal(confirmState.value, null, 'not asked again');
  assert.equal(box.querySelector<HTMLTextAreaElement>('#rn-prompt')!.value, 'A las siete y cuarto');
  await click(button(box, tr()('builder.automate.save')) ?? button(box, tr()('builder.automate.create')));
  const body = server.to('POST /api/sessions/s1/automation/save').at(-1)!.body as { draft: { replaces?: string }; proposalId?: string };
  assert.equal(body.draft.replaces, 'r1', 'X still');
  // The proposal applied (X, kept by the server with the form) is named, as «Probar» names it; never the declined one.
  assert.equal(body.proposalId, 'p30', 'the applied proposal, never the declined one');
});

test('E2: a form the server will not keep is said in the tab, not swallowed', async () => {
  automation = withDraft();
  server.routes['POST /api/sessions/s1/automation/form'] = () => failure(400, 'forbidden');
  await show();
  await type(box.querySelector('#rn-prompt'), 'Algo que no vale');
  await waitKeep();
  assert.match(text(box), new RegExp(tr()('projects.forbidden').slice(0, 20).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));
});

test('E2: what waits to be kept goes when the page goes away', async () => {
  automation = withDraft();
  keepFormRoute();
  await show();
  await type(box.querySelector('#rn-prompt'), 'Antes de cerrar');
  assert.equal(server.to('POST /api/sessions/s1/automation/form').length, 0, 'still waiting');
  await act(async () => { window.dispatchEvent(new Event('pagehide')); await settle(10); });
  assert.equal((server.to('POST /api/sessions/s1/automation/form').at(-1)!.body as { form: { prompt: string } }).form.prompt, 'Antes de cerrar');
});

const sendInBox = async (words: string) => {
  const composer = box.querySelector<HTMLTextAreaElement>('.bt-composer-textarea')!;
  await type(composer, words);
  await click([...box.querySelectorAll<HTMLButtonElement>('.bt-composer-bar button')].find((b) => text(b) === tr()('session.send')));
  return server.to('POST /api/sessions/s1/messages').at(-1)!.body as { text: string; automation?: { form: { where: string; kind: string } } };
};
const modulesOn = (on: string[]) => { appState.value = { ...appState.value!, modules: { ...appState.value!.modules, on } } as never; };

test('E8: without Worktrees, a draft that ran in a worktree goes with its message to the project\'s folder; the chat is not blocked', async () => {
  automation = withDraft({ form: { ...withDraft().draft!.form!, where: 'worktree' } });
  await show();
  modulesOn(['routines', 'recipes', 'vcs']);
  await act(() => settle(10));
  const sent = await sendInBox('sigue');
  assert.equal(sent.automation?.form.where, 'main');
});

test('E8: without Recetas, a recipe draft is not attached to the message; the message goes as any other', async () => {
  automation = withDraft({ form: { ...withDraft().draft!.form!, kind: 'recipe', prompt: undefined, recipe: { name: 'cierre', values: {} } } as never });
  await show();
  modulesOn(['routines', 'worktrees', 'vcs']);
  await act(() => settle(10));
  const sent = await sendInBox('sigue');
  assert.equal(sent.text, 'sigue');
  assert.equal(sent.automation, undefined, 'no form the server would refuse');
});

test('E11: «Deshacer» after «Descartar» is offered only where it works: not in a closed session, not for a script', async () => {
  automation = withDraft();
  await show('#/session/s1', [{ ...s1, status: 'closed' }]);
  await click(button(box, tr()('builder.automate.discard')));
  assert.equal(toast.value?.text, tr()('builder.automate.discarded'));
  assert.equal(toast.value?.undo, undefined, 'a closed session cannot take a new draft');
  toast.value = null;
  automation = withDraft({ form: { ...withDraft().draft!.form!, kind: 'script', prompt: undefined, command: ['echo', 'hola'] } as never });
  await show();
  await click(button(box, tr()('builder.automate.discard')));
  assert.equal((toast.value as { undo?: unknown } | null)?.undo, undefined, 'a script\'s order went with its proposal');
});

test('U2: «Esperando la propuesta…» goes when a turn ends after the click, even one never seen running', async () => {
  await show('#/session/s1', [{ ...s1, lastTurnAt: 100 }]);
  await openAutomate();
  const waiting = () => [...box.querySelectorAll('[role=status]')].some((x) => text(x).includes(tr()('builder.automate.waiting')));
  await click(button(box, tr()('builder.automate.propose')));
  assert.ok(waiting());
  await act(async () => { sessions.value = [{ ...s1, state: 'idle', lastTurnAt: 200 }]; });
  await act(() => settle(20));
  assert.equal(waiting(), false, 'the turn ended without a proposal: a way out');
});

test('U8: the permissions a draft starts with are fixed once the models are known, and do not move later', async () => {
  const { catalog } = await import('../web/src/catalog.ts');
  const before = catalog.value;
  try {
    catalog.value = { ...before, models: [] };
    automation = withDraft();
    await show();
    await openAutomate();
    assert.equal(automationDrafts.value.s1?.permissionMode ?? null, null, 'not fixed while the models are unknown');
    // Nor guessed on the screen: «Pregunta antes» shown then would turn into the model's own later.
    const summary = () => box.querySelector('.rn-how-sum')?.textContent ?? '';
    assert.doesNotMatch(summary(), new RegExp(`${tr()('modes.default')}|${tr()('modes.auto')}`), 'no mode shown before the models are known');
    await act(async () => { catalog.value = { ...before, models: [{ value: 'default', displayName: 'Default', description: '', efforts: [], auto: true }] as never }; });
    await act(() => new Promise((r) => setTimeout(r, 60)));
    const fixed = automationDrafts.value.s1?.permissionMode;
    assert.ok(fixed, 'fixed when the models arrive');
    assert.match(summary(), new RegExp(tr()('modes.auto')), 'then the one it will run with');
    await act(async () => { catalog.value = { ...before, models: [{ value: 'default', displayName: 'Default', description: '', efforts: [], auto: false }] as never }; });
    await act(() => settle(20));
    assert.equal(automationDrafts.value.s1?.permissionMode, fixed, 'a later catalog does not change it');
  } finally { catalog.value = before; }
});

test('a recipe turned into a skill by hand is not undone by a server view that left before its save', async () => {
  const { applyAutomation, setPieceDraft, automationPieces } = await import('../web/src/automation.ts');
  server.routes['POST /api/sessions/sk/automation/form'] = () => ({ ok: true });
  const change: AutomationView = {
    sessionId: 'sk', creations: [],
    draft: { id: 'd-sk', kind: 'recipe', form: null, proposal: null, savedAt: 1, trials: [], pieceName: 'resumen',
      pieceForm: { piece: 'recipe', name: 'resumen', title: 'Resumen', description: 'Resume', instructions: 'Resume.', fields: [], needsFiles: false, modelMayUse: false } },
  };
  await act(async () => { applyAutomation(change); });
  const mine = automationPieces.value.sk!;
  assert.equal(mine.form.kind, 'recipe');
  // «Skill» pressed: the tab's form is a skill, its save still waiting.
  await act(async () => { setPieceDraft('sk', { ...mine, form: { ...mine.form, kind: 'skill' } }); });
  // A load asked before the click answers now, with the recipe as the server still has it.
  await act(async () => { applyAutomation({ ...change }); });
  assert.equal(automationPieces.value.sk!.form.kind, 'skill', 'the person\'s change stays');
});

test('opening a session reads its «Automatizar» view, and the address that asks for the panel opens it', async () => {
  for (const w of [1400, 600]) {
    width = w;
    try {
      server.calls.length = 0;
      await show(w < 1100 ? '#/session/s1/automate' : '#/session/s1');
      assert.ok(server.to('GET /api/sessions/s1/automation').length >= 1, `the view is read at ${w} px`);
      if (w < 1100) assert.ok(box.querySelector('.automate-tab'), 'the address opens the panel');
      await act(async () => { render(null, box); });
    } finally { width = 1400; }
  }
});

test('a change of a routine saved without an assistant, only OpenCode ready: the panel keeps Claude Code, offers its models and says when it is off', async () => {
  automation = withDraft({ savedAt: 5, routineId: 'r1' });
  await show();
  // Saved by a Battuta from before the field: no `assistant`, so Claude Code's.
  const old = { id: 'r1', name: 'resumen', projectPath: p1.path, kind: 'ai', prompt: 'Resume lo de ayer', schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
  await act(async () => {
    routinesView.value = { routines: [old as never], scheduled: [], proposals: [], attention: [] };
    appState.value = { ...appState.value!, ready: ['opencode'], opencode: { on: true, allowed: true, why: 'allowed', freeModels: true } as never };
  });
  await act(() => settle(30));
  await openAutomate();
  const panel = box.querySelector('.automate-tab')!;
  assert.doesNotMatch(text(panel), /El que elija OpenCode/, 'not OpenCode\'s pick of model');
  // The model it offers is Claude Code's: one picked there is what saves.
  const { catalog } = await import('../web/src/catalog.ts');
  const before = catalog.value;
  try {
    await act(async () => { catalog.value = { models: [{ value: 'opus', displayName: 'Opus 5.5', description: '', efforts: [], auto: true }], account: null }; });
    await act(() => settle(20));
    await click([...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(`${tr()('routines.model')}:`)));
    await click([...box.querySelectorAll<HTMLElement>('.model-menu [role="menuitemradio"], .model-menu .model-item')].find((b) => /Opus/.test(text(b))));
  } finally { catalog.value = before; }
  await click(button(box, tr()('builder.automate.save')));
  const body = server.to('POST /api/sessions/s1/automation/save').at(-1)?.body as { choice: { assistant?: string; model?: string } } | undefined;
  assert.ok(body, 'saved');
  assert.equal(body.choice.assistant, 'claude-code', 'the routine\'s own assistant, never the first ready');
  assert.equal(body.choice.model, 'claude/opus', 'the model the panel offered');
  // Claude Code turned off: the server refuses the change, and the panel says so in its words.
  automation = withDraft({ savedAt: 5, routineId: 'r1' });
  server.routes['POST /api/sessions/s1/automation/save'] = () => failure(409, 'assistant-off');
  try {
    await act(async () => { automationDrafts.value = {}; });
    await act(async () => { render(null, box); });
    await act(async () => { render(h(SessionsWorkspace, {}), box); });
    await act(() => settle(30));
    await openAutomate();
    await click(button(box, tr()('builder.automate.save')));
    assert.ok(text(box).includes(tr()('routines.proposal.assistantOff')), text(box.querySelector('.automate-tab')));
  } finally {
    server.routes['POST /api/sessions/s1/automation/save'] = (c: { body: unknown }) => { routineForm = (c.body as { draft: Record<string, unknown> }).draft; automation = { ...empty(), creations: [{ kind: 'routine', id: 'r2', name: 'resumen' }] }; return { id: 'r2', name: 'resumen' }; };
  }
});

test('a proposal that replaces a routine saved without an assistant, applied with only OpenCode ready: the panel keeps Claude Code for «Guardar» and «Probar»', async () => {
  automation = withDraft();
  await show();
  const old = { id: 'r1', name: 'resumen', projectPath: p1.path, kind: 'ai', prompt: 'Resume lo de ayer', schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };
  await act(async () => {
    routinesView.value = { routines: [old as never], scheduled: [], proposals: [], attention: [] };
    appState.value = { ...appState.value!, ready: ['opencode'], opencode: { on: true, allowed: true, why: 'allowed', freeModels: true } as never };
  });
  const { applyAutomation } = await import('../web/src/automation.ts');
  const a = withDraft({ proposal: { id: 'p30', at: 9, draft: { name: 'resumen', schedule: '0 9 * * *', kind: 'ai', prompt: 'Resume lo de ayer y lo de hoy', replaces: 'r1' } as never } });
  automation = a;
  await act(async () => { applyAutomation(a); });
  await act(() => settle(30));
  await openAutomate();
  const panel = box.querySelector('.automate-tab')!;
  assert.match(text(box.querySelector('.automate-head')), new RegExp(tr()('builder.automate.changeRoutine')), 'a change of r1');
  assert.doesNotMatch(text(panel), /El que elija OpenCode/, 'not OpenCode\'s pick of model');
  const { catalog } = await import('../web/src/catalog.ts');
  const before = catalog.value;
  try {
    await act(async () => { catalog.value = { models: [{ value: 'opus', displayName: 'Opus 5.5', description: '', efforts: [], auto: true }], account: null }; });
    await act(() => settle(20));
    await click([...panel.querySelectorAll<HTMLButtonElement>('button')].find((b) => (b.getAttribute('aria-label') ?? '').startsWith(`${tr()('routines.model')}:`)));
    await click([...box.querySelectorAll<HTMLElement>('.model-menu [role="menuitemradio"], .model-menu .model-item')].find((b) => /Opus/.test(text(b))));
  } finally { catalog.value = before; }
  await click(button(box, tr()('builder.trial.try')));
  const tried = server.to('POST /api/sessions/s1/automation/try').at(-1)?.body as { choice: { assistant?: string; model?: string } } | undefined;
  assert.ok(tried, 'tried');
  assert.equal(tried.choice.assistant, 'claude-code', '«Probar» with the routine\'s own assistant');
  await click(button(box, tr()('builder.automate.save')));
  const body = server.to('POST /api/sessions/s1/automation/save').at(-1)?.body as { choice: { assistant?: string; model?: string } } | undefined;
  assert.ok(body, 'saved');
  assert.deepEqual([body.choice.assistant, body.choice.model], ['claude-code', 'claude/opus']);
});
