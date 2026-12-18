import { test } from 'node:test';
import assert from 'node:assert/strict';
import { settle } from './web-dom.ts';

/**
 * The text a session left inside a card, formatted: the chat's own markdown and
 * sanitiser, cut short, never the raw markers nor anything that runs.
 */
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { MarkdownText, PHRASE_MAX } = await import('../web/src/components/MarkdownText.tsx');

const box = document.createElement('div');
document.body.append(box);
async function show(text: string) {
  await act(async () => { render(h(MarkdownText, { text }), box); });
  for (let i = 0; i < 4; i++) await act(async () => { await settle(); });
}

test('the card text is formatted: bold, lists and code, not the markers', async () => {
  await show('Hecho:\n\n- **tres** ficheros\n- usa `npm test`\n');
  assert.ok(box.querySelector('strong'), 'bold');
  assert.equal(box.querySelectorAll('li').length, 2, 'a list');
  assert.ok(box.querySelector('code'), 'inline code');
  assert.doesNotMatch(box.textContent ?? '', /\*\*/, 'no raw markers');
  await act(async () => { render(null, box); });
});

test('the text is cut, and nothing that runs gets through the sanitiser', async () => {
  await show(`${'a'.repeat(PHRASE_MAX + 50)}`);
  assert.ok((box.textContent ?? '').trimEnd().endsWith('…'), 'cut with an ellipsis');
  await act(async () => { render(null, box); });
  await show('<img src=x onerror="alert(1)"><script>alert(2)</script>hola');
  assert.equal(box.querySelector('script'), null);
  assert.equal(box.querySelector('img')?.getAttribute('onerror'), null);
  assert.match(box.textContent ?? '', /hola/);
  await act(async () => { render(null, box); });
});
