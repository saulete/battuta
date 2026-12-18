import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, settle, EMPTY_STATE_ROUTES } from './web-dom.ts';

/**
 * GroupHead: the band of GroupHeading when the whole group is a button (Sesiones' projects). It
 * keeps the band's ground, small capitals and end count; the button fills it, says what it does to
 * the ear only, and marks itself when pressed. Drawn in jsdom; made-up content.
 */
mock.timers.enable({ apis: ['setInterval'] });
fakeServer(EMPTY_STATE_ROUTES);
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');
const { GroupHead, ProjectAvatar } = await import('../web/src/design/primitives.tsx');
const box = document.createElement('div');
document.body.append(box);
/** The text the ear gets: the content without what is hidden from it. */
const earText = (el: Element) => {
  const c = el.cloneNode(true) as Element;
  c.querySelectorAll('[aria-hidden="true"]').forEach((x) => x.remove());
  return (c.textContent ?? '').replace(/\s+/g, ' ').trim();
};
async function draw(node: Parameters<typeof render>[0]): Promise<void> {
  await act(async () => { render(null, box); });
  await act(async () => { render(node, box); });
  for (let i = 0; i < 3; i++) await act(async () => { await settle(); });
}

test('the band is GroupHeading\'s, with its mark, name, ear hint and count; the button fills it', async () => {
  let clicks = 0;
  await draw(h(GroupHead, {
    leading: h(ProjectAvatar, { name: 'tienda' }),
    label: 'tienda',
    count: '2 activas · 1 te espera',
    hint: 'en la sala de control',
    pressed: false,
    onClick: () => { clicks++; },
  }));
  const band = box.querySelector('.ds-md-group.ds-group-head')!;
  const button = band.querySelector<HTMLButtonElement>('button.ds-group-head-button')!;
  assert.ok(band, 'the GroupHeading band, reused');
  assert.equal(button.getAttribute('aria-pressed'), 'false');
  assert.match(earText(button), /^tienda en la sala de control 2 activas · 1 te espera$/, 'the name, then what it does, then the count');
  assert.equal(button.querySelector('.ds-group-head-leading .ds-project-avatar')?.getAttribute('aria-hidden'), 'true', 'the mark is drawn only');
  await act(async () => { button.click(); });
  assert.equal(clicks, 1);
});

test('pressed marks the band; a plain head is no button and no toggle', async () => {
  await draw(h(GroupHead, { label: 'tienda', count: 2, pressed: true, onClick: () => {} }));
  assert.ok(box.querySelector('.ds-group-head')!.classList.contains('is-selected'), 'the selected background');
  assert.equal(box.querySelector('button.ds-group-head-button')!.getAttribute('aria-pressed'), 'true');

  await draw(h(GroupHead, { label: 'tienda', count: 2 }));
  assert.equal(box.querySelector('button.ds-group-head-button'), null, 'no button without an action');
  assert.ok(box.querySelector('div.ds-group-head-button'), 'still the band and its content');
  assert.ok(!box.querySelector('.ds-group-head')!.classList.contains('is-selected'));
});
