import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AutomationView, BuilderTrialView, ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * «Para probarla» of a recipe or a skill in a session's «Automatizar» (the page): the same options
 * row as Recetas' launch (assistant, model with its effort, permissions), starting from the
 * session's own assistant, model and effort with Manual permissions, and always sent as chosen;
 * «Saltarse los permisos» only where Ajustes allows it; an assistant not ready here said, never
 * swapped. The trial's card comes into view when the trial starts and when it asks a permission.
 */
mock.timers.enable({ apis: ['setInterval'] });
const media = (q: string) => ({ matches: !/max-width/.test(q), media: q, onchange: null, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false });
(globalThis as { matchMedia?: unknown }).matchMedia = media;
(window as unknown as { matchMedia: unknown }).matchMedia = media;
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const base = (over: Partial<SessionSummary> = {}) => summaryOf({ id: 's1', name: 'informe', projectPath: p1.path, cwd: p1.path, ...over });
let s1: SessionSummary = base();
type Draft = NonNullable<AutomationView['draft']>;
const skillDraft = (over: Partial<Draft> = {}): AutomationView => ({
  sessionId: 's1',
  draft: { id: 'd-1', kind: 'skill', form: null, proposal: null, savedAt: null, trials: [], pieceForm: { piece: 'skill', name: 'resumen', description: 'Resume', instructions: 'Resume.' }, ...over },
  creations: [],
});
let automation: AutomationView = skillDraft();
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions': () => [s1],
  'GET /api/projects': [p1],
  'GET /api/sessions/s1': () => ({ summary: s1, items: [], seq: 1 }),
  'GET /api/sessions/s1/automation': () => automation,
  'POST /api/sessions/s1/automation/form': () => ({ ok: true }),
  'POST /api/sessions/s1/automation/try': () => ({ trialId: 'tr1', sessionId: 't1' }),
  'GET /api/sessions/s1/usage': { turns: [] },
  'GET /api/sessions/s1/generated': { files: [], partial: false },
  'GET /api/sessions/s1/context': { context: null },
  'GET /api/sessions/t1': () => ({ summary: trialSession, items: [], seq: 1 }),
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
});
let trialSession: SessionSummary = summaryOf({ id: 't1', projectPath: p1.path, cwd: p1.path });
const { appState, t, tab, route, routeId } = await import('../web/src/store.ts');
const { sessions, chats, projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { defaults } = await import('../web/src/models.ts');
const { markTrialStarted } = await import('../web/src/builder/trial-sight.ts');
const { toast } = await import('../web/src/toast.ts');
const { automationViews, automationDrafts, automationPieces, automationLocked, automationTab, automationProposing, automationAsked, automationSeen, resetAutomationVisit } = await import('../web/src/automation.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);
const defaultsBefore = defaults.value;

async function show(ready: ('claude-code' | 'opencode')[] = ['claude-code']): Promise<void> {
  appState.value = stateOf({ lang: 'es', ready, modules: { profile: 'office', start: 'office', on: ['routines', 'recipes', 'library'], ask: false } });
  sessions.value = [s1, trialSession];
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
  for (let i = 0; i < 20 && !box.querySelector('.automate-tab .automate'); i++) await act(() => settle(30));
}
const pane = () => box.querySelector('.automate-tab')!;
const row = () => pane().querySelector('fieldset.ds-field--group')!;
async function click(el: Element | undefined | null) { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await act(() => settle(30)); }
async function type(el: Element | null, value: string) { assert.ok(el, 'the field is there'); await act(async () => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event('input', { bubbles: true })); }); await act(() => settle(20)); }
const tryButton = () => [...box.querySelectorAll<HTMLButtonElement>('.automate-actions button')].find((b) => text(b).startsWith(tr()('builder.trial.try')));
const taskField = () => [...pane().querySelectorAll<HTMLInputElement>('input')].find((i) => !!i.labels?.[0] && text(i.labels[0]) === tr()('builder.piece.task'))!;
async function tryIt() { await type(taskField(), 'resume el acta'); await click(tryButton()); }
const tried = () => server.to('POST /api/sessions/s1/automation/try').map((c) => (c.body as { choice: { assistant?: string; model?: string | null; effort?: string | null; permissionMode?: string } }).choice);
const modePill = () => [...row().querySelectorAll<HTMLButtonElement>('button.pill')].find((b) => b.getAttribute('aria-haspopup') === 'menu' && !b.id);
const modelPill = () => [...row().querySelectorAll<HTMLButtonElement>('button.pill')].find((b) => b.getAttribute('aria-haspopup') === 'dialog');

