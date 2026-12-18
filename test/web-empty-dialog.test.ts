import './web-dom.ts';
import { test, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { fakeServer, EMPTY_STATE_ROUTES, settle, text } from './web-dom.ts';

fakeServer(EMPTY_STATE_ROUTES);

const { EmptyNotice, Dialog, Button } = await import('../web/src/design/primitives.tsx');
const { render, h } = await import('preact');
const { act } = await import('preact/test-utils');

const root = document.createElement('div');
document.body.append(root);
afterEach(async () => {
  await act(async () => { render(null, root); });
  await settle();
});

const ticks = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => setTimeout(r, 0)); };

test('EmptyNotice: a p, its action, and role=status only when it answers an action', async () => {
  await act(async () => {
    render(h('div', {},
      h(EmptyNotice, { children: 'Ningún otro documento.' }),
      h(EmptyNotice, { action: h(Button, { variant: 'link' }, 'Quitar filtros'), status: true, children: 'Ningún resultado.' }),
    ), root);
  });
  const [plain, status] = [...root.querySelectorAll('.ds-empty-notice')];
  assert.equal(plain?.tagName, 'P');
  assert.equal(plain?.getAttribute('role'), null, 'an empty state that was already there is not announced');
  assert.equal(text(plain), 'Ningún otro documento.');
  assert.equal(status?.getAttribute('role'), 'status', 'the one after a filter is announced');
  assert.equal(text(status), 'Ningún resultado. Quitar filtros');
  assert.ok(status?.querySelector('.ds-btn--link'), 'its link action');
});

test('Dialog: roles, title, close name, size and the alert variant', async () => {
  await act(async () => {
    render(h(Dialog, {
      title: 'Cerrar la sesión',
      children: h('p', {}, 'La sesión dejará de responder.'),
      actions: h(Button, { variant: 'primary' }, 'Continuar'),
      onClose: () => {},
      closeLabel: 'Cerrar el diálogo',
      size: 'wide',
    }), root);
  });
  const box = root.querySelector('.ds-dialog');
  assert.ok(box?.classList.contains('ds-dialog--wide'), 'wide');
  assert.equal(box?.getAttribute('role'), 'dialog');
  assert.equal(box?.getAttribute('aria-modal'), 'true');
  const id = box?.getAttribute('aria-labelledby');
  assert.equal(text(document.getElementById(id!)), 'Cerrar la sesión');
  assert.ok(root.querySelector('.ds-dialog-head .ds-icon-btn--sm'), 'the X is the small IconButton');
  assert.equal(root.querySelector('.ds-dialog-head button')?.getAttribute('aria-label'), 'Cerrar el diálogo');
  assert.equal(root.querySelector('.ds-dialog-head button')?.getAttribute('data-tip'), 'Cerrar el diálogo', 'its tooltip');
  assert.ok(root.querySelector('.ds-dialog-actions .ds-btn--primary'), 'its primary action last');
  await act(async () => { render(null, root); });

  await act(async () => {
    render(h(Dialog, { title: 'Normal', children: h('p', {}, 'Cuerpo'), onClose: () => {} }), root);
  });
  assert.equal(root.querySelector('.ds-dialog-head button')?.getAttribute('aria-label'), 'Cerrar', 'the i18n default');
  await act(async () => { render(null, root); });

  await act(async () => {
    render(h(Dialog, {
      title: 'Borrar',
      children: h('p', {}, '¿Seguro?'),
      onClose: () => {},
      alert: true,
      actions: h('div', {}, h(Button, { variant: 'ghost' }, 'Cancelar'), h(Button, { variant: 'primary' }, 'Continuar')),
    }), root);
  });
  await ticks();
  assert.equal(root.querySelector('.ds-dialog')?.getAttribute('role'), 'alertdialog');
  assert.equal(root.querySelector('.ds-dialog-head button'), null, 'an alert dialog has no X');
  assert.equal(document.activeElement, root.querySelector('.ds-dialog-actions .ds-btn--ghost'), 'the first focus is the first action');
});

test('Dialog: Esc, the backdrop and the X close; a click inside does not', async () => {
  let closes = 0;
  const close = () => { closes++; };
  await act(async () => {
    render(h(Dialog, { title: 'Pregunta', children: h('p', {}, 'Cuerpo'), onClose: close }), root);
  });
  await ticks();
  const box = root.querySelector('.ds-dialog')!;
  box.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  assert.equal(closes, 0, 'a click inside does not close it');
  root.querySelector('.ds-dialog-back')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  assert.equal(closes, 1, 'a click on the scrim closes it');
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', cancelable: true }));
  assert.equal(closes, 2, 'Esc closes it');
  (root.querySelector('.ds-dialog-head button') as HTMLButtonElement | null)?.click();
  assert.equal(closes, 3, 'the X closes it');
});

