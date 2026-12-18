import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { button, failure, fakeServer, later, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import { until } from './until.ts';
import type { ProposalView, SessionProposalView, SkillProposalView } from '../src/shared/api.ts';

/**
 * Every proposal waiting for an answer is in Te toca, whatever its kind (a routine, a
 * session, a skill, a recipe), and in its numbers, until it is accepted or discarded: it does not go
 * when the session that made it works, ends its turn or sleeps. Only the modules that are on. Drawn
 * in jsdom against a fake server, Spanish fixed; made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'POST /api/routines/proposals/rp1/discard': {}, 'POST /api/library/proposals/kp1/discard': {} });
const { appState, t, now, chatAnchor } = await import('../web/src/store.ts');
const { sessions, counts, projects, projectCounts } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { sessionProposals } = await import('../web/src/session-proposals.ts');
const { libraryProposals, libraryView, loadLibraryProposals, libraryTick } = await import('../web/src/library.ts');
const { ChatView } = await import('../web/src/components/chat/index.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const { SessionsWorkspace } = await import('../web/src/screens/SessionsWorkspace.tsx');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);

const NOW = new Date(2026, 10, 17, 9, 0, 0).getTime();
const ALL = ['routines', 'library', 'recipes'];
const routineP: ProposalView = { id: 'rp1', sessionId: 'coord', projectPath: '/w/demo', createdAt: NOW - 40_000, draft: { name: 'Informe diario', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume el día' } as ProposalView['draft'] };
const sessionP: SessionProposalView = { id: 'sp1', sessionId: 'coord', projectPath: '/w/demo', createdAt: NOW - 30_000, draft: { prompt: 'Escribe las pruebas', name: 'pruebas' } };
const skillP: SkillProposalView = { id: 'kp1', sessionId: 'coord', createdAt: NOW - 20_000, draft: { name: 'resumen', description: 'Resume', instructions: '# R', replaces: false } };
const recipeP: SkillProposalView = { id: 'kr1', sessionId: 'coord', createdAt: NOW - 10_000, draft: { name: 'contrato', description: 'Revisa', instructions: '# C', replaces: false, recipe: { title: 'Revisar un contrato', fields: [], needsFiles: false, modelMayUse: false } } };

function world(state: 'running' | 'idle' | 'dormant' = 'running', on = ALL) {
  now.value = NOW;
  location.hash = '#/your-turn';
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on, ask: false } as never });
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  // The session that proposed goes on with something else: its proposals stay.
  sessions.value = [summaryOf({ id: 'coord', name: 'Coordina', projectPath: '/w/demo', cwd: '/w/demo', state, updatedAt: NOW })];
  routinesView.value = { routines: [], scheduled: [], proposals: [routineP], attention: [], later: [] };
  sessionProposals.value = [sessionP];
  libraryProposals.value = [skillP, recipeP];
}
async function draw() {
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(null, box); });
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}
const waitingRows = () => [
  ...(box.querySelector(`[aria-label="${tr()('yourTurn.blockWaiting')}"]`)?.querySelectorAll('.ds-row') ?? []),
];
const rowOf = (has: string) => waitingRows().find((c) => text(c).includes(has));

for (const state of ['running', 'idle', 'dormant'] as const) {
  test(`every kind of proposal is in «Te esperan» and counted, the session that made it ${state}`, async () => {
    world(state);
    await draw();
    for (const name of ['Informe diario', 'pruebas', '/battuta:resumen', 'Revisar un contrato']) assert.ok(rowOf(name), name);
    assert.equal(waitingRows().length, 4, 'one row each, nothing else waits');
    assert.equal(counts.value.yourTurn, 4, 'the rail counts them');
    assert.equal(projectCounts('/w/demo').yourTurn, 4, 'and its project');
  });
}

test('each row names what it proposes and its card opens the chat at it; answered, the row and its number go', async () => {
  world();
  await draw();
  const routine = rowOf('Informe diario')!;
  assert.match(text(routine), new RegExp(tr()('card.kind.proposedRoutine')));
  assert.match(text(routine), /demo/);
  await act(async () => { (routine as HTMLButtonElement).click(); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  const card = box.querySelector('.bt-turn-detail')!;
  assert.ok(text(card).includes(tr()('turnProposal.routinePhrase', { name: 'Informe diario' })), 'what it proposes, in a sentence');
  await act(async () => { button(card, tr()('turnProposal.see')).click(); });
  assert.deepEqual(chatAnchor.value, { sessionId: 'coord', itemId: 'rp1' });
  assert.match(location.hash, /#\/session\/coord\?from=inbox$/, 'a detail of Te toca: with the Bandeja\'s list');
  // Answered: the lists the server sends no longer have them, and the rows and the number go.
  routinesView.value = { ...routinesView.value, proposals: [] };
  libraryProposals.value = [recipeP];
  await draw();
  assert.equal(rowOf('Informe diario'), undefined);
  assert.equal(rowOf('/battuta:resumen'), undefined);
  assert.equal(counts.value.yourTurn, 2);
});

test('a proposal can be launched or discarded from its card', async () => {
  world();
  server.routes['GET /api/projects/p1/placement'] = { busyBy: null, existing: [], git: false };
  server.routes['POST /api/session-proposals/sp1/accept'] = { sessionId: 'new1' };
  server.routes['POST /api/session-proposals/sp1/discard'] = {};
  server.routes['GET /api/sessions/*'] = () => ({ summary: summaryOf({ id: 'new1' }), items: [], seq: 1 });
  await draw();
  const open = async (name: string) => {
    await act(async () => { (rowOf(name) as HTMLButtonElement).click(); });
    for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
    return box.querySelector('.bt-turn-detail')!;
  };
  // A session it proposes: its sentence, why, its first message, and Lanzar · Ver en su chat · Descartar.
  let card = await open('pruebas');
  assert.ok(text(card).includes(tr()('sessionProposal.turnPhrase', { name: 'pruebas' })));
  assert.match(text(card), /Escribe las pruebas/, 'what it will be asked');
  assert.deepEqual([...card.querySelectorAll('.bt-turn-actions button')].map((b) => text(b)), [tr()('sessionProposal.launch'), tr()('sessionProposal.seeInChat'), tr()('sessionProposal.discard')]);
  assert.ok(button(card, tr()('sessionProposal.launch')).classList.contains('ds-btn--ai'), '«Lanzar» starts a session: the AI rule, accent + ✦');
  server.calls.length = 0;
  await act(async () => { button(card, tr()('sessionProposal.discard')).click(); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/session-proposals/sp1/discard').length, 1, 'discarded from the card');
  await draw();
  card = await open('pruebas');
  await act(async () => { button(card, tr()('sessionProposal.launch')).click(); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/session-proposals/sp1/accept').length, 1, 'launched from the card');
  assert.match(location.hash, /#\/session\/new1/, 'and the new session opens');
  // A routine it proposes: Ver la propuesta · Descartar, the discard of its kind.
  await draw();
  card = await open('Informe diario');
  server.calls.length = 0;
  await act(async () => { button(card, tr()('sessionProposal.discard')).click(); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/routines/proposals/rp1/discard').length, 1);
  // A skill: the Library's discard.
  await draw();
  card = await open('/battuta:resumen');
  await act(async () => { button(card, tr()('sessionProposal.discard')).click(); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/library/proposals/kp1/discard').length, 1);
  await act(async () => { render(null, box); });
  for (const r of ['GET /api/projects/p1/placement', 'POST /api/session-proposals/sp1/accept', 'POST /api/session-proposals/sp1/discard', 'GET /api/sessions/*']) delete server.routes[r];
});

test('«Descartar» on the proposal in its chat answers it', async () => {
  world();
  libraryView.value = { layers: [], proposals: [skillP], bridge: {} as never };
  server.routes['GET /api/sessions/coord'] = () => ({ summary: sessions.value[0], items: [], seq: 1 });
  location.hash = '#/session/coord';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  await act(async () => { render(null, box); });
  await act(async () => { render(h(SessionsWorkspace, {}), box); });
  for (let i = 0; i < 6; i++) await act(async () => { await settle(); });
  const discard = (id: string, label: string) =>
    [...box.querySelectorAll<HTMLButtonElement>(`[data-proposal-id="${id}"] button`)].find((b) => text(b) === label)!;
  server.calls.length = 0;
  await act(async () => { discard('rp1', tr()('routines.proposal.discard')).click(); });
  await act(async () => { discard('kp1', tr()('library.proposal.discard')).click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/routines/proposals/rp1/discard').length, 1);
  assert.equal(server.to('POST /api/library/proposals/kp1/discard').length, 1);
  await act(async () => { render(null, box); });
});

test('only the modules that are on: a recipe needs Recetas, a skill the Library, a routine Rutinas', async () => {
  world('idle', ['library']);
  await draw();
  assert.deepEqual(['Informe diario', 'pruebas', '/battuta:resumen', 'Revisar un contrato'].map((n) => !!rowOf(n)), [false, true, true, false]);
  assert.equal(counts.value.yourTurn, 2);
  world('idle', []);
  await draw();
  assert.equal(waitingRows().length, 1, 'a session proposal needs no module');
  assert.equal(counts.value.yourTurn, 1);
});

test('the skill and recipe proposals are read at start, without opening the Library', async () => {
  libraryProposals.value = null;
  server.routes['GET /api/library/proposals'] = { proposals: [skillP] };
  await loadLibraryProposals();
  assert.deepEqual((libraryProposals.value as SkillProposalView[] | null)?.map((p) => p.id), ['kp1']);
  // The Library off: none, and nothing breaks.
  server.routes['GET /api/library/proposals'] = () => failure(404, 'module_disabled', { module: 'library' });
  await loadLibraryProposals();
  assert.deepEqual(libraryProposals.value, []);
});

test('a session that ended its turn unseen: «Terminó» in «Para ver», and its proposal still in «Te esperan»', async () => {
  world('idle');
  sessions.value = [summaryOf({ id: 'coord', name: 'Coordina', projectPath: '/w/demo', cwd: '/w/demo', state: 'idle', unseen: true, lastTurnOk: true, lastTurnAt: NOW - 5_000, updatedAt: NOW - 5_000, lastText: 'Te he propuesto una rutina.' })];
  await draw();
  assert.ok(rowOf('Informe diario'), 'the proposal waits');
  const see = [...(box.querySelector(`[aria-label="${tr()('yourTurn.blockSee')}"]`)?.querySelectorAll('.ds-row') ?? [])];
  assert.ok(see.some((c) => text(c).includes('Coordina')), 'and its finished turn is to see');
});

test('«Ver la propuesta» before the chat is read: the anchor waits for it, then the card gets the focus', async () => {
  world();
  const view = document.createElement('div');
  document.body.append(view);
  chatAnchor.value = { sessionId: 'coord', itemId: 'rp1' };
  const card = { kind: 'proposal', id: 'rp1', routine: routineP.draft, status: 'waiting' } as const;
  const chat = (items: unknown[], loading: boolean) => h(ChatView, { items: items as never, loading, cwd: '/w/demo', sessionId: 'coord', asks: [] });
  await act(async () => { render(chat([], true), view); });
  await act(async () => { await settle(); });
  assert.deepEqual(chatAnchor.value, { sessionId: 'coord', itemId: 'rp1' }, 'not spent on an empty chat');
  await act(async () => { render(chat([{ kind: 'user', id: 'u1', text: 'hazlo', origin: 'human', pending: false }, card], false), view); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(chatAnchor.value, null, 'reached');
  assert.equal((document.activeElement as HTMLElement | null)?.closest('[data-proposal-id]')?.getAttribute('data-proposal-id'), 'rp1', 'its card has the focus');
  await act(async () => { render(null, view); });
  view.remove();
});

test('each Library change reads the proposals again; one during a read reads once more after it; a failed read keeps them', async () => {
  libraryProposals.value = [skillP];
  const slow = later<unknown>();
  let reads = 0;
  server.routes['GET /api/library/proposals'] = async () => { reads++; if (reads === 1) await slow.promise; return { proposals: reads === 1 ? [skillP] : [] }; };
  libraryTick.value++;
  await act(async () => { await settle(); });
  // A discard lands while the first read is on its way: that read may not have it.
  libraryTick.value++;
  slow.resolve(null);
  for (let i = 0; i < 5; i++) await act(async () => { await settle(); });
  assert.equal(reads, 2, 'read once more');
  assert.deepEqual(libraryProposals.value, []);
  libraryProposals.value = [skillP];
  server.routes['GET /api/library/proposals'] = () => failure(500, 'boom');
  await loadLibraryProposals();
  assert.deepEqual(libraryProposals.value?.map((p) => p.id), ['kp1'], 'a failed read keeps them');
});

test('«Te esperan» discards the proposals that no longer apply in one click, and only those', async () => {
  world('idle');
  const existing = {
    id: 'r1', name: 'Informe diario', projectPath: '/w/demo', kind: 'ai' as const, prompt: 'Resume el día', schedule: '0 9 * * *',
    missed: 'once' as const, notify: 'files' as const, paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [],
  };
  const applied: SkillProposalView = { ...skillP, draft: { name: 'resumen', description: 'Resume', instructions: '# R', replaces: true, before: { description: 'Resume', instructions: '# R' } } };
  routinesView.value = { ...routinesView.value, routines: [existing], proposals: [routineP] };
  libraryProposals.value = [applied, recipeP];
  await draw();
  // The routine is already there and the skill is already saved: both obsolete; the new recipe waits.
  const discard = button(box, 'Descartar las propuestas que ya no valen (2)');
  assert.ok(discard, 'the one-click discard, with its number');
  assert.match(text(rowOf('Informe diario')!), /Ya tienes una rutina con ese nombre: ábrela para compararla/);
  server.calls.length = 0;
  await act(async () => { discard.click(); });
  // Waited for outside act(), which holds the page's renders: the focus goes after the lists are read
  // again, and inside act() it could land on a row the held render then removes, as never in a browser.
  const focused = await until(() => { const a = document.activeElement as HTMLElement | null; return !!a && (a.hasAttribute('data-turn-key') || a.getAttribute('data-turn-group') === 'waiting' || a.classList.contains('ds-col-title')) && a; }, 'the first row or the group heading takes the focus');
  assert.notEqual(focused.getAttribute('data-turn-key'), 'proposal-routine-rp1', 'never the row just discarded');
  assert.equal(server.to('POST /api/routines/proposals/rp1/discard').length, 1);
  assert.equal(server.to('POST /api/library/proposals/kp1/discard').length, 1);
  assert.equal(server.to('POST /api/library/proposals/kr1/discard').length, 0, 'the new recipe still waits for a yes');
});

test('a routine you already have says so and opens it to compare: by its name, or by doing the same', async () => {
  world('idle');
  const existing = {
    id: 'r9', name: 'Informe diario', projectPath: '/w/demo', kind: 'ai' as const, prompt: 'Resume el día', schedule: '0 9 * * *',
    missed: 'once' as const, notify: 'files' as const, paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [],
  };
  routinesView.value = { ...routinesView.value, routines: [existing], proposals: [routineP] };
  libraryProposals.value = [];
  await draw();
  const sameName = 'Ya tienes una rutina con ese nombre: ábrela para compararla';
  assert.match(text(rowOf('Informe diario')!), new RegExp(sameName));
  assert.doesNotMatch(text(rowOf('Informe diario')!), /Ya existe/);
  await act(async () => { (rowOf('Informe diario') as HTMLButtonElement).click(); });
  for (let i = 0; i < 2; i++) await act(async () => { await settle(); });
  const card = box.querySelector('.bt-turn-detail')!;
  assert.match(text(card), new RegExp(sameName));
  await act(async () => { button(card, 'Abrir la rutina').click(); });
  assert.match(location.hash, /#\/routines\/r-r9/, 'the routine it already has, to compare');
  // Another name, the same work at the same hour: it says that instead.
  routinesView.value = { ...routinesView.value, routines: [{ ...existing, name: 'Resumen de la mañana' }], proposals: [routineP] };
  await draw();
  assert.match(text(rowOf('Informe diario')!), /Ya tienes una rutina que hace lo mismo: ábrela para compararla/);
});
