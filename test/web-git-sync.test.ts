import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Traer», «Actualizar» and «Subir» that fail for a usual reason: the page says it in words (never
 * git's lines, which stay in the answer for «Detalle»), and when the remote is ahead or both sides have
 * their own commits it offers a session to merge them. Made-up answers.
 */
fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { ApiError } = await import('../web/src/api.ts');
const { notifyGitFailed } = await import('../web/src/components/GithubAuthor.tsx');
const tr = () => t.value;
appState.value = stateOf({ lang: 'es' });
/** As the page's request makes it: git's lines as the message, the code in the body. */
const failed = (error: string) => new ApiError(409, 'hint: Updates were rejected because the remote contains work', { error, detail: 'hint: …' });

afterEach(() => { toast.value = null; });

test('the remote ahead, in a session: in words, with «Pedir a … que lo junte»', async () => {
  let asked = 0;
  notifyGitFailed(failed('remote-ahead'), { askSession: { name: 'Arreglar login', ask: () => { asked++; } } });
  assert.equal(toast.value?.text, tr()('git.sync.remoteAhead'));
  assert.doesNotMatch(toast.value!.text, /hint/, 'never git\'s lines');
  assert.deepEqual(toast.value?.actions?.map((a) => a.label), [tr()('git.sync.askMerge', { name: 'Arreglar login' })]);
  await toast.value!.actions![0]!.run();
  assert.equal(asked, 1);
});

test('both sides with their own commits, in a project: a new session for it', async () => {
  let opened = 0;
  notifyGitFailed(failed('diverged'), { newSession: () => { opened++; } });
  assert.equal(toast.value?.text, tr()('git.sync.diverged'));
  assert.deepEqual(toast.value?.actions?.map((a) => a.label), [tr()('git.newSessionForThis')]);
  await toast.value!.actions![0]!.run();
  assert.equal(opened, 1);
});

test('the other usual reasons: in words, without a way that would not help', () => {
  for (const [code, key] of [['auth', 'git.sync.auth'], ['offline', 'git.sync.offline'], ['local-changes', 'git.sync.localChanges'], ['no-upstream', 'git.sync.noUpstream'], ['protected', 'git.sync.protected']] as const) {
    notifyGitFailed(failed(code), { askSession: { name: 'x', ask: () => {} } });
    assert.equal(toast.value?.text, tr()(key), code);
    assert.equal(toast.value?.actions, undefined, code);
  }
  // Anything else: git's own words, as before.
  notifyGitFailed(new ApiError(409, 'fatal: something else', { error: 'git', detail: 'fatal: something else' }));
  assert.equal(toast.value?.text, tr()('git.failed', { detail: 'fatal: something else' }));
});