test('Dialog: it keeps the focus inside and gives it back to what opened it', async () => {
  const opener = document.createElement('button');
  opener.textContent = 'Abrir';
  document.body.append(opener);
  opener.focus();
  await act(async () => {
    render(h(Dialog, { title: 'Pregunta', children: h('p', {}, 'Cuerpo'), onClose: () => {} }), root);
  });
  await ticks();
  assert.ok(root.querySelector('.ds-dialog')?.contains(document.activeElement), 'the focus starts inside');
  await act(async () => { render(null, root); });
  await ticks();
  assert.equal(document.activeElement, opener, 'the focus goes back to the opener');
  opener.remove();
});

test('Dialog: the title can take the focus, and described lines are read with it', async () => {
  await act(async () => {
    render(h(Dialog, {
      title: 'Probar sin cuenta ni clave',
      children: h('p', { id: 'try-desc' }, 'Lo que escribas se envía.'),
      onClose: () => {},
      initialFocus: 'title',
      describedBy: 'try-desc',
    }), root);
  });
  await ticks();
  const title = root.querySelector<HTMLElement>('.ds-dialog-title')!;
  assert.equal(title.getAttribute('tabindex'), '-1', 'the piece makes its own title focusable');
  assert.equal(document.activeElement, title, 'the dialog starts by reading its title');
  assert.equal(root.querySelector('.ds-dialog')?.getAttribute('aria-describedby'), 'try-desc');
});

test('Dialog: a scrim click is the caller\'s when it says so; the X still closes', async () => {
  let closes = 0;
  let backdrop = 0;
  await act(async () => {
    render(h(Dialog, {
      title: 'Añadir',
      children: h('p', {}, 'Cuerpo'),
      onClose: () => { closes++; },
      onBackdropClick: (e: MouseEvent) => { e.stopPropagation(); backdrop++; },
    }), root);
  });
  await ticks();
  root.querySelector('.ds-dialog-back')?.dispatchEvent(new MouseEvent('click', { bubbles: true }));
  assert.equal(backdrop, 1, 'the scrim click reaches the caller');
  assert.equal(closes, 0, 'and the caller decides not to close');
  (root.querySelector('.ds-dialog-head button') as HTMLButtonElement).click();
  assert.equal(closes, 1, 'the X closes');
});

test('Dialog: restoreFocus false leaves the focus to the screen that opened it', async () => {
  const opener = document.createElement('button');
  opener.textContent = 'Elegir carpeta';
  document.body.append(opener);
  opener.focus();
  await act(async () => {
    render(h(Dialog, { title: 'Carpeta', children: h('p', {}, 'Cuerpo'), onClose: () => {}, restoreFocus: false }), root);
  });
  await ticks();
  await act(async () => { render(null, root); });
  await ticks();
  assert.notEqual(document.activeElement, opener, 'the dialog does not take the focus back');
  opener.remove();
});

test('Dialog headless: only the scrim and a text name, as the palette draws the rest', async () => {
  await act(async () => {
    render(h(Dialog, {
      title: 'Buscar una acción',
      children: h('input', { 'aria-label': 'Buscar' }),
      onClose: () => {},
      headless: true,
    }), root);
  });
  await ticks();
  const box = root.querySelector('.ds-dialog')!;
  assert.equal(box.getAttribute('aria-label'), 'Buscar una acción', 'the piece names it for the reader');
  assert.equal(box.querySelector('.ds-dialog-head'), null, 'no head');
  assert.equal(box.querySelector('.ds-dialog-body'), null, 'no body of its own');
  assert.equal(box.querySelector('.ds-dialog-actions'), null, 'no actions of its own');
  assert.ok(box.querySelector('input'), 'the caller draws what is inside');
});

test('ScreenFailed: the whole screen is an EmptyPane, with the reload in front', async () => {
  const { ScreenFailed } = await import('../web/src/components/ErrorBoundary.tsx');
  const { t } = await import('../web/src/store.ts');
  await act(async () => { render(h(ScreenFailed, { whole: false }), root); });
  await ticks();
  const pane = root.querySelector('.ds-empty-pane');
  assert.ok(pane, 'the failed screen is the empty pane');
  assert.equal(text(pane!.querySelector('h2')), t.value('page.failed'));
  assert.equal(text(pane!.querySelector('.ds-empty-pane-body')), t.value('page.failedHint'));
  const reload = pane!.querySelector('button');
  assert.equal(text(reload), t.value('page.reload'));
  assert.equal(document.activeElement, reload, 'the reload has the focus');
});

test('Dialog: the X is named in the page\'s language by default', async () => {
  const { appState } = await import('../web/src/store.ts');
  const { stateOf } = await import('./web-dom.ts');
  appState.value = stateOf({ lang: 'en' });
  await act(async () => {
    render(h(Dialog, { title: 'Close the session', children: h('p', {}, 'Body'), onClose: () => {} }), root);
  });
  assert.equal(root.querySelector('.ds-dialog-head button')?.getAttribute('aria-label'), 'Close');
  appState.value = null;
});