afterEach(async () => {
  await act(async () => { render(null, box); });
  toast.value = null;
  confirmState.value = null;
  server.calls.length = 0;
  automation = skillDraft();
  s1 = base();
  trialSession = summaryOf({ id: 't1', projectPath: p1.path, cwd: p1.path });
  defaults.value = defaultsBefore;
  tab.value = 'chat';
});

test('the trial starts with the session\'s assistant, model and effort, and Manual permissions, all sent', async () => {
  s1 = base({ assistant: 'opencode', provider: 'opencode', modelRef: 'opencode/big-pickle', effort: 'high' });
  await show(['claude-code', 'opencode']);
  assert.match(text(row().querySelector('#automate-run-s1-assistant')), /OpenCode/);
  await tryIt();
  assert.deepEqual(tried()[0], { assistant: 'opencode', model: 'opencode/big-pickle', effort: 'high', permissionMode: 'default' });
});

test('the model chosen for the trial is the one sent', async () => {
  await show();
  await click(modelPill());
  const sonnet = [...pane().querySelectorAll<HTMLButtonElement>('.model-menu .model-item')].find((b) => /sonnet/i.test(text(b)));
  await click(sonnet);
  await tryIt();
  assert.equal(tried()[0]!.assistant, 'claude-code');
  assert.equal(tried()[0]!.model, 'claude/sonnet');
});

test('«Saltarse los permisos» is offered only when Ajustes allows it, without «Plan»', async () => {
  await show();
  await click(modePill());
  const items = () => [...pane().querySelectorAll('.mode-menu [role=menuitemradio]')].map((b) => text(b.querySelector('.mode-name')));
  assert.ok(!items().includes(tr()('modes.bypassPermissions')), 'not while Ajustes does not allow it');
  assert.ok(!items().includes(tr()('modes.plan')), 'never «Plan» in a trial');
  assert.ok(!items().includes(tr()('modes.auto')), 'no «Auto» with a model that does not take it');
  await click(modePill());
  defaults.value = { ...defaultsBefore, allowBypass: true };
  await act(() => settle(20));
  await click(modePill());
  await click([...pane().querySelectorAll('.mode-menu [role=menuitemradio]')].find((b) => text(b.querySelector('.mode-name')) === tr()('modes.bypassPermissions')));
  assert.ok(modePill()!.classList.contains('danger'));
  await tryIt();
  assert.equal(tried()[0]!.permissionMode, 'bypassPermissions');
});

test('a session whose assistant is not ready here: said, «Probar» waits, and the person chooses another', async () => {
  s1 = base({ assistant: 'opencode', provider: 'opencode', modelRef: 'opencode/big-pickle' });
  await show(['claude-code']);
  const note = tr()('runOptions.unready', { assistant: 'OpenCode' });
  assert.ok([...row().querySelectorAll('[role=status]')].some((n) => text(n) === note), 'said in plain words');
  // «Probar» says why it cannot go, for this case: not «no assistant is ready».
  await type(taskField(), 'resume el acta');
  assert.equal(text(box.querySelector('#automate-try-note')), tr()('builder.piece.runUnready', { assistant: 'OpenCode' }));
  await tryIt();
  assert.equal(tried().length, 0, 'never tried with another assistant in silence');
  await click(row().querySelector('#automate-run-s1-assistant'));
  await click([...row().querySelectorAll('[role=menuitemradio]')].find((b) => text(b) === 'Claude Code'));
  // The pill stays (the session's assistant is still not ready), so the focus has somewhere to be.
  assert.ok(row().querySelector('#automate-run-s1-assistant'), 'the assistant pill is still there');
  assert.equal([...row().querySelectorAll('[role=status]')].some((n) => text(n) === note), false, 'the notice goes');
  await tryIt();
  assert.equal(tried()[0]!.assistant, 'claude-code');
  assert.equal(tried()[0]!.model, null, 'not OpenCode\'s model for Claude Code');
});

