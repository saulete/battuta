import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';
import type { RepoTrustPendingView } from '../src/shared/api.ts';

/**
 * Repository trust in Te toca: routines that run in a worktree of a repository its person does not trust
 * yet are named before their hour; their row opens the detail with what it brings folded and
 * «Confiar en este repositorio»; after the yes the row and its detail go. Drawn in jsdom against a
 * fake server; made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const pending: RepoTrustPendingView = { projectPath: '/w/demo', routines: [{ id: 'r1', name: 'Informe diario' }, { id: 'r2', name: 'Copia' }], trusted: false, fingerprint: 'd'.repeat(64), items: [{ kind: 'hook', name: 'post-checkout' }] };
let answers: RepoTrustPendingView[] = [pending];
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/routines/repo-trust': () => answers, 'POST /api/routines/repo-trust': () => { answers = []; return undefined; } });
const { appState, t } = await import('../web/src/store.ts');
const { projects } = await import('../web/src/sessions.ts');
const { routinesView, repoTrustPending } = await import('../web/src/routines.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { InboxWorkspace } = await import('../web/src/inbox/index.ts');
const tr = () => t.value;
const box = document.createElement('div');
document.body.append(box);

test('worktree routines of an untrusted repository are named in Te toca, and go after «Confiar en este repositorio»', async () => {
  location.hash = '#/your-turn';
  window.dispatchEvent(new HashChangeEvent('hashchange'));
  appState.value = stateOf({ lang: 'es' });
  projects.value = [{ id: 'p1', path: '/w/demo', name: 'demo' } as (typeof projects.value)[number]];
  routinesView.value = { routines: [], scheduled: [], proposals: [], attention: [], later: [] };
  repoTrustPending.value = [pending];
  await act(async () => { render(h(InboxWorkspace, {}), box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const row = [...box.querySelectorAll<HTMLButtonElement>('.bt-inbox-turn .ds-row')].find((b) =>
    text(b).includes('Informe diario, Copia'),
  )!;
  assert.ok(row, 'the routines named in its row');
  assert.match(text(row), /demo/);
  await act(async () => { row.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  const detail = box.querySelector('.bt-turn-detail')!;
  const phrase = tr()('routines.repoTrust.title', { names: '«Informe diario», «Copia»' });
  assert.ok(text(detail).includes(phrase), 'the routines named');
  assert.match(text(detail), /post-checkout/, 'what it brings, in the folded detail');
  const yes = [...detail.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === tr()('git.trust.yes'));
  assert.ok(yes);
  await act(async () => { yes!.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/routines/repo-trust').at(-1)!.body, { projectPath: '/w/demo', fingerprint: 'd'.repeat(64) });
  assert.equal(text(box).includes(phrase), false, 'gone after the yes');
  assert.equal(box.querySelector('.bt-inbox-turn .ds-row'), null, 'and its row left the list');
  await act(async () => { render(null, box); });
});
