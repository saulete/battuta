import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn, type Page } from './browser.ts';

/**
 * La página de una tarea en un navegador de verdad: el brief largo se lee en la letra de la
 * interfaz, la columna de datos mide 260 y sigue a la vista, y en el teléfono se pliega en «Datos».
 * El perfil de Oficina enseña la misma página, sin nada de desarrollo de más.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const longBrief = `## Qué hay que revisar

La tienda quiere cambiar las condiciones del contrato de mantenimiento antes del **lunes 14**. Hay que leer el documento entero, compararlo con lo que ya está firmado y dejar una propuesta que se pueda enviar sin reescribirla.

### Lo que ya sabemos

- El precio base sube un 8 %, pero el soporte de urgencias pasa de 4 a 2 horas.
- La cláusula 7.3 cambia la forma de renovar: ya no hay aviso automático, hay que pedirlo.
- El anexo de datos personales no menciona los proveedores que están fuera de la UE.
- La persona de contacto es Marta; responde mejor por la mañana.

### Lo que hay que entregar

1. Una tabla con las condiciones antiguas y las nuevas, cláusula por cláusula.
2. Los tres cambios que no se pueden aceptar, con su motivo y una alternativa concreta.
3. Un correo corto para Marta, en español y en inglés, con la propuesta.

> El contrato anterior está en Ficheros, en la carpeta del proyecto. La versión nueva llegó el martes y tiene comentarios en los márgenes.

Cuando esté, enlaza el documento y no cierres la tarea: la revisa una persona.`;

test('the task page: long brief, sticky side column, phone fold and Office', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const created = (await (await s.post('/api/tasks', { text: 'Revisar el contrato de la tienda', project, group: 'today' })).json()) as { id: string };
    await s.post(`/api/tasks/${created.id}`, { brief: `${longBrief}\n\n${longBrief}`, criteria: '- [ ] La tabla compara todas las cláusulas\n- [ ] Hay tres cambios con alternativa' });

    await signIn(page, s);
    await goTo(page, `#/tasks/${created.id}`);
    await page.waitFor('document.querySelector(".bt-task-page .ds-page-aside")', 'the task page');

    const desktop = await page.eval<{ inner: number; aside: number; prose: string; font: string; h1: string; dom: boolean; left: boolean; gap: number }>(`(() => {
      const page = document.querySelector('.bt-task-page');
      const prose = page.querySelector('.ds-prose');
      const aside = page.querySelector('.ds-page-aside');
      const body = page.querySelector('.ds-page-body');
      const sheets = [...page.querySelectorAll('.ds-page-aside-content > .ds-sheet')];
      const a = aside.getBoundingClientRect();
      const b = body.getBoundingClientRect();
      return {
        inner: Math.round(page.querySelector('.ds-page-inner').getBoundingClientRect().width),
        aside: Math.round(a.width),
        prose: prose.className,
        font: getComputedStyle(prose).fontSize,
        h1: page.querySelector('h1')?.textContent ?? '',
        dom: !!(aside.compareDocumentPosition(body) & Node.DOCUMENT_POSITION_FOLLOWING),
        left: a.left > b.left,
        gap: Math.round(sheets[1].getBoundingClientRect().top - sheets[0].getBoundingClientRect().bottom),
      };
    })()`);
    assert.equal(desktop.inner, 1038, 'the page is 760 + the gap + the 260 column');
    assert.equal(desktop.aside, 260, 'the column measures 260');
    assert.equal(desktop.dom, true, 'the side column comes before the body in the DOM');
    assert.equal(desktop.left, true, 'on a wide screen the side column is on the right');
    assert.equal(desktop.gap, 18, 'the sheets of the side column keep the page gap');
    assert.ok(desktop.prose.includes('ds-prose'), 'the brief is interface prose');
    assert.equal(desktop.font, '14.5px', 'the brief is read at 14.5, never the reading face');
    assert.equal(desktop.h1, 'Revisar el contrato de la tienda');

    // Measured from where the column sticks (its own CSS top), not from fixed scrolls: how tall what is
    // above it comes out depends on the machine's fonts.
    const sticky = await page.eval<{ a: number; b: number; room: boolean }>(`(() => {
      const screen = document.querySelector('main .screen');
      const aside = document.querySelector('.bt-task-page .ds-page-aside');
      screen.scrollTop = 0;
      const sticksAt = Math.ceil(aside.getBoundingClientRect().top - screen.getBoundingClientRect().top - (parseFloat(getComputedStyle(aside).top) || 0)) + 10;
      screen.scrollTop = sticksAt;
      const a = Math.round(aside.getBoundingClientRect().top);
      screen.scrollTop = sticksAt + 90;
      const b = Math.round(aside.getBoundingClientRect().top);
      return { a, b, room: screen.scrollHeight - screen.clientHeight >= sticksAt + 90 };
    })()`);
    assert.equal(sticky.room, true, 'the brief is long enough to scroll past where the column sticks');
    assert.equal(sticky.a, sticky.b, 'the side column stays while the brief is scrolled');

    await page.setViewport(390, 844);
    await page.eval(`(() => { const s = document.querySelector('main .screen'); s.scrollTop = 0; return true; })()`);
    const folded = await page.eval<{ button: boolean; expanded: string | null; hidden: boolean; first: boolean }>(`(() => {
      const page = document.querySelector('.bt-task-page');
      const button = page.querySelector('.ds-page-fold');
      const content = page.querySelector('.ds-page-aside-content');
      const aside = page.querySelector('.ds-page-aside');
      const body = page.querySelector('.ds-page-body');
      return {
        button: !!button && getComputedStyle(button).display !== 'none',
        expanded: button?.getAttribute('aria-expanded') ?? null,
        hidden: getComputedStyle(content).display === 'none',
        first: aside.getBoundingClientRect().top < body.getBoundingClientRect().top,
      };
    })()`);
    assert.equal(folded.button, true, 'the phone shows the fold button');
    assert.equal(folded.expanded, 'false', 'it starts folded');
    assert.equal(folded.hidden, true, 'the data is not in the way');
    assert.equal(folded.first, true, 'on the phone the actions and the fold come before the brief');
    await page.click('Datos', '.bt-task-page');
    const open = await page.eval<{ expanded: string | null; hidden: boolean }>(`(() => {
      const page = document.querySelector('.bt-task-page');
      return {
        expanded: page.querySelector('.ds-page-fold')?.getAttribute('aria-expanded') ?? null,
        hidden: getComputedStyle(page.querySelector('.ds-page-aside-content')).display === 'none',
      };
    })()`);
    assert.equal(open.expanded, 'true');
    assert.equal(open.hidden, false, 'pressing it unfolds the data');

    await page.setViewport(1440, 900);
    await s.post('/api/modules/profile', { profile: 'office' });
    assert.equal((await s.get<{ profile: string }>('/api/modules')).profile, 'office');
    await page.goto(s.base);
    await goTo(page, `#/tasks/${created.id}`);
    await page.waitFor('document.querySelector(".bt-task-page")', 'the task page in Office');
    assert.equal(await page.eval<string>(`document.querySelector('.bt-task-page h1')?.textContent ?? ''`), 'Revisar el contrato de la tienda');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});


test('the copied link of a subtask opens the subtask, also in another tab', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    const main = (await (await s.post('/api/tasks', { text: 'La principal', project })).json()) as { id: string };
    const { slice } = (await (await s.post(`/api/tasks/${main.id}/slices`, { text: 'La subtarea' })).json()) as { slice: { id: string } };

    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');
    await page.mouseClick(`[data-task="${main.id}"] .tk-subtasks-toggle`);
    await page.waitFor(`!!document.querySelector('.tk-table [data-task="${slice.id}"]')`, 'the subtask under its principal');

    // What the page would put in the clipboard: the person's click, with a stand-in clipboard.
    await page.eval(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copiedLink = text; } } }); true`);
    await page.mouseClick(`[data-task="${slice.id}"] .ds-action-trigger`);
    await page.waitFor(`[...document.querySelectorAll('[data-task="${slice.id}"] [role="menuitem"]')].some((b) => b.textContent.trim() === 'Copiar enlace')`, 'the «Copiar enlace» action');
    await page.click('Copiar enlace', `[data-task="${slice.id}"]`);
    const copied = await page.waitFor<string>('window.__copiedLink', 'the address copied');
    const where = await page.eval<{ origin: string; pathname: string }>('({ origin: location.origin, pathname: location.pathname })');
    assert.equal(copied, `${where.origin}${where.pathname}#/tasks/${slice.id}`, 'the full address of the subtask');
    await page.waitFor(`document.querySelector('.toast-main')?.textContent?.includes('Enlace copiado')`, 'the «Enlace copiado» notice');
    assert.equal(await page.eval<boolean>(`document.activeElement === document.querySelector('[data-task="${slice.id}"] .ds-action-trigger')`), true, 'the focus stays on the row\'s «···»');

    // The same address opened as another page (a new tab starts from no page): it arrives at the subtask.
    await page.goto('about:blank');
    await page.goto(copied);
    await page.waitFor(`location.hash === '#/tasks/${slice.id}' && document.querySelector('.bt-task-page h1')?.textContent === 'La subtarea'`, 'the subtask page from the copied address');

    // Without a clipboard, the page leaves the link selected in a dialog and gives the focus back.
    await page.eval(`Object.defineProperty(navigator, 'clipboard', { configurable: true, value: undefined }); true`);
    await page.mouseClick(`#tp-copy-${slice.id}`);
    await page.waitFor('document.querySelector(".ds-dialog input")', 'the dialog of the failed copy');
    const fallback = await page.eval<{ value: string; focused: boolean; selected: boolean }>(`(() => {
      const input = document.querySelector('.ds-dialog input');
      const copy = document.querySelector('#tp-copy-${slice.id}');
      return { value: input.value, focused: document.activeElement === input, selected: input.selectionStart === 0 && input.selectionEnd === input.value.length && !!copy };
    })()`);
    assert.equal(fallback.value, copied);
    assert.equal(fallback.focused, true, 'the link takes the focus');
    assert.equal(fallback.selected, true, 'the whole link is selected');
    await page.click('Cerrar', '.ds-dialog');
    await page.waitFor('!document.querySelector(".ds-dialog")', 'the dialog closed');
    await page.waitFor(`document.activeElement === document.querySelector('#tp-copy-${slice.id}')`, 'the focus back on «Copiar enlace»');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});


test('the list scroll comes back after the task page and after forward and back', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 900);
  const page = b.page;
  try {
    const project = await s.project('proyecto');
    for (let i = 0; i < 40; i++) {
      const r = await s.post('/api/tasks', { text: `Tarea ${String(i + 1).padStart(2, '0')}`, project });
      assert.equal(r.ok, true);
    }
    await signIn(page, s);
    await goTo(page, '#/tasks');
    await page.waitFor('document.querySelector(".tk-table")', 'the table');

    const before = await page.eval<number>(`(() => { const s = document.querySelector('main .screen'); s.scrollTop = 900; return s.scrollTop; })()`);
    assert.ok(before >= 900, `the list scrolls: ${before}`);
    const opened = await page.eval<boolean>(`(() => {
      const el = [...document.querySelectorAll('.tk-table-row .tk-open')].find((x) => {
        const r = x.getBoundingClientRect();
        return r.top > 100 && r.bottom < window.innerHeight - 100;
      });
      if (!el) return false;
      el.click();
      return true;
    })()`);
    assert.equal(opened, true, 'a visible row opens its task');
    await page.waitFor('document.querySelector(".bt-task-page")', 'the task page');
    await page.mouseClick('.bt-task-page .ds-page-back');
    await page.waitFor('document.querySelector(".tk-table")', 'the list again');
    await page.waitFor(`Math.abs(document.querySelector('main .screen').scrollTop - 900) < 2`, 'the list scroll after closing');
    await page.eval('history.forward()');
    await page.waitFor('document.querySelector(".bt-task-page")', 'the task page after forward');
    await page.eval('history.back()');
    await page.waitFor(`document.querySelector('.tk-table') && Math.abs(document.querySelector('main .screen').scrollTop - 900) < 2`, 'the list scroll after forward and back');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