test('«Decide sola» and «Saltarse los permisos» do not come back by themselves', async () => {
  const { catalog } = await import('../web/src/catalog.ts');
  const before = catalog.value;
  try {
    catalog.value = { ...before, models: [
      { value: 'default', displayName: 'Default', description: 'Opus · recommended', efforts: ['high'], auto: true },
      { value: 'haiku', displayName: 'Haiku', description: 'Fast', efforts: [], auto: false },
    ] as never };
    defaults.value = { ...defaultsBefore, allowBypass: true };
    await show();
    const pickMode = async (key: 'modes.auto' | 'modes.bypassPermissions') => {
      await click(modePill());
      await click([...pane().querySelectorAll('.mode-menu [role=menuitemradio]')].find((b) => text(b.querySelector('.mode-name')) === tr()(key)));
    };
    const pickModel = async (re: RegExp) => {
      await click(modelPill());
      await click([...pane().querySelectorAll<HTMLButtonElement>('.model-menu .model-item')].find((b) => re.test(text(b))));
    };
    await pickMode('modes.auto');
    assert.match(text(modePill()), new RegExp(tr()('modes.auto')));
    await pickModel(/haiku/i);
    assert.match(text(modePill()), new RegExp(tr()('modes.default')), 'Haiku does not take it: Manual');
    await pickModel(new RegExp(`opus|${tr()('modelMenu.default')}`, 'i'));
    assert.match(text(modePill()), new RegExp(tr()('modes.default')), 'back on a model that takes it: still Manual');
    await pickMode('modes.bypassPermissions');
    defaults.value = { ...defaultsBefore, allowBypass: false };
    await act(() => settle(20));
    assert.match(text(modePill()), new RegExp(tr()('modes.default')), 'turned off in Ajustes: Manual');
    defaults.value = { ...defaultsBefore, allowBypass: true };
    await act(() => settle(20));
    assert.match(text(modePill()), new RegExp(tr()('modes.default')), 'turned on again: still Manual');
    await tryIt();
    assert.equal(tried()[0]!.permissionMode, 'default', 'what is shown is what is sent');
  } finally { catalog.value = before; }
});

test('the starting values follow the session until the person touches the row', async () => {
  await show(['claude-code', 'opencode']);
  s1 = base({ assistant: 'opencode', provider: 'opencode', modelRef: 'opencode/big-pickle' });
  sessions.value = [s1, trialSession];
  await act(() => settle(30));
  assert.match(text(row().querySelector('#automate-run-s1-assistant')), /OpenCode/, 'followed while untouched');
  await click(row().querySelector('#automate-run-s1-assistant'));
  await click([...row().querySelectorAll('[role=menuitemradio]')].find((b) => text(b) === 'Claude Code'));
  s1 = base({ assistant: 'opencode', provider: 'opencode', modelRef: 'opencode/other' });
  sessions.value = [s1, trialSession];
  await act(() => settle(30));
  assert.match(text(row().querySelector('#automate-run-s1-assistant')), /Claude Code/, 'kept once touched');
});

const trial = (over: Partial<BuilderTrialView> = {}): BuilderTrialView => ({ id: 'tr1', kind: 'routine', status: 'running', sessionId: 't1', cwd: p1.path, startedAt: 1, ...over }) as BuilderTrialView;

test('the trial\'s card comes into view and takes the focus when the trial starts, and again when it asks a permission', async () => {
  await show();
  const scrolled: Element[] = [];
  const proto = window.HTMLElement.prototype as unknown as { scrollIntoView?: (o?: unknown) => void };
  const before = proto.scrollIntoView;
  proto.scrollIntoView = function (this: Element) { scrolled.push(this); };
  try {
    markTrialStarted('tr-a');
    automation = skillDraft({ trials: [trial({ id: 'tr-a', sessionId: 't1' })] });
    automationViews.value = { s1: automation };
    await act(() => settle(30));
    const card = pane().querySelector<HTMLElement>('[data-trial-session="t1"]');
    assert.ok(card, 'the card is drawn');
    assert.equal(scrolled.length, 1, 'brought into view on start');
    assert.equal(document.activeElement, card, 'and it has the focus');
    // Drawn again: nothing moves.
    automationViews.value = { s1: { ...automation } };
    await act(() => settle(30));
    assert.equal(scrolled.length, 1);
    // The trial asks a permission: into view again.
    (document.activeElement as HTMLElement | null)?.blur();
    trialSession = { ...trialSession, asks: [{ id: 'ask-1', ask: 'permission', toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: Date.now() }] };
    sessions.value = [s1, trialSession];
    automation = skillDraft({ trials: [trial({ id: 'tr-a', sessionId: 't1', status: 'asked' })] });
    automationViews.value = { s1: automation };
    await act(() => settle(30));
    assert.equal(scrolled.length, 2, 'brought into view when it asks');
    assert.equal(document.activeElement, pane().querySelector('[data-trial-session="t1"]'));
  } finally { proto.scrollIntoView = before; }
});

