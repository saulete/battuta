import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProposalView, RoutineView, SkillProposalView } from '../src/shared/api.ts';

/**
 * A proposal nobody has to answer any more says, as Te toca, «Ya tienes una con ese nombre» (or «…que hace lo mismo») or «Ya aplicada», with
 * «Descartar» as the main action and «Crear igualmente» (or «Guardar igualmente») apart; a change
 * applied in part says only what is missing. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/deliverables': { delivered: [], suggested: [], projects: [] } });
const { appState, t } = await import('../web/src/store.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { libraryView } = await import('../web/src/library.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
const { SkillProposalCard } = await import('../web/src/components/SkillProposalCard.tsx');
const tr = t.value;

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };

const routine = (x: Partial<RoutineView> = {}): RoutineView => ({
  id: 'r1', name: 'Informe diario', projectPath: '/w/demo', kind: 'ai', prompt: 'Resume el día', schedule: '0 9 * * *',
  missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [], ...x,
});
const draft = (x: Partial<ProposalView['draft']> = {}): ProposalView['draft'] => ({ name: 'Informe diario', kind: 'ai', schedule: '0 9 * * *', prompt: 'Resume el día', ...x });
const proposal = (x: Partial<ProposalView> = {}): ProposalView => ({ id: 'p1', sessionId: 'coord', projectPath: '/w/demo', createdAt: 1, draft: draft(), ...x });
const buttons = (root: Element) => [...root.querySelectorAll<HTMLButtonElement>('button')].map((b) => text(b).trim());
const actionLabels = () => [...box.querySelectorAll<HTMLButtonElement>('.actions button')].map((b) => text(b).trim());

function world(p: ProposalView, routines: RoutineView[] = []) {
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['routines', 'library', 'recipes'], ask: false } as never });
  routinesView.value = { routines, scheduled: [], proposals: [p], attention: [] };
  const item = { kind: 'proposal' as const, id: p.id, routine: p.draft, status: 'waiting' as const };
  return item;
}
afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

test('a routine that already exists says so as Te toca does: Descartar first, «Crear igualmente» apart', async () => {
  const p = proposal();
  const item = world(p, [routine()]);
  await act(async () => { render(h(ProposalCard, { item }), box); });
  await flush();
  assert.equal(text(box.querySelector('.ds-badge--amber')), 'Ya tienes una con ese nombre', 'the same as Te toca, in the badge\'s few words');
  assert.doesNotMatch(text(box), /Ya existe/);
  const labels = actionLabels();
  assert.equal(labels[0], tr('routines.proposal.discard'), 'Descartar is the main action');
  assert.ok(labels.includes(tr('routines.proposal.createAnyway')));
  assert.ok(!labels.includes(tr('routines.proposal.create')), 'not «Crear la rutina» as if nothing were there');
  await act(async () => { [...box.querySelectorAll<HTMLButtonElement>('.actions button')].find((b) => text(b).trim() === tr('routines.proposal.discard'))!.click(); });
  await flush();
  assert.equal(server.to('POST /api/routines/proposals/p1/discard').length, 1);
});

test('a routine with another name that does the same says so', async () => {
  const item = world(proposal({ draft: draft({ name: 'Otro nombre' }) }), [routine()]);
  await act(async () => { render(h(ProposalCard, { item }), box); });
  await flush();
  assert.match(text(box), /Ya tienes una que hace lo mismo/);
});

test('a change applied whole says «Ya aplicada»; one applied in part says only what is missing', async () => {
  const applied = proposal({ draft: draft({ replaces: 'r1' }) });
  let item = world(applied, [routine()]);
  await act(async () => { render(h(ProposalCard, { item }), box); });
  await flush();
  assert.match(text(box), /Ya aplicada/);
  assert.equal(actionLabels()[0], tr('routines.proposal.discard'));
  let props = actionLabels();
  assert.ok(props.includes(tr('routines.proposal.applyAnyway')));

  await act(async () => { render(null, box); });
  const partial = proposal({ draft: draft({ replaces: 'r1', schedule: '0 10 * * *' }) });
  item = world(partial, [routine()]);
  await act(async () => { render(h(ProposalCard, { item }), box); });
  await flush();
  assert.match(text(box), /Ya está aplicado en parte/);
  assert.match(text(box), new RegExp(tr('routines.when')));
  assert.ok(actionLabels().includes(tr('routines.proposal.applyMissing')), 'the main action says what it does');
  assert.ok(actionLabels().includes(tr('routines.proposal.discard')), 'discard is still there, as the quiet one');
});

test('a skill or recipe already saved says «Ya aplicada»: Descartar first, «Guardar igualmente» apart', async () => {
  const p: SkillProposalView = { id: 'k1', sessionId: 'coord', createdAt: 1, draft: { name: 'resumen', description: 'Resume', instructions: '# R', replaces: true, before: { description: 'Resume', instructions: '# R' } } };
  appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['library'], ask: false } as never });
  libraryView.value = { layers: [], proposals: [p], bridge: { state: 'ok', claude: { version: '2', min: '1', tooOld: false, usingBundled: false } } };
  const item = { kind: 'skill-proposal' as const, id: p.id, skill: p.draft, status: 'waiting' as const };
  await act(async () => { render(h(SkillProposalCard, { item }), box); });
  await flush();
  assert.match(text(box), /Ya aplicada/);
  assert.equal(actionLabels()[0], tr('library.proposal.discard'));
  assert.ok(actionLabels().includes(tr('library.proposal.saveAnyway')));
  assert.ok(!actionLabels().includes(tr('library.proposal.save')));
});
