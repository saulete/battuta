import { test } from 'node:test';
import assert from 'node:assert/strict';
import { githubSlug, needsPullRequest, createMainProtection } from '../src/system/github-protection.ts';

test('a GitHub remote, in its usual spellings; anything else is not GitHub', () => {
  assert.deepEqual(githubSlug('https://github.com/acme/app.git'), { owner: 'acme', repo: 'app' });
  assert.deepEqual(githubSlug('https://github.com/acme/app'), { owner: 'acme', repo: 'app' });
  assert.deepEqual(githubSlug('git@github.com:acme/my.app.git'), { owner: 'acme', repo: 'my.app' });
  assert.deepEqual(githubSlug('ssh://git@github.com/acme/app.git'), { owner: 'acme', repo: 'app' });
  assert.equal(githubSlug('https://gitlab.com/acme/app.git'), null);
  assert.equal(githubSlug('/tmp/remote.git'), null);
  assert.equal(githubSlug('https://github.com/acme/../app'), null, 'no path tricks reach the API');
});

test('which rules turn a local merge into a push GitHub refuses', () => {
  assert.equal(needsPullRequest({ protected: true, protection: { enabled: false } }, [{ type: 'deletion' }, { type: 'non_fast_forward' }, { type: 'pull_request' }]), true);
  assert.equal(needsPullRequest({ protected: true, protection: { enabled: false } }, [{ type: 'required_status_checks' }]), true);
  assert.equal(needsPullRequest({ protected: true, protection: { enabled: false } }, [{ type: 'deletion' }, { type: 'non_fast_forward' }]), false, 'only no-delete and no-force-push: a merge can still be pushed');
  assert.equal(needsPullRequest({ protected: true, protection: { enabled: true } }, null), true, 'classic branch protection counts');
  assert.equal(needsPullRequest({ protected: false, protection: { enabled: false } }, null), false, 'rules unreadable (private repo on a free plan) and no classic protection');
  assert.equal(needsPullRequest(null, null), false, 'nothing readable: unknown, Battuta keeps «Juntar con main»');
});

test('asked once per repo and branch for ten minutes; no GitHub remote or no gh, no question', async () => {
  const calls: string[] = [];
  let now = 0;
  const check = createMainProtection({
    remoteUrl: async (repo) => (repo === '/r/gh' ? 'git@github.com:acme/app.git' : repo === '/r/local' ? '/tmp/remote.git' : null),
    api: async (path) => {
      calls.push(path);
      return path.endsWith('/rules/branches/main') ? [{ type: 'pull_request' }] : { protected: true, protection: { enabled: false } };
    },
    now: () => now,
  });
  assert.equal(await check('/r/gh', 'main'), true);
  assert.deepEqual(calls.sort(), ['repos/acme/app/branches/main', 'repos/acme/app/rules/branches/main']);
  assert.equal(await check('/r/gh', 'origin/main'), true, 'the remote-tracking name is the same branch');
  assert.equal(calls.length, 2, 'cached');
  now = 11 * 60_000;
  await check('/r/gh', 'main');
  assert.equal(calls.length, 4, 'asked again after ten minutes');
  assert.equal(await check('/r/local', 'main'), false);
  assert.equal(await check('/r/none', 'main'), false);
  assert.equal(calls.length, 4, 'no API call without a GitHub remote');

  const noGh = createMainProtection({ remoteUrl: async () => 'https://github.com/acme/app', api: async () => null, now: () => 0 });
  assert.equal(await noGh('/r', 'main'), false, 'gh missing or signed out: unknown, nothing changes');
});
