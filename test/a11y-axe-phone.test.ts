import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, screenGroups, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * The page's screens at a phone width, in the light theme, in five parts: each one is a test, some
 * 20 s each, so neither the file watchdog (10 min) nor the 120 s of one test is close even with the
 * machine loaded. The screens are listed once, in `screenGroups`.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

for (let part = 1; part <= 5; part++) {
  test(`axe: no accessibility violations on the main screens (light, phone, ${part}/5)`, { skip }, async () => {
    await axe.view(390, 844, true, 'light');
    assert.equal(axe.report(await axe.check(screenGroups(axe.ids, 'phone')[part - 1]!)), '', 'axe-core found violations');
  });
}

// The box on a real touch screen: the text, «Enviar» and «+», and the sheet each action opens from it.
test('axe: the phone box and its «+» sheet (light, phone)', { skip }, async () => {
  await axe.view(390, 844, true, 'light');
  await axe.send('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 1 });
  try {
    const shots = await axe.check([
      `session/${axe.ids.sessionId}`,
      `session/${axe.ids.sessionId} > $.bt-session-composer-area button[aria-label="Más acciones"]`,
    ]);
    assert.equal(axe.report(shots), '', 'axe-core found violations');
  } finally {
    await axe.send('Emulation.setTouchEmulationEnabled', { enabled: false, maxTouchPoints: 0 });
  }
});

// A permission's three buttons at 390, with the page's own style sheet: each inside the card and its
// words inside the button, one per line when they do not fit side by side. The card is drawn here with
// the classes AskActions gives it (web-ask-outside.test checks it gives them): a seeded session's
// permission is no longer waiting by the time the screens are checked.
test('a permission card at a phone width keeps its buttons within it (light, phone)', { skip }, async () => {
  await axe.view(390, 844, true, 'light');
  await axe.go(`session/${axe.ids.sessionId}`);
  const out = await axe.evaluate(`(() => {
    const host = document.querySelector('.bt-session-chat-body') ?? document.querySelector('main');
    const card = document.createElement('article');
    card.className = 'panel wait-card in-chat';
    card.innerHTML = '<div class="wait-head"><span class="wait-icon tone-attn"></span><div class="wait-text"><div class="wait-title"><strong class="wait-kind">Pide permiso</strong></div><span class="wait-phrase">Quiere escribir informes/hoy.md</span></div></div>'
      + '<div class="wait-body"><div class="actions">'
      + '<button type="button" class="ds-btn ds-btn--danger">Denegar</button>'
      + '<button type="button" class="ds-btn ds-btn--primary">Permitir una vez</button>'
      + '<button type="button" class="ds-btn ds-btn--wrap rule-btn">Aceptar ediciones en esta sesión</button>'
      + '</div></div>';
    host.append(card);
    const right = card.getBoundingClientRect().right;
    const bad = [...card.querySelectorAll('.ds-btn')].filter((b) => b.getBoundingClientRect().right > right + 1 || b.scrollWidth > b.clientWidth + 1).map((b) => b.textContent);
    card.remove();
    return bad.join(' | ');
  })()`);
  assert.equal(out, '', `out of their place: ${out}`);
});
