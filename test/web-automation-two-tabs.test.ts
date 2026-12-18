import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, failure, settle, sseStream, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { AutomationView, ProjectView, SessionSummary } from '../src/shared/api.ts';

/**
 * The same «Automatizar» draft open in two tabs (or two devices), for routines, recipes and skills.
 * The tab drawn here is the one that falls behind; the other is a second client of the same server,
 * whose saves go through the server's own route. The server here does what the real one does: it
 * refuses a save made from an older form (409 `page-moved`, by `pageAt`) and, after each save, sends
 * `automation` to every tab through the event stream. Nothing is handed to the page by hand.
 */
const p1: ProjectView = { id: 'p1', path: '/w/tienda', name: 'tienda', exists: true, hidden: false, starred: false, worktrees: [], transcripts: 1, lastActivity: 5 };
const s1: SessionSummary = summaryOf({ id: 's1', name: 'informe', projectPath: p1.path, cwd: p1.path });
type Kind = 'routine' | 'recipe' | 'skill';
type Draft = NonNullable<AutomationView['draft']>;

/** The server's own state of the draft: what GET answers, what a save changes, what an event carries. */
let view: AutomationView;
let seq = 100;
const streams: ReturnType<typeof sseStream>[] = [];
const publish = () => streams.at(-1)!.send('automation', { sessionId: 's1', view }, ++seq);