test('while the person is typing in a field the card does not take the focus', async () => {
  await show();
  const field = taskField();
  field.focus();
  markTrialStarted('tr-b');
  automation = skillDraft({ trials: [trial({ id: 'tr-b', sessionId: 't1' })] });
  automationViews.value = { s1: automation };
  await act(() => settle(30));
  assert.equal(document.activeElement, field, 'the focus stays in the field');
});

const ask = (id: string) => ({ id, ask: 'permission' as const, toolName: 'Bash', input: { command: 'ls' }, rule: null, acceptEdits: false, createdAt: Date.now() });

test('a trial found running or waiting (a reload, another device, the tab opened again) does not take the screen', async () => {
  const scrolled: Element[] = [];
  const proto = window.HTMLElement.prototype as unknown as { scrollIntoView?: (o?: unknown) => void };
  const before = proto.scrollIntoView;
  proto.scrollIntoView = function (this: Element) { scrolled.push(this); };
  try {
    trialSession = { ...trialSession, asks: [ask('ask-old')] };
    automation = skillDraft({ trials: [trial({ id: 'tr-c', sessionId: 't1', status: 'asked' })] });
    await show();
    assert.ok(pane().querySelector('[data-trial-session="t1"]'), 'the card is drawn');
    assert.equal(scrolled.length, 0, 'nothing moved: it was there already');
    assert.notEqual(document.activeElement, pane().querySelector('[data-trial-session="t1"]'));
    // Away from the tab and back: the panel is drawn anew, still nothing moves.
    await click(box.querySelector(`[aria-label="${tr()('shell.closeWorkPanel')}"]`));
    assert.equal(box.querySelector('.automate-tab'), null, 'closed');
    await click(box.querySelector<HTMLButtonElement>('.bt-session-panels [role="tab"][aria-label="' + tr()('tabs.automate') + '"]'));
    assert.ok(box.querySelector('.automate-tab'), 'open again');
    assert.equal(scrolled.length, 0);
    // A new permission while it is drawn: into view.
    trialSession = { ...trialSession, asks: [ask('ask-old'), ask('ask-new')] };
    sessions.value = [s1, trialSession];
    await act(() => settle(30));
    assert.equal(scrolled.length, 1, 'a permission asked while drawn brings it');
  } finally { proto.scrollIntoView = before; }
});

test('a second permission does not take the focus from the first one\'s buttons, nor from an open menu', async () => {
  trialSession = { ...trialSession, asks: [] };
  automation = skillDraft({ trials: [trial({ id: 'tr-d', sessionId: 't1', status: 'running' })] });
  await show();
  trialSession = { ...trialSession, asks: [ask('ask-1')] };
  sessions.value = [s1, trialSession];
  await act(() => settle(30));
  const card = () => pane().querySelector<HTMLElement>('[data-trial-session="t1"]')!;
  const inCard = card().querySelector<HTMLButtonElement>('button');
  assert.ok(inCard, 'the permission has its buttons');
  inCard.focus();
  trialSession = { ...trialSession, asks: [ask('ask-1'), ask('ask-2')] };
  sessions.value = [s1, trialSession];
  await act(() => settle(30));
  assert.equal(document.activeElement, inCard, 'the focus stays on the first permission\'s button');
  // An open menu keeps the focus too.
  await click(modePill());
  const item = pane().querySelector<HTMLButtonElement>('.mode-menu [role=menuitemradio]')!;
  item.focus();
  trialSession = { ...trialSession, asks: [ask('ask-1'), ask('ask-2'), ask('ask-3')] };
  sessions.value = [s1, trialSession];
  await act(() => settle(30));
  assert.equal(document.activeElement, item, 'the focus stays in the menu');
});
