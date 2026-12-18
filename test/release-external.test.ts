import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { notRedistributed, externalFromLock, npmTarballUrl, sriSha512 } from '../src/system/release-external.ts';

test('what is not redistributed: the Claude Agent SDK and its packages per system; the API SDK (Apache-2.0) is', () => {
  for (const n of ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/claude-agent-sdk-darwin-arm64', '@anthropic-ai/claude-agent-sdk-linux-x64-musl']) assert.equal(notRedistributed(n), true, n);
  for (const n of ['@anthropic-ai/sdk', 'claude-agent-sdk', '@other/claude-agent-sdk', 'zod']) assert.equal(notRedistributed(n), false, n);
});

test('read from the lock: the SDK and the one package for that system, with their exact version and integrity', async () => {
  const lock = JSON.parse(await readFile(new URL('../package-lock.json', import.meta.url), 'utf8'));
  const mac = externalFromLock(lock, 'darwin', 'arm64');
  assert.deepEqual(mac.map((p) => p.name), ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/claude-agent-sdk-darwin-arm64']);
  for (const p of mac) {
    assert.match(p.version, /^\d+\.\d+\.\d+$/);
    assert.match(p.integrity, /^sha512-[A-Za-z0-9+/]+={0,2}$/);
  }
  assert.deepEqual(externalFromLock(lock, 'linux', 'x64').map((p) => p.name), ['@anthropic-ai/claude-agent-sdk', '@anthropic-ai/claude-agent-sdk-linux-x64']);
  assert.throws(() => externalFromLock({ packages: {} }, 'darwin', 'arm64'), /not in package-lock/);
});

test('where it comes from: only the npm registry, by its exact version', () => {
  assert.equal(npmTarballUrl('@anthropic-ai/claude-agent-sdk-darwin-arm64', '0.3.322'), 'https://registry.npmjs.org/@anthropic-ai/claude-agent-sdk-darwin-arm64/-/claude-agent-sdk-darwin-arm64-0.3.322.tgz');
  assert.equal(npmTarballUrl('zod', '4.0.0'), 'https://registry.npmjs.org/zod/-/zod-4.0.0.tgz');
});

test('the integrity is a sha512 in base64, as npm writes it', () => {
  assert.equal(sriSha512(Buffer.from('abc')), 'sha512-3a81oZNherrMQXNJriBBMRLm+k6JqX6iCp7u5ktV05ohkpkqJ0/BqDa6PCOj/uu9RU1EI2Q86A4qmslPpUyknw==');
});