const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'GET /api/sessions': [s1],
  'GET /api/projects': [p1],
  'GET /api/sessions/s1': { summary: s1, items: [], seq: 1 },
  'GET /api/sessions/s1/automation': () => view,
  'GET /api/sessions/s1/usage': { turns: [] },
  'GET /api/sessions/s1/generated': { files: [], partial: false },
  'GET /api/sessions/s1/context': { context: null },
  'GET /api/projects/p1/placement': { busyBy: null, existing: [], git: true },
  'GET /api/events': () => { const s = sseStream(); streams.push(s); return s.response; },
  // As the real route: only onto the form the client last read; then every tab hears it.
  'POST /api/sessions/s1/automation/form': (c: { body: unknown }) => {
    const { draft: _which, pageAt, form, ...marks } = c.body as { draft: unknown; pageAt: number | null; form: Record<string, unknown> } & Record<string, unknown>;
    const now = view.draft!.page?.at ?? null;
    if (pageAt !== now) return failure(409, 'page-moved', { at: now });
    const at = Math.max(Date.now(), (now ?? 0) + 1);
    const piece = 'piece' in form;
    view = { ...view, draft: { ...view.draft!, ...(piece ? { kind: form.piece as 'recipe' | 'skill', pagePieceForm: form as never } : {}), page: { form: piece ? null : form, ...marks, at } as never } };
    publish();
    return { ok: true, at };
  },
});
const { appState, t, route, routeId, tab } = await import('../web/src/store.ts');
const { sessions, chats, projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { recipesView } = await import('../web/src/recipes.ts');
const { toast } = await import('../web/src/toast.ts');
const { automationViews, automationDrafts, automationPieces, automationLocked, automationTab, automationSeen, resetAutomationVisit, KEEP_FORM_MS } = await import('../web/src/automation.ts');
const { confirmState, resetConfirms } = await import('../web/src/confirm.ts');
const { connect } = await import('../web/src/events.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const { ConfirmDialog } = await import('../web/src/components/ConfirmDialog.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const tr = () => t.value;
const state = () => stateOf({ lang: 'es', boot: 'b1', seq, ready: ['claude-code'], modules: { profile: 'office', start: 'office', on: ['routines', 'recipes', 'library', 'worktrees', 'vcs'], ask: false } });
server.routes['GET /api/state'] = () => state();

const box = document.createElement('div');
const dialogBox = document.createElement('div');
document.body.append(box, dialogBox);
await act(async () => { render(h(ConfirmDialog, {}), dialogBox); });
// The event stream, open as in any tab.
void connect();
await settle();
streams.at(-1)!.send('hello', { seq, boot: 'b1' });
await act(() => settle(20));

const routineForm = (over: Record<string, unknown> = {}) => ({ projectPath: p1.path, name: '', kind: 'text', prompt: '', schedule: '', notify: 'files', missed: 'once', where: 'main', ...over });
const pieceForm = (kind: 'recipe' | 'skill', over: Record<string, unknown> = {}) => ({ piece: kind, name: '', description: '', instructions: '', ...(kind === 'recipe' ? { fields: [], needsFiles: false, modelMayUse: false } : {}), ...over });
/** Per kind: the draft, its text field, a form written by the person, and a proposal for another one. */
const K = {
  routine: {
    draft: (page?: Record<string, unknown>): Draft => ({ id: 'd-1', form: null, proposal: null, savedAt: null, trials: [], ...(page ? { page: page as never } : {}) }),
    field: '#rn-prompt',
    mine: (text: string) => ({ form: routineForm({ name: 'Mío', prompt: text, schedule: '0 9 * * *' }), touched: ['name', 'prompt'] }),
    propose: (id: string) => { view = { ...view, draft: { ...view.draft!, proposal: { id, at: 5, draft: { name: 'Otra', kind: 'ai', schedule: '0 8 * * *', prompt: 'Lo propuesto' } as never } } }; },
    applied: (id: string) => ({ form: routineForm({ name: 'Otra', prompt: 'Lo propuesto', schedule: '0 8 * * *' }), appliedFrom: id, handled: id }),
  },
  recipe: pieceKind('recipe'),
  skill: pieceKind('skill'),
} as const;
function pieceKind(kind: 'recipe' | 'skill') {
  return {
    draft: (page?: Record<string, unknown>): Draft => ({ id: 'd-1', kind, form: null, proposal: null, savedAt: null, trials: [], pieceForm: null, ...(page ? { page: { ...page, form: null } as never, pagePieceForm: page.form as never } : {}) }),
    field: '#re-instructions',
    mine: (text: string) => ({ form: pieceForm(kind, { name: 'mia', description: 'La mía', instructions: text }), touched: ['instructions'] }),
    propose: (id: string) => { view = { ...view, draft: { ...view.draft!, pieceProposal: { id, kind, at: 5, draft: { name: 'otra', description: 'La otra', instructions: 'Lo propuesto', ...(kind === 'recipe' ? { recipe: { title: 'Otra', fields: [] } } : {}) } } as never } }; },
    applied: (id: string) => ({ form: pieceForm(kind, { name: 'otra', description: 'La otra', instructions: 'Lo propuesto' }), appliedFrom: id, handled: id }),
  };
}

/** The other tab saves: a second client of the same server, from the form it last read. */
async function otherTabSaves(page: { form: Record<string, unknown> } & Record<string, unknown>): Promise<number> {
  const { form, ...marks } = page;
  const res = await fetch('/api/sessions/s1/automation/form', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ draft: { id: 'd-1', savedAt: null }, pageAt: view.draft!.page?.at ?? null, form, ...marks }) });
  await act(() => settle(30));
  return res.status;
}
/** The server receives a proposal (the assistant proposed): every tab hears it. */
async function serverProposes(kind: Kind, id: string): Promise<void> {
  K[kind].propose(id);
  await act(async () => { publish(); });
  await act(() => settle(30));
}
async function show(): Promise<void> {
  appState.value = state();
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
  automationTab.value = { sessionId: 's1', tab: 'automate' };
  route.value = 'session';
  routeId.value = 's1';
  tab.value = 'chat';
  location.hash = '#/session/s1';
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  for (let i = 0; i < 20 && !box.querySelector('.automate'); i++) await act(() => settle(30));
}
const fieldValue = (kind: Kind) => (box.querySelector(K[kind].field) as HTMLInputElement | null)?.value;
async function type(kind: Kind, value: string) {
  const el = box.querySelector(K[kind].field) as HTMLInputElement;
  assert.ok(el, 'the field is there');
  await act(async () => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(() => settle(10));
}
const waitKeep = () => act(async () => { await new Promise((r) => setTimeout(r, KEEP_FORM_MS + 150)); await settle(20); });
const cancelButton = () => [...document.querySelectorAll<HTMLButtonElement>('.ds-dialog button')].find((b) => text(b) === tr()('life.cancel'));
const serverText = (kind: Kind) => {
  const page = view.draft!.page as { form?: Record<string, unknown> } | undefined;
  const form = (kind === 'routine' ? page?.form : view.draft!.pagePieceForm) as Record<string, unknown> | undefined;
  return form?.[kind === 'routine' ? 'prompt' : 'instructions'];
};
const serverMarks = () => view.draft!.page as { appliedFrom?: string; declined?: string[] } | undefined;

afterEach(async () => {
  await act(async () => { render(null, box); });
  resetConfirms();
  toast.value = null;
  server.calls.length = 0;
});

for (const kind of ['routine', 'recipe', 'skill'] as const) {
  test(`${kind}: the other tab writes and the server tells this one: a proposal arriving later never fills the form over that, it asks`, async () => {
    view = { sessionId: 's1', draft: K[kind].draft(), creations: [] };
    await show();
    assert.equal(fieldValue(kind), '', 'this tab: the empty form');
    // The other tab writes; the server keeps it and tells every tab.
    assert.equal(await otherTabSaves(K[kind].mine('Escrito en la otra pestaña')), 200);
    assert.equal(fieldValue(kind), 'Escrito en la otra pestaña', 'this tab takes it');
    // The proposal arrives: over the person's work in the other tab, it is asked, never applied.
    await serverProposes(kind, 'p1');
    assert.equal(fieldValue(kind), 'Escrito en la otra pestaña', 'not filled over it');
    assert.equal((confirmState.value as { title: string } | null)?.title, tr()('builder.automate.replaceTitle'));
    // «Cancelar» here goes from the form the server holds: kept, with what the other tab wrote.
    const cancel = cancelButton();
    assert.ok(cancel, 'the question is on screen');
    await act(async () => { cancel!.click(); });
    await waitKeep();
    assert.equal(serverText(kind), 'Escrito en la otra pestaña');
    assert.deepEqual(serverMarks()?.declined, ['p1']);
  });

  test(`${kind}: this tab's save from an older copy is refused (409): it reads the draft again and never writes over the other tab`, async () => {
    view = { sessionId: 's1', draft: K[kind].draft(), creations: [] };
    await show();
    // Something typed here; its save waits…
    await type(kind, 'Escrito aquí');
    // …while the other tab saves first. This tab has its own copy waiting, so it keeps it for now.
    assert.equal(await otherTabSaves(K[kind].mine('Escrito en la otra pestaña')), 200);
    await waitKeep();
    assert.equal(server.to('POST /api/sessions/s1/automation/form').length, 2, 'the other tab\'s save, then this one\'s, refused');
    assert.equal(serverText(kind), 'Escrito en la otra pestaña', 'the server never took the older copy');
    assert.equal(fieldValue(kind), 'Escrito en la otra pestaña', 'this tab read the draft again');
    assert.equal(toast.value?.text, tr()('builder.automate.pageMoved'), 'and says so');
  });

  test(`${kind}: «Cancelar» in a tab behind never undoes a proposal accepted in the other (409)`, async () => {
    view = { sessionId: 's1', draft: K[kind].draft({ ...K[kind].mine('Lo mío'), at: 10 }), creations: [] };
    K[kind].propose('p2');
    await show();
    assert.ok(cancelButton(), 'this tab asks about the proposal');
    // Something typed here keeps this tab's copy its own (its save waits)…
    await type(kind, 'Lo mío, cambiado');
    // …when the other tab accepts the proposal.
    assert.equal(await otherTabSaves(K[kind].applied('p2')), 200);
    assert.equal(serverMarks()?.appliedFrom, 'p2');
    // «Cancelar» here: its save goes from the older form and is refused.
    const cancel = cancelButton();
    assert.ok(cancel, 'the question is still on screen here');
    await act(async () => { cancel!.click(); });
    await waitKeep();
    assert.equal(serverMarks()?.appliedFrom, 'p2', 'still applied');
    assert.ok(!(serverMarks()?.declined ?? []).includes('p2'), 'never declined by the tab behind');
    assert.equal(serverText(kind), 'Lo propuesto');
    assert.equal(fieldValue(kind), 'Lo propuesto', 'this tab now shows what was accepted');
  });
}
