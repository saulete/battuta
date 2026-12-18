import { test } from 'node:test';
import assert from 'node:assert/strict';
import './web-dom.ts';

const { hasBlockingOverlay } = await import('../web/src/list-keys.ts');

test('a closed «···» menu does not block the page; an open one and a dialog do', () => {
  const box = document.createElement('div');
  document.body.append(box);
  try {
    box.innerHTML = '<details class="ds-action"><summary>···</summary><div class="ds-popover ds-action-menu" role="menu"><button role="menuitem">Uno</button></div></details>';
    assert.equal(hasBlockingOverlay(), false, 'closed: it is in the DOM, but covers nothing');

    const details = box.querySelector('details')!;
    details.open = true;
    assert.equal(hasBlockingOverlay(), true, 'open: the menu covers the page');
    details.open = false;

    const dialog = document.createElement('div');
    dialog.setAttribute('aria-modal', 'true');
    box.append(dialog);
    assert.equal(hasBlockingOverlay(), true, 'a dialog covers the page, with the menu closed or not');
  } finally {
    box.remove();
  }
});

test('a popover counts only while it is visible', () => {
  const box = document.createElement('div');
  document.body.append(box);
  try {
    const details = document.createElement('details');
    const hidden = document.createElement('div');
    hidden.className = 'ds-popover';
    details.append(hidden);
    box.append(details);
    assert.equal(hasBlockingOverlay(), false, 'a popover inside a closed <details> covers nothing');

    details.open = true;
    assert.equal(hasBlockingOverlay(), true, 'open, it covers the page');

    hidden.remove();
    const visible = document.createElement('div');
    visible.className = 'ds-popover';
    box.append(visible);
    assert.equal(hasBlockingOverlay(), true, 'a popover rendered on its own is visible');
  } finally {
    box.remove();
  }
});
