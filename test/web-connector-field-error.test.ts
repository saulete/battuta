import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { render, h } from 'preact';
import { act } from 'preact/test-utils';
import { settle, stateOf, text } from './web-dom.ts';
import { CATALOG } from '../src/mcp/catalog.ts';
import { appState } from '../web/src/store.ts';
const { CatalogCard } = await import('../web/src/screens/connector-catalog-card.tsx');

/** A 400 on a catalogue connector marks its own field, not only the pane's footer. */
const box = document.createElement('div');
document.body.append(box);
afterEach(async () => { await act(async () => { render(null, box); }); });

test('the connector field error goes under its field', async () => {
  appState.value = stateOf({ lang: 'es' });
  const entry = CATALOG.find((e) => e.fields.length > 0)!;
  let asked = 0;
  await act(async () => {
    render(h(CatalogCard, {
      entry, added: false, focus: false, busy: null,
      onAdd: async () => { asked++; return { [entry.fields[0]!.key]: 'No vale' }; },
      onOpen: () => {},
    }), box);
  });
  const inputs = box.querySelectorAll<HTMLInputElement>('input');
  for (let i = 0; i < entry.fields.length; i++) {
    const field = entry.fields[i]!;
    const input = inputs[i]!;
    await act(async () => { input.value = field.kind === 'path' ? '/tmp' : 'x'; input.dispatchEvent(new Event('input', { bubbles: true })); });
  }
  await act(async () => { await settle(); });
  await act(async () => { box.querySelector<HTMLButtonElement>('.cn-cat-foot button')!.click(); });
  await act(async () => { await settle(); });
  assert.equal(asked, 1);
  assert.match(text(box), /No vale/);
  assert.ok(box.querySelector('.ds-field-help--error'), 'the text is on the Field, not the footer');
  // Editing the field takes its error away.
  const first = inputs[0]!;
  await act(async () => { first.value = '/tmp/otra'; first.dispatchEvent(new Event('input', { bubbles: true })); });
  assert.equal(box.querySelector('.ds-field-help--error'), null, 'the error goes with the edit');
});
