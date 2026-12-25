import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { until } from './until.ts';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';

/**
 * Ajustes › Asistente with OpenCode on, and in «Avanzado» the form of «Otro compatible con OpenAI»
 * open, in one style (light, desktop). The button only exists with OpenCode on, so this pass has a
 * fixture of its own.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y({ opencodeOn: true }); });
after(async () => { await axe?.close(); });

test('axe: Ajustes › Asistente and in Avanzado the «Otro compatible con OpenAI» form, light desktop', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  const shots = await axe.check(['settings/providers', 'settings/providersMore', 'settings/providersMore > Otro compatible con OpenAI']);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
});

test('axe: the search of Ajustes with something found and with nothing, on the menu and on the phone, light and dark', { skip }, async () => {
  for (const [w, h, phone, bar] of [[1280, 860, false, '.st-nav'], [390, 844, true, '.st-mobile-nav']] as const) for (const scheme of ['light', 'dark'] as const) {
    await axe.view(w, h, phone, scheme);
    await axe.go('settings/providers');
    for (const [words, shown] of [['modelo', 'a.ds-row'], ['xyzzy', '.ds-empty-notice']] as const) {
      await axe.evaluate(`(() => { const i = document.querySelector('${bar} input[type="search"]'); i.value = '${words}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
      await until(async () => (await axe.evaluate(`!!document.querySelector('${bar}').querySelector('${shown}')`)) === true, `the search says something for ${words}`);
      const found = await axe.evaluate(`axe.run(document.querySelector('${bar}')).then((r) => r.violations.map((v) => v.id + ': ' + v.nodes[0].html.slice(0, 160)).join('\\n'))`);
      assert.equal(found, '', `${w} ${scheme} ${words}`);
    }
  }
});
