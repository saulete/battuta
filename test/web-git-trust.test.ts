import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * Repository trust on the page: the Git panel says, in words anyone follows, that Battuta saves nothing in a
 * repository until its person trusts it, with what it brings folded and «Confiar en este repositorio»;
 * a routine's form says it next to «Dónde» for a worktree. Made-up data.
 */
mock.timers.enable({ apis: ['setInterval'] });
const P = '/api/panel/project/p1';
const untrusted = (over: Record<string, unknown> = {}) => ({ fingerprint: 'f'.repeat(64), items: [{ kind: 'hook', name: 'pre-commit', detail: '.githooks' }], trusted: false, decided: false, ...over });
const status = (r?: unknown) => ({ writable: true, branch: 'main', upstream: null, ahead: 0, behind: 0, files: [], ...(r ? { runners: r } : {}) });
const server = fakeServer({ ...EMPTY_STATE_ROUTES, [`GET ${P}/git/log`]: [], [`GET ${P}/git/branches`]: [{ name: 'main', current: true }], [`POST ${P}/git/trust`]: undefined, 'POST /api/routines/repo-trust': undefined });
const { appState, t } = await import('../web/src/store.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GitPanel } = await import('../web/src/panels/GitPanel.tsx');
const { WorktreeTrustNote } = await import('../web/src/components/RepoTrust.tsx');
const tr = () => t.value;
appState.value = stateOf({ lang: 'es' });
const box = document.createElement('div');
document.body.append(box);

async function draw(node: import('preact').VNode<any>) {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}
const show = async (st: unknown, writable = true) => { server.routes[`GET ${P}/git/status`] = st; await draw(h(GitPanel, { kind: 'project', id: 'p1', writable, roReason: null })); };
const button = (label: string) => [...box.querySelectorAll<HTMLButtonElement>('button')].find((b) => text(b) === label);

afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; });

test('an untrusted repository: the notice says Battuta saves nothing until trusted, with what it brings folded and one yes', async () => {
  await show(status(untrusted()));
  const banner = box.querySelector('.git-trust');
  assert.ok(banner, 'the notice');
  assert.equal(banner!.getAttribute('role'), 'status');
  assert.match(text(banner!), new RegExp(tr()('git.trust.title')));
  assert.doesNotMatch(tr()('git.trust.title'), /hook|filtro/i, 'no jargon where everyone reads');
  assert.match(tr()('git.trust.title'), /no hace commits ni cambia de rama/);
  assert.match(tr()('git.trust.body'), /Traer, actualizar y subir sí funcionan sin confianza/);
  const detail = banner!.querySelector('details');
  assert.equal(detail!.open, false, 'folded');
  assert.match(text(detail!), /pre-commit/);
  await act(async () => { button(tr()('git.trust.yes'))!.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to(`POST ${P}/git/trust`).at(-1)!.body, { fingerprint: 'f'.repeat(64), trust: true });
});

test('a repository that brings nothing says so in the detail; trusted, no notice; not checked, one line and no yes', async () => {
  await show(status(untrusted({ items: [] })));
  assert.match(text(box.querySelector('.git-trust details')!), new RegExp(tr()('git.trust.nothing').slice(0, 20)));
  await show(status({ fingerprint: '', items: [], trusted: true, decided: true }));
  assert.equal(box.querySelector('.git-trust, .git-trust-line'), null);
  await show(status(untrusted({ unchecked: true, items: [] })));
  assert.match(text(box.querySelector('.git-trust-line')!), new RegExp(tr()('git.trust.unchecked').slice(0, 30)));
  assert.equal(button(tr()('git.trust.yes')), undefined);
});

test('a read-only panel shows no notice (nothing is written from it)', async () => {
  await show(status(untrusted()), false);
  assert.equal(box.querySelector('.git-trust, .git-trust-line'), null);
});

test('a routine\'s form, worktree on an untrusted repository: the note next to «Dónde», with the same yes', async () => {
  server.routes['GET /api/routines/repo-trust/state'] = { trusted: false, fingerprint: 'e'.repeat(64), items: [] };
  await draw(h(WorktreeTrustNote, { projectPath: '/w/demo', on: true }));
  assert.match(text(box), new RegExp(tr()('routines.repoTrust.formNote').slice(0, 30)));
  await act(async () => { button(tr()('git.trust.yes'))!.click(); });
  await act(async () => { await settle(); });
  assert.deepEqual(server.to('POST /api/routines/repo-trust').at(-1)!.body, { projectPath: '/w/demo', fingerprint: 'e'.repeat(64) });
  // Trusted, or not a worktree: nothing.
  server.routes['GET /api/routines/repo-trust/state'] = { trusted: true, fingerprint: '', items: [] };
  await draw(h(WorktreeTrustNote, { projectPath: '/w/demo', on: true }));
  assert.equal(text(box).trim(), '');
  await draw(h(WorktreeTrustNote, { projectPath: '/w/demo', on: false }));
  assert.equal(text(box).trim(), '');
});
