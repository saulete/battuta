import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { ProjectView, ProposalView, RoutineView } from '../src/shared/api.ts';

/**
 * A routine that changes project (spec 6) on the page: the session's form offers «Proyecto» for a
 * saved routine and says where it goes; a proposal that moves one says «Pasa al proyecto…» on its
 * card. Made-up data.
 */
fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/deliverables': { delivered: [], suggested: [], projects: [] } });
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { RoutineForm } = await import('../web/src/components/RoutineForm.tsx');
const { ProposalCard } = await import('../web/src/components/ProposalCard.tsx');
const { draftOfAutomation } = await import('../web/src/builder/routine-builder.ts');
const tr = (k: Parameters<typeof t.value>[0], v?: Parameters<typeof t.value>[1]) => t.value(k, v);

const box = document.createElement('div');
document.body.append(box);
const flush = async () => { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); };
const project = (path: string, name: string) => ({ id: name, path, name, exists: true, hidden: false, starred: false, worktrees: [], transcripts: 0, lastActivity: 0 }) as ProjectView;
const routine: RoutineView = { id: 'r1', name: 'informe', projectPath: '/w/a', kind: 'script', command: ['node', '/w/b/x.mjs'], schedule: '0 9 * * *', missed: 'once', notify: 'files', paused: false, createdAt: 1, lastCheck: 1, next: null, runs: [] };

appState.value = stateOf({ lang: 'es', modules: { profile: 'development', start: 'development', on: ['routines'], ask: false } as never });
projects.value = [project('/w/a', 'a'), project('/w/b', 'b')];
afterEach(async () => { await act(async () => { render(null, box); }); });

test('the form of a saved routine offers its project; another one says where it goes and clears the old attachments', async () => {
  const changes: Record<string, unknown>[] = [];
  const draft = { ...draftOfAutomation(null, '/w/a'), name: 'informe', kind: 'script' as const, command: routine.command!, schedule: '0 9 * * *' };
  const draw = async (projectPath: string) => {
    await act(async () => { render(h(RoutineForm, { compact: true, draft: { ...draft, projectPath }, onChange: (c) => changes.push(c), changes: routine, projects: projects.value }), box); });
    await flush();
  };
  await draw('/w/a');
  const field = box.querySelector<HTMLSelectElement>('#rn-project')!;
  assert.ok(field, 'a «Proyecto» field');
  assert.equal(box.querySelector('label[for="rn-project"]')?.textContent?.trim(), tr('routines.settings.project'));
  assert.equal(box.querySelector('#rn-project-help'), null, 'its own project: nothing to say');
  await act(async () => { field.value = '/w/b'; field.dispatchEvent(new Event('change', { bubbles: true })); });
  assert.deepEqual(changes.at(-1), { projectPath: '/w/b', attachments: [] });
  await draw('/w/b');
  assert.equal(text(box.querySelector('#rn-project-help')), tr('routines.proposal.moves', { project: 'b' }));
  await act(async () => { render(h(RoutineForm, { compact: true, draft, onChange: () => {} }), box); });
  assert.equal(box.querySelector('#rn-project'), null, 'a new routine is made in the session\'s project');
});

test('a proposal that moves its routine says «Pasa al proyecto…»; one that names its own project does not', async () => {
  const card = async (projectPath: string | undefined) => {
    const p: ProposalView = { id: 'p1', sessionId: 's1', projectPath: '/w/a', createdAt: 1, draft: { name: 'informe', kind: 'script', schedule: '0 9 * * *', command: routine.command!, replaces: 'r1', ...(projectPath ? { projectPath } : {}) } };
    routinesView.value = { routines: [routine], scheduled: [], proposals: [p], attention: [] };
    await act(async () => { render(h(ProposalCard, { item: { kind: 'proposal', id: 'p1', routine: p.draft, status: 'waiting' } }), box); });
    await flush();
  };
  const moves = tr('routines.proposal.moves', { project: 'b' });
  await card('/w/b');
  assert.ok(text(box).includes(moves), text(box));
  await card('/w/a');
  assert.ok(!text(box).includes(moves));
  await card(undefined);
  assert.ok(!text(box).includes(moves));
});
