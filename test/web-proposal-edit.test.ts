import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { failure, fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProposalView } from '../src/shared/api.ts';

/**
 * A routine proposal's card (spec 6): its name, when it runs and what an AI one says, changed by
 * the person before «Crear» or «Probar ahora una vez». What changed is marked and sent; the rest
 * is the proposal's. «Crear» waits while something is being changed. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({
  ...EMPTY_STATE_ROUTES,
  'POST /api/routines/proposals/rp1/accept': { id: 'r-new' },
  'POST /api/routines/proposals/rp1/try': { sessionId: 'coord', trialId: 't1' },
  'GET /api/routines/preview': { valid: true, next: [new Date(2030, 0, 3, 9, 0).getTime()] },
});
const { appState, t } = await import('../web/src/store.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
const { sessions } = await import('../web/src/sessions.ts');
const { confirmState } = await import('../web/src/confirm.ts');
const tr = () => t.value;
// The session that proposed it: a normal one, with «Automatizar».
sessions.value = [summaryOf({ id: 'coord', origin: 'battuta' })];
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

const ai = (): ProposalView => ({ id: 'rp1', sessionId: 'coord', projectPath: '/w/demo', createdAt: 1, first: null, draft: { name: 'informe', kind: 'ai', schedule: '0 9 * * *', prompt: 'haz el informe' } as ProposalView['draft'] });
const script = (): ProposalView => ({ id: 'rp1', sessionId: 'coord', projectPath: '/w/demo', createdAt: 1, first: null, draft: { name: 'copia', kind: 'script', schedule: '0 2 * * *', command: ['true'], tested: 'ok' } as ProposalView['draft'] });
async function show(p: ProposalView) {
  routinesView.value = { routines: [], scheduled: [], proposals: [p], attention: [], later: [] } as never;
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'rp1', routine: p.draft, status: 'waiting' }, sessionId: 'coord' }), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label || b.getAttribute('aria-label') === label);
async function click(el: Element | undefined | null) { assert.ok(el, 'the control is there'); await act(async () => { (el as HTMLElement).click(); }); await act(async () => { await settle(); }); }
async function type(el: Element | null, value: string) {
  assert.ok(el);
  await act(async () => { (el as HTMLInputElement).value = value; el.dispatchEvent(new Event('input', { bubbles: true })); });
  await act(async () => { await settle(); });
}
const body = (path: string) => server.to(`POST ${path}`).at(-1)!.body as Record<string, unknown>;

afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

test('untouched, «Crear» sends no name, schedule or text: the proposal\'s go', async () => {
  await show(ai());
  await click(button(tr()('routines.proposal.create')));
  const b = body('/api/routines/proposals/rp1/accept');
  assert.equal(b.name, undefined);
  assert.equal(b.schedule, undefined);
  assert.equal(b.prompt, undefined);
});

test('when it runs, changed with the picker: marked, and «Crear» waits until «Listo»', async () => {
  await show(ai());
  await click(button(tr()('routines.proposal.changeWhen')));
  assert.equal(button(tr()('routines.proposal.create'))!.disabled, true, 'waits while it is being changed');
  await click([...box.querySelectorAll('[role="radio"]')].find((b) => text(b) === tr()('routines.picker.mode.days')));
  await click(box.querySelector('input[type="checkbox"][aria-label="jueves"]'));
  await click(button(tr()('routines.proposal.done')));
  assert.match(text(box), /Cada lunes y jueves a las 09:00/);
  assert.match(text(box), new RegExp(tr()('routines.proposal.yours')));
  await click(button(tr()('routines.proposal.create')));
  assert.equal(body('/api/routines/proposals/rp1/accept').schedule, '0 9 * * 1,4');
});

test('what it does and its name, changed: «Probar ahora una vez» and «Crear» send them; Escape leaves the text as it was', async () => {
  await show(ai());
  await click(button(tr()('routines.proposal.changeWhat')));
  await type(box.querySelector('textarea.proposal-prompt'), 'haz el informe de la semana');
  await click(button(tr()('routines.proposal.done')));
  await click(button(tr()('routines.proposal.changeName')));
  await type(box.querySelector('input.proposal-name-input'), 'informe semanal');
  await click(button(tr()('routines.proposal.done')));
  await click(button(tr()('routines.proposal.try')));
  assert.deepEqual([body('/api/routines/proposals/rp1/try').prompt, body('/api/routines/proposals/rp1/try').name], ['haz el informe de la semana', 'informe semanal']);
  await click(button(tr()('routines.proposal.create')));
  assert.deepEqual([body('/api/routines/proposals/rp1/accept').prompt, body('/api/routines/proposals/rp1/accept').name], ['haz el informe de la semana', 'informe semanal']);
  // Escape while typing: back to what it said.
  await show(ai());
  await click(button(tr()('routines.proposal.changeWhat')));
  const area = box.querySelector('textarea.proposal-prompt')!;
  await type(area, 'otro');
  await act(async () => { area.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })); });
  await act(async () => { await settle(); });
  assert.match(text(box), /haz el informe/);
  await click(button(tr()('routines.proposal.create')));
  assert.equal(body('/api/routines/proposals/rp1/accept').prompt, undefined);
});

test('«Probar ahora una vez» with another draft open asks first; «Cancelar» sends nothing else, «sí» replaces it', async () => {
  // Asked without `replace` it is always refused; with it, it goes.
  server.routes['POST /api/routines/proposals/rp1/try'] = (c: { body: unknown }) => ((c.body as { replace?: boolean }).replace ? { sessionId: 'coord', trialId: 't1' } : failure(409, 'draft-open', { mine: 'lo mío', theirs: 'informe' }));
  await show(ai());
  await click(button(tr()('routines.proposal.try')));
  assert.equal(confirmState.value?.title, tr()('builder.automate.replaceTitle'));
  assert.match(String(confirmState.value?.body), /lo mío/);
  assert.match(String(confirmState.value?.body), /informe/);
  await act(async () => { const c = confirmState.value!; confirmState.value = null; c.onNo?.(); });
  await act(async () => { await settle(); });
  assert.equal(server.to('POST /api/routines/proposals/rp1/try').length, 1, 'asked once; the proposal keeps waiting');
  await click(button(tr()('routines.proposal.try')));
  await act(async () => { const c = confirmState.value!; confirmState.value = null; await c.onYes(); });
  await act(async () => { await settle(); });
  assert.equal(body('/api/routines/proposals/rp1/try').replace, true);
  server.routes['POST /api/routines/proposals/rp1/try'] = { sessionId: 'coord', trialId: 't1' };
});

test('a session without «Automatizar» is not offered a trial: the card says where to try it', async () => {
  // Brought in from outside: no «Automatizar».
  sessions.value = [summaryOf({ id: 'coord', origin: 'adopted' })];
  try {
    await show(ai());
    assert.equal(button(tr()('routines.proposal.try')), undefined);
    assert.match(text(box), new RegExp(tr()('routines.proposal.tryInRoutines').slice(0, 30)));
  } finally { sessions.value = [summaryOf({ id: 'coord', origin: 'battuta' })]; }
});

test('a card drawn before the routines are read does not say «Ya no está pendiente»: it reads them and comes alive', async () => {
  const { routinesLoaded } = await import('../web/src/routines.ts');
  routinesLoaded.value = false;
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [] } as never;
  server.routes['GET /api/routines'] = { routines: [], scheduled: [], proposals: [ai()], attention: [] };
  await act(async () => { render(null, box); });
  await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'rp1', routine: ai().draft, status: 'waiting' }, sessionId: 'coord' }), box); });
  assert.doesNotMatch(text(box), new RegExp(tr()('routines.proposal.gone')), 'not «gone» while it is not known');
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.equal(server.to('GET /api/routines').length >= 1, true, 'it reads them');
  assert.ok(button(tr()('routines.proposal.create')), 'and the card is live');
  delete server.routes['GET /api/routines'];
});

test('a script\'s command is not changed on the card; its schedule is', async () => {
  await show(script());
  assert.equal(button(tr()('routines.proposal.changeWhat')), undefined);
  assert.ok(button(tr()('routines.proposal.changeWhen')));
});

test('«Cancelar» after an edit confirmed with «Listo» keeps that edit; one thing at a time; the focus goes back to «Cambiar»', async () => {
  await show(ai());
  await click(button(tr()('routines.proposal.changeWhat')));
  // While the text is open the other «Cambiar» wait, and «Crear» says why it waits.
  assert.equal(button(tr()('routines.proposal.changeName'))!.disabled, true);
  assert.match(text(box), new RegExp(tr()('routines.proposal.finishEdit').slice(0, 20)));
  await type(box.querySelector('textarea.proposal-prompt'), 'texto confirmado');
  await click(button(tr()('routines.proposal.done')));
  await act(() => new Promise((r) => setTimeout(r, 0)));
  assert.equal(document.activeElement, button(tr()('routines.proposal.changeWhat')));
  await click(button(tr()('routines.proposal.changeWhat')));
  await type(box.querySelector('textarea.proposal-prompt'), 'a medias');
  await click(button(tr()('routines.editForm.cancel')));
  assert.match(text(box), /texto confirmado/);
  assert.match(text(box), new RegExp(tr()('routines.proposal.yours')));
  await click(button(tr()('routines.proposal.create')));
  assert.equal(body('/api/routines/proposals/rp1/accept').prompt, 'texto confirmado');
});

test('a blank name is not taken, with Enter or «Listo»; «Cancelar» leaves the name as it was', async () => {
  await show(ai());
  await click(button(tr()('routines.proposal.changeName')));
  const input = box.querySelector<HTMLInputElement>('input.proposal-name-input')!;
  await type(input, '   ');
  assert.equal(button(tr()('routines.proposal.done'))!.disabled, true);
  await act(async () => { input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })); });
  await act(async () => { await settle(); });
  assert.ok(box.querySelector('input.proposal-name-input'), 'still open');
  await click(button(tr()('routines.editForm.cancel')));
  assert.match(text(box.querySelector('.proposal-name')), /^informe/);
  await click(button(tr()('routines.proposal.create')));
  assert.equal(body('/api/routines/proposals/rp1/accept').name, undefined);
});
