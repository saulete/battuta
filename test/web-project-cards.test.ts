import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, summaryOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { DeliverableRow, ProjectView } from '../src/shared/api.ts';

/**
 * The project's session cards: an answer hangs under its coordinator and does not
 * repeat «responde a …» (the indent says it), the coordinator counts how many answer, and what a
 * session left to look at shows as a chip, as in the mockup. Drawn in jsdom; made-up sessions only.
 */
mock.timers.enable({ apis: ['setInterval'] });
const at = Date.now();
const deliverable: DeliverableRow = {
  id: 'd1', marked: true, path: '/w/p/out/informe.pdf', rel: 'out/informe.pdf', kind: 'pdf', at,
  caption: 'El informe del trimestre', origin: 'session', sessionId: 'coord', sessionName: 'coordina', handedOut: null,
  routineId: null, routineName: null, projectPath: '/w/p', exists: true, kept: false, notKept: null, state: null,
  open: { kind: 'project', id: 'p1', path: '/w/p/out/informe.pdf' },
};
fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/deliverables': { delivered: [deliverable], suggested: [], projects: ['/w/p'] } });

const { appState, t, route, routeId, tab, routeRest } = await import('../web/src/store.ts');
const { sessions, projects } = await import('../web/src/sessions.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { ProjectHome } = await import('../web/src/screens/ProjectHome.tsx');
appState.value = stateOf({ lang: 'es' });
const tr = t.value;
const box = document.createElement('div');
document.body.append(box);
async function flush() { for (let i = 0; i < 6; i++) await act(async () => { await settle(); }); }

test('a session under its coordinator does not repeat it; the coordinator counts its answers and shows its chip', async () => {
  const now = Date.now();
  const project: ProjectView = { id: 'p1', path: '/w/p', name: 'tienda', exists: true, hidden: false, starred: true, worktrees: [], transcripts: 3, lastActivity: now };
  projects.value = [project];
  sessions.value = [
    summaryOf({ id: 'coord', name: 'coordina', projectPath: '/w/p', status: 'open', updatedAt: now }),
    summaryOf({ id: 'kid', name: 'ayuda', projectPath: '/w/p', status: 'open', parentId: 'coord', updatedAt: now }),
  ];
  route.value = 'project';
  routeId.value = 'p1';
  tab.value = 'chat';
  routeRest.value = '';
  await act(async () => { render(h(ProjectHome, {}), box); });
  await flush();
  const cards = [...box.querySelectorAll<HTMLElement>('.bt-project-session-btn')];
  assert.equal(cards.length, 2, 'the coordinator and the one answering it');
  const root = cards.find((c) => c.classList.contains('is-root'))!;
  const kid = cards.find((c) => !c.classList.contains('is-root'))!;
  assert.equal(text(root.querySelector('.bt-project-session-name')), 'coordina', 'the coordinator is the root card');
  assert.equal(text(kid.querySelector('.bt-project-session-name')), 'ayuda', 'the answer is not');
  assert.match(text(root), new RegExp(tr('rail.respondingOne')), 'the coordinator says how many answer');
  assert.doesNotMatch(text(kid), new RegExp(tr('session.childOfShort', { name: 'coordina' })), 'the indent already says it');
  assert.match(text(root.querySelector('.ds-badge')), new RegExp(tr('context.deliverableOne', { n: 1 })), 'what it left to look at is a chip');
});
