import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, text, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Usar mi cuenta de GitHub» on the page: shown only with gh signed in; it fills what the person then
 * saves (never saves by itself); the no-identity notice says it in words and offers it, or, without
 * gh, where to set the author. Made-up data, a fake server.
 */
const AUTHOR = { name: 'ana', email: '42+ana@users.noreply.github.com' };
const server = fakeServer({ ...EMPTY_STATE_ROUTES, 'GET /api/git-author/github': { author: AUTHOR } });
const { appState, t } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { ApiError } = await import('../web/src/api.ts');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GithubAuthorButton, notifyGitFailed, authorCommand } = await import('../web/src/components/GithubAuthor.tsx');
const tr = () => t.value;
const gh = (ok: boolean) => ({ id: 'gh', ok, required: false, version: '2.0', detail: ok ? 'signed-in' : 'signed-out' });
const box = document.createElement('div');
document.body.append(box);

afterEach(async () => { await act(async () => { render(null, box); }); server.calls.length = 0; toast.value = null; });

test('signed out of gh: no button; signed in: the button fills with the GitHub user and its noreply address, and saves nothing', async () => {
  const got: unknown[] = [];
  appState.value = stateOf({ lang: 'es', checks: [gh(false)] as never });
  await act(async () => { render(h(GithubAuthorButton, { onAuthor: (a) => got.push(a) }), box); });
  assert.equal(box.querySelector('button'), null);
  appState.value = stateOf({ lang: 'es', checks: [gh(true)] as never });
  await act(async () => { render(h(GithubAuthorButton, { onAuthor: (a) => got.push(a) }), box); });
  const b = box.querySelector('button')!;
  assert.equal(text(b), tr()('git.github.use'));
  assert.match(b.getAttribute('data-tip') ?? '', /users\.noreply\.github\.com/, 'it says which address and why');
  await act(async () => { b.click(); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
  assert.deepEqual(got, [AUTHOR]);
  assert.deepEqual(server.calls.map((c) => `${c.method} ${c.path}`).filter((c) => !c.includes('/api/state')), ['GET /api/git-author/github'], 'only asked, nothing written');
  assert.equal(authorCommand(AUTHOR), 'git config --global user.name "ana"; git config --global user.email "42+ana@users.noreply.github.com"');
});

test('the no-identity notice: in words, with «Usar mi cuenta de GitHub» when gh is signed in, else where to set the author', async () => {
  appState.value = stateOf({ lang: 'es', checks: [gh(true)] as never });
  notifyGitFailed(new ApiError(409, 'no-identity'));
  assert.equal(toast.value?.text, tr()('git.noIdentity'));
  assert.deepEqual(toast.value?.actions?.map((a) => a.label), [tr()('git.github.use')]);
  await act(async () => { await toast.value!.actions![0]!.run(); });
  assert.equal(location.hash, '#/status/github-author', 'Estado, with the proposal typed in its terminal');
  appState.value = stateOf({ lang: 'es', checks: [gh(false)] as never });
  notifyGitFailed(new ApiError(409, 'no-identity'));
  assert.deepEqual(toast.value?.actions?.map((a) => a.label), [tr()('status.actSetAuthor')]);
  // On a server, Ajustes › Servidor holds the author.
  appState.value = stateOf({ lang: 'es', checks: [gh(true)] as never, capabilities: { openLocal: false, server: true } as never });
  notifyGitFailed(new ApiError(409, 'no-identity'));
  await act(async () => { await toast.value!.actions![0]!.run(); });
  assert.equal(location.hash, '#/settings/server');
  // Any other failure keeps its own words.
  notifyGitFailed(new ApiError(409, 'repo-untrusted'));
  assert.equal(toast.value?.text, tr()('git.trust.refused'));
});

test('Office: with no author, Estado has no line for it: the notice gives the command, in plain words', async () => {
  appState.value = stateOf({ lang: 'es', checks: [gh(false)] as never, modules: { profile: 'office', start: 'office', on: ['sessions', 'files', 'settings'], ask: false } as never });
  notifyGitFailed(new ApiError(409, 'no-identity'));
  assert.equal(toast.value?.text, tr()('git.noIdentityOffice'));
  assert.doesNotMatch(toast.value!.text, /\bgit\b|commit/i);
  let copied = '';
  Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (x: string) => { copied = x; } } });
  assert.deepEqual(toast.value?.actions?.map((a) => a.label), [tr()('status.actCopyCommand')]);
  await act(async () => { await toast.value!.actions![0]!.run(); });
  assert.equal(copied, tr()('status.gitAuthorCommand'));
});
