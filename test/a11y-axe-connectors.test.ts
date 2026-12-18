import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { openA11y, skip, type A11yPage, type Shot } from './a11y-axe-support.ts';
import { until } from './until.ts';

/**
 * Ajustes › Conectores with its catalogue, in the three skins of the design system, light and dark:
 * the list with the catalogue under it, and then the empty screen, where the catalogue is the screen
 * («Elige tu primer conector»). Its groups and its «Añadido» have colours of their own, so every skin
 * is checked. One page of its own: the empty screen removes the fixture's connectors.
 */
let axe: A11yPage;
before(async () => { if (!skip) axe = await openA11y(); });
after(async () => { await axe?.close(); });

const SKINS = ['warm', 'corp', 'terra'] as const;
const SCHEMES = ['light', 'dark'] as const;

async function inEachSkin(): Promise<Shot[]> {
  const shots: Shot[] = [];
  for (const skin of SKINS) {
    assert.equal((await axe.post('/api/ui', { skin: { id: skin } })).ok, true, `the ${skin} skin is on`);
    await until(async () => (await axe.evaluate('document.documentElement.dataset.skin')) === skin, `the ${skin} skin on the page`, 10_000);
    for (const scheme of SCHEMES) {
      await axe.view(1280, 860, false, scheme);
      shots.push(...await axe.check(['settings/connectors']));
    }
  }
  return shots;
}

test('axe: the connectors screen with its catalogue under the list, in every skin, light and dark', { skip }, async () => {
  assert.equal(await axe.evaluate('true'), true);
  assert.equal(axe.report(await inEachSkin()), '', 'axe-core found violations');
});

test('axe: the empty connectors screen, where the catalogue is the screen, in every skin, light and dark, and on a phone', { skip }, async () => {
  type Left = { name: string; source: string }[];
  const remove = async (name: string): Promise<Left> => ((await (await axe.post(`/api/connectors/${encodeURIComponent(name)}/remove`, {})).json()) as { view: { connectors: Left } }).view.connectors;
  let left = await remove('archivos');
  for (const c of left.filter((x) => x.source !== 'project')) left = await remove(c.name);
  assert.deepEqual(left.filter((x) => x.source !== 'project'), [], 'no connectors left');
  // Another screen first: the connectors screen is mounted again and reads the empty list.
  await axe.check(['your-turn']);
  const shots = await inEachSkin();
  await axe.view(390, 844, true, 'light');
  shots.push(...await axe.check(['settings/connectors']));
  // The checks go back to the start after each screen: the title is read on the screen itself.
  await axe.evaluate(`location.hash = '#/settings/connectors'`);
  await until(async () => String(await axe.evaluate('document.querySelector(".cn-catalog-wrap h2")?.textContent ?? ""')).includes('Elige tu primer conector'), 'the empty screen offers the catalogue', 10_000);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
});
