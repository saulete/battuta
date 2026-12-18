import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sourceUrl } from '../src/shared/source-url.ts';
import pkg from '../package.json' with { type: 'json' };

test('the repository of package.json gives the source link, as a web address', () => {
  assert.equal(sourceUrl({ type: 'git', url: 'git+https://github.com/o/r.git' }), 'https://github.com/o/r');
  assert.equal(sourceUrl('https://codeberg.org/o/r'), 'https://codeberg.org/o/r');
  assert.equal(sourceUrl('https://git.example.com/group/sub/r.git/'), 'https://git.example.com/group/sub/r');
  assert.equal(sourceUrl({ url: 'http://example.com/r' }), 'http://example.com/r');
});

test('npm shorthands point to their host', () => {
  assert.equal(sourceUrl('o/r'), 'https://github.com/o/r');
  assert.equal(sourceUrl('github:o/r'), 'https://github.com/o/r');
  assert.equal(sourceUrl('gitlab:o/r'), 'https://gitlab.com/o/r');
  assert.equal(sourceUrl('bitbucket:o/r'), 'https://bitbucket.org/o/r');
});

test('a fork that writes its repository as ssh still shows a link, over https', () => {
  assert.equal(sourceUrl('git@github.com:o/r.git'), 'https://github.com/o/r');
  assert.equal(sourceUrl({ type: 'git', url: 'git+ssh://git@gitlab.com/o/r.git' }), 'https://gitlab.com/o/r');
  assert.equal(sourceUrl('ssh://git@example.com:2222/o/r.git'), 'https://example.com/o/r');
  assert.equal(sourceUrl('git://github.com/o/r.git'), 'https://github.com/o/r');
});

test('a self-hosted forge keeps its web port; an ssh port is not part of the web address', () => {
  assert.equal(sourceUrl('https://git.example.com:8443/o/r.git'), 'https://git.example.com:8443/o/r');
  assert.equal(sourceUrl('git@example.com:2222/o/r.git'), 'https://example.com/o/r');
});

test('forges with other path shapes still get their link', () => {
  assert.equal(sourceUrl('https://git.sr.ht/~user/repo'), 'https://git.sr.ht/~user/repo');
  assert.equal(sourceUrl('https://dev.azure.com/org/proj/_git/My%20Repo'), 'https://dev.azure.com/org/proj/_git/My%20Repo');
});

test('credentials written in the address are never shown', () => {
  assert.equal(sourceUrl('https://user:token@github.com/o/r.git'), 'https://github.com/o/r');
});

test('nothing usable gives no link', () => {
  for (const v of [undefined, null, '', 42, {}, { url: 7 }, 'not a repo', 'javascript:alert(1)', 'file:///home/r', 'gist:abc', '../r', 'o/..', '.git/.git', 'https://github.com/o/../r']) {
    assert.equal(sourceUrl(v), null, JSON.stringify(v));
  }
});

test('package.json names a repository that gives a link (a modified copy names its own)', () => {
  assert.match(sourceUrl((pkg as { repository?: unknown }).repository) ?? '', /^https?:\/\/[^/]+\/.+/);
});
