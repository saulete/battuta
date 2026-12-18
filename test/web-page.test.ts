import './web-dom.ts';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, EMPTY_STATE_ROUTES, text } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { Page, Button } = await import('../web/src/design/primitives.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

test('Page: its h1, subtitle, leading, actions, views, tools and body, wide or narrow', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  const views = {
    label: 'Vistas de la página',
    value: 'summary',
    onChange: () => {},
    options: [{ value: 'summary', label: 'Resumen' }, { value: 'sessions', label: 'Sesiones' }],
  };
  await act(async () => {
    render(h(Page, {
      title: 'Tareas',
      subtitle: '9 abiertas',
      leading: h('span', {}, 'T'),
      actions: h(Button, { variant: 'primary' }, 'Nueva tarea'),
      views,
      tools: h('span', {}, 'Buscar'),
      width: 'narrow',
      body: 'fill',
      class: 'my-page',
    }, h('p', {}, 'Cuerpo')), box);
  });
  const page = box.querySelector('.ds-page');
  assert.ok(page, 'Page root');
  assert.ok(page?.classList.contains('ds-page--narrow'), 'narrow width');
  assert.ok(page?.classList.contains('ds-page--fill'), 'fill body');
  assert.ok(page?.classList.contains('my-page'), 'its class');
  assert.equal(text(box.querySelector('.ds-page-title')), 'Tareas', 'the h1');
  assert.equal(text(box.querySelector('.ds-page-sub')), '9 abiertas');
  assert.equal(text(box.querySelector('.ds-page-leading')), 'T');
  assert.ok(box.querySelector('.ds-page-actions .ds-btn--primary'), 'its primary action');
  assert.equal(box.querySelector('.ds-page-views nav.ds-page-tabs')?.getAttribute('aria-label'), 'Vistas de la página');
  assert.equal(text(box.querySelector('.ds-page-tools')), 'Buscar');
  assert.equal(text(box.querySelector('.ds-page-body')), 'Cuerpo');
  assert.equal(box.querySelectorAll('h1').length, 1, 'one h1');
  assert.equal(box.querySelector('.ds-page--wide'), null, 'not wide');
  render(null, box);
});

test('Page: wide and flow by default', async () => {
  const box = document.createElement('div');
  document.body.append(box);
  await act(async () => { render(h(Page, { title: 'Uso' }, h('p', {}, 'Cuerpo')), box); });
  const page = box.querySelector('.ds-page');
  assert.ok(page?.classList.contains('ds-page--wide'));
  assert.equal(page?.classList.contains('ds-page--fill'), false);
  assert.equal(box.querySelector('.ds-page-views'), null, 'no views when none are given');
  assert.equal(box.querySelector('.ds-page-actions'), null, 'no actions when none are given');
  render(null, box);
});
