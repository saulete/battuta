import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, stateOf, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * «Subir» after «Juntar con main» is the panel's own push: at once, or, with a trusted repository's
 * pre-push hook, in the background, said when it starts and when it ends (never an earlier push's end).
 * Made-up answers, a fake server.
 */
mock.timers.enable({ apis: ['setTimeout'] });
const REPO = '/w/web';
const server = fakeServer({ ...EMPTY_STATE_ROUTES });
const { appState, t } = await import('../web/src/store.ts');
const { toast } = await import('../web/src/toast.ts');
const { pushAfterMerge } = await import('../web/src/components/MergeAction.tsx');
const tr = () => t.value;
appState.value = stateOf({ lang: 'es' });
const w = { repo: REPO, path: `${REPO}/.claude/worktrees/x`, branch: 'worktree-x' } as never;
const later = async (ms: number) => { mock.timers.tick(ms); for (let i = 0; i < 3; i++) await settle(); };

afterEach(() => { toast.value = null; server.calls.length = 0; });

test('at once: «Subido»', async () => {
  server.routes['POST /api/worktrees/push'] = { ok: true };
  await pushAfterMerge(w);
  assert.equal(toast.value?.text, tr()('worktree.pushedToast'));
});

test('with the repository\'s check: said when it starts, watched, and said when it ends', async () => {
  const since = Date.now();
  server.routes['POST /api/worktrees/push'] = { started: true, since };
  // An earlier push's end, still kept: never taken for this one.
  server.routes['GET /api/worktrees/push-status'] = { push: { state: 'done', ok: true, at: since - 60_000 } };
  await pushAfterMerge(w);
  assert.equal(toast.value?.text, tr()('git.pushing.started'));
  await later(2000);
  assert.equal(toast.value?.text, tr()('git.pushing.started'), 'not the earlier end');
  server.routes['GET /api/worktrees/push-status'] = { push: { state: 'running', since } };
  await later(5000);
  server.routes['GET /api/worktrees/push-status'] = { push: { state: 'done', ok: false, error: 'hook-refused', detail: '3 tests failed', at: since + 1 } };
  await later(5000);
  assert.equal(toast.value?.text, tr()('git.pushing.hookRefused', { detail: '3 tests failed' }));
  const looks = server.calls.filter((c) => c.path === '/api/worktrees/push-status').length;
  await later(20_000);
  assert.equal(server.calls.filter((c) => c.path === '/api/worktrees/push-status').length, looks, 'no more looks once it ended');
});
