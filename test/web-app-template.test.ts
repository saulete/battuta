import './web-dom.ts';
import { beforeEach, test } from 'node:test';
import assert from 'node:assert/strict';
import { settle, text } from './web-dom.ts';
import type { PageFile } from '../src/shared/pages/types.ts';

/**
 * An installed app's template in the box (docs/spec.md, «Aplicaciones»): added as the build adds it,
 * checked by its rules and drawn by its view with its own words; one whose name the box already has,
 * or without a view for each template, is left out whole. All invented.
 */
const { PageApp } = await import('../web/src/page-engine/PageApp.tsx');
const { addPageTexts, pagesT } = await import('../web/src/page-engine/i18n.ts');
const { addAppTemplates, VIEWS } = await import('../web/src/page-engine/templates/index.ts');
const { appOfTemplate } = await import('../src/shared/pages/templates/index.ts');
const { validatePage } = await import('../src/shared/pages/validate.ts');
const { checkedPage, drawPage } = await import('../web/src/page-engine/guarded.tsx');
const { templates } = await import('./fixtures/apps/example/templates/index.ts');
const { views } = await import('./fixtures/apps/example/templates/views.tsx');
const { render, h: hp } = await import('preact');
const { act } = await import('preact/test-utils');
type VNode = import('preact').VNode;
const h = hp as unknown as (type: unknown, props: unknown, ...children: unknown[]) => VNode;

let root: HTMLElement;
beforeEach(() => { document.body.innerHTML = ''; root = document.createElement('div'); document.body.append(root); });

const page = (blocks: unknown[]) => ({
  battuta_page: 1,
  recipe: { template: 'example-notes', title: 'Notas', tabs: [{ id: 'a', title: 'Primeras', blocks }, { id: 'b', title: 'Vacía', blocks: [] }] },
});

test('left out whole: a template without its view, or one named like the box\'s own', () => {
  addAppTemplates('otra-app', [{ ...templates[0]!, name: 'sin-vista' }], {});
  assert.equal(appOfTemplate('sin-vista'), null);
  addAppTemplates('otra-app', [{ ...templates[0]!, name: 'panel' }], { panel: views['example-notes'] });
  assert.equal(appOfTemplate('panel'), 'dashboards');
  assert.notEqual(VIEWS.panel, views['example-notes'], 'the box keeps its own drawing');
});

test('the example app\'s page in the box: its notes, a note its rules refuse said in its place, its words for an empty tab', async () => {
  // Only its own keys: another's, or the box's own `pages`, are never taken.
  addPageTexts('example', 'es', { example: { pages: { empty: 'No hay notas en esta pestaña.', wrong: 'Esta nota no se puede dibujar' } }, pages: { pages: { months: 'x' } }, otra: { pages: { empty: 'ajena' } } });
  assert.notEqual(pagesT('es')('pages.months' as never), 'x');
  assert.equal(pagesT('es')('otra.pages.empty' as never), 'otra.pages.empty');
  addAppTemplates('example', templates, views);
  assert.equal(appOfTemplate('example-notes'), 'example');
  const { page: p, warnings } = validatePage(page([{ type: 'note', text: 'Hola' }, { type: 'nota', text: 'Mal' }]));
  assert.deepEqual(warnings.map((w) => w.at), ['tabs[0].blocks[1].type']);
  await act(() => { render(h(PageApp, { page: p as PageFile, warnings, tr: pagesT('es'), lang: 'es' }), root); });
  await settle();
  const all = text(root);
  assert.match(all, /Hola/);
  assert.match(all, /Esta nota no se puede dibujar/);
  assert.ok(!all.includes('Mal'), 'a refused note is not drawn');
  assert.match(all, /No hay notas en esta pestaña\./);
});

test('an app\'s template whose rules or drawing throw: that page is said as not one, never a blank box', async () => {
  const boom = () => { throw new Error('boom'); };
  addAppTemplates('rota-app', [{ ...templates[0]!, name: 'rota-reglas', rules: boom }, { ...templates[0]!, name: 'rota-dibujo' }], { 'rota-reglas': views['example-notes'], 'rota-dibujo': boom });
  const notPage = pagesT('es')('pages.view.notPage');
  const file = (template: string) => ({ ...page([{ type: 'note', text: 'Hola' }]), recipe: { ...page([]).recipe, template } });
  assert.equal(checkedPage(file('rota-reglas')), null, 'rules that throw: not a page');
  const checked = checkedPage(file('rota-dibujo'))!;
  assert.ok(checked);
  let ok = true;
  await act(() => { ok = drawPage(root, { ...checked, lang: 'es', problems: {} }); });
  assert.equal(ok, false);
  assert.equal(text(root), notPage);
  // The next page draws as always.
  await act(() => { ok = drawPage(root, { ...checkedPage(page([{ type: 'note', text: 'Otra vez' }]))!, lang: 'es', problems: {} }); });
  assert.equal(ok, true);
  assert.match(text(root), /Otra vez/);
});
