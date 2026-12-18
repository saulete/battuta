import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const tokens = readFileSync('web/src/design/tokens.css', 'utf8');
const main = readFileSync('web/src/main.tsx', 'utf8');

function skinBlock(skin: string): string {
  const start = tokens.indexOf(`[data-skin="${skin}"] {`);
  assert.ok(start >= 0, `skin ${skin} block exists`);
  return tokens.slice(start, tokens.indexOf('}', start));
}

test('each skin defines the reading font and Inter as the interface font', () => {
  for (const skin of ['warm', 'corp', 'terra']) {
    const block = skinBlock(skin);
    assert.match(block, /--brand-font-reading:/, `${skin} defines the reading font`);
    assert.match(block, /--brand-font-sans:\s*'Inter Variable'/, `${skin} uses Inter`);
  }
  assert.match(skinBlock('corp'), /--brand-font-reading:\s*var\(--brand-font-sans\)/);
  assert.match(skinBlock('warm'), /--brand-font-reading:\s*'Source Serif 4 Variable'/);
  assert.match(skinBlock('terra'), /--brand-font-reading:\s*'Source Serif 4 Variable'/);
  assert.match(tokens, /--s-font-reading:\s*var\(--brand-font-reading\)/);
  assert.match(tokens, /\.ds-tnum\s*\{\s*font-variant-numeric:\s*tabular-nums/);
});

test('the page bundles Inter and Source Serif and no longer IBM Plex Sans', () => {
  assert.match(main, /@fontsource-variable\/inter/);
  assert.match(main, /@fontsource-variable\/source-serif-4/);
  assert.match(main, /@fontsource\/ibm-plex-mono/);
  assert.doesNotMatch(main, /ibm-plex-sans/);
});

test('a sheet spaces what it holds: a row of buttons never sits glued to the block above it', () => {
  // Zero specificity: a piece that sets its own margin keeps it; lists without padding are left alone.
  assert.match(tokens, /:where\(\.ds-sheet:not\(\.ds-sheet--unpadded\) > \.ds-sheet-body\) > :where\(\* \+ \*\)\s*\{\s*margin-top:\s*var\(--s-sheet-gap\)/);
  assert.match(tokens, /--s-sheet-gap:\s*12px/);
});

test('an unpadded sheet zeroes only its own body: a card nested in it keeps its padding', () => {
  assert.match(tokens, /\.ds-sheet--unpadded > \.ds-sheet-body\s*\{\s*padding:\s*0/);
  assert.doesNotMatch(tokens, /\.ds-sheet--unpadded \.ds-sheet-body/);
});

test('a FilterChip\'s × never shrinks, also with a long label at a phone width', () => {
  const chip = tokens.slice(tokens.indexOf('/* FilterChip: a filter that is on'));
  const block = /\.ds-chip-remove\s*\{([^}]*)\}/.exec(chip)?.[1] ?? '';
  assert.match(block, /flex:\s*none/);
  const phone = /@media \(max-width: 899\.98px\) \{[\s\S]*?\.ds-chip-remove\s*\{([^}]*)\}/.exec(chip)?.[1] ?? '';
  assert.match(phone, /width:\s*32px/);
  assert.match(phone, /height:\s*32px/);
});
