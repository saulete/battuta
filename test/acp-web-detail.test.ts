import { test } from 'node:test';
import assert from 'node:assert/strict';
import { viewFromAcp } from '../src/engine/acp/translate.ts';
import { claudeToolCall } from '../src/engine/claude-tools.ts';

/**
 * What a web fetch or search went out with reads the same from each assistant's translator: Claude
 * Code's WebFetch/WebSearch and OpenCode's fetch both give `detail.url` and `detail.query`, which is
 * what an app's log of what left the computer reads (`kit.sessions`, its activity).
 */
test('a fetch gives its address, and a search its words, from OpenCode as from Claude Code', () => {
  const oc = viewFromAcp({ kind: 'fetch', title: 'webfetch', rawInput: { url: 'https://example.org/acta.pdf', format: 'text' } });
  assert.equal(oc.detail?.url, 'https://example.org/acta.pdf');
  const ocSearch = viewFromAcp({ kind: 'fetch', title: 'websearch', rawInput: { query: 'actas consejo puerto muestra' } });
  assert.equal(ocSearch.detail?.query, 'actas consejo puerto muestra');
  const cc = claudeToolCall('WebFetch', { url: 'https://example.org/acta.pdf', prompt: 'x' });
  assert.equal(cc?.detail?.url, oc.detail?.url);
  // Only for a fetch, and only an http address.
  assert.equal(viewFromAcp({ kind: 'read', title: 'read', rawInput: { url: 'https://example.org' } }).detail?.url, undefined);
  assert.equal(viewFromAcp({ kind: 'fetch', title: 'webfetch', rawInput: { url: 'file:///etc/passwd' } }).detail?.url, undefined);
});
