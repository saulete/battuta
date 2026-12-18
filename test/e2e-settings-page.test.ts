import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';

/**
 * Ajustes: the group menu is the desk's, and the group picker is the phone's, at the system's 900
 * cut. Each group opens its first section and paints its tabs above the content; a group with one
 * section paints no bar. «Estado» keeps its place at the end of the menu and of the picker.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

test('Ajustes: groups on the desk, the picker on the phone, and tabs that do not stack history', { skip, timeout: 180_000 }, async () => {
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1280, 860);
  const page = b.page;
  try {
    await signIn(page, s);
    await goTo(page, '#/settings/models');
    await page.waitFor(`!!document.querySelector('.st-page .ds-page-title') && !!document.querySelector('.st-nav')`, 'Ajustes on the desk');

    // The desk: the group menu, no picker, and no empty tools row under the title.
    assert.equal(await page.eval<boolean>(`!!document.querySelector('.st-mobile-nav')`), false, 'no picker on the desk');
    assert.equal(await page.eval<boolean>(`!!document.querySelector('.ds-page-tools')`), false, 'no empty tools row on the desk');
    assert.notEqual(await page.eval<string>(`getComputedStyle(document.querySelector('.st-nav')).display`), 'none', 'the menu is visible');
    assert.equal(await page.eval<string>(`document.querySelector('.st-page .ds-page-title')?.textContent`), 'IA', 'the title is the group\'s name');
    // Not a server: Servidor has nothing visible, so the desk shows the other eight groups.
    assert.equal(await page.eval<number>(`document.querySelectorAll('.st-nav .nav-item:not(.st-status)').length`), 8, 'one entry per group');
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('.ds-page-tabs [role="tab"]')].map((t) => t.textContent.trim())`), ['Modelos', 'Niveles', 'Asistentes y proveedores'], 'the group\'s tabs');
    const advanced = await page.eval<{ collapsed: boolean; hidden: boolean; items: string[] }>(`(() => {
      const fold = document.querySelector('.st-advanced .ds-sheet-fold');
      const body = fold && document.getElementById(fold.getAttribute('aria-controls'));
      return { collapsed: fold?.getAttribute('aria-expanded') === 'false', hidden: body?.hidden === true,
        items: body ? [...body.querySelectorAll('button')].map((t) => t.textContent.trim()) : [] };
    })()`);
    assert.deepEqual(advanced, { collapsed: true, hidden: true, items: ['Sesiones coordinadoras'] }, 'the advanced section folded beside them');

    // A tab keeps the section's address; the title stays the group's.
    await page.click('Niveles', '.ds-page-tabs');
    await page.waitFor(`location.hash === '#/settings/levels' && document.querySelector('.st-page .ds-page-title')?.textContent === 'IA' && document.querySelector('.ds-page-tab.is-active')?.textContent.trim() === 'Niveles'`, 'Niveles from the tabs');

    // A group in the desk's menu opens its first tab: «General» opens Apariencia e idioma.
    await page.click('General', '.st-nav');
    await page.waitFor(`location.hash === '#/settings/appearance' && document.querySelector('.st-page .ds-page-title')?.textContent === 'General' && document.querySelector('.ds-page-tab.is-active')?.textContent.trim() === 'Apariencia e idioma'`, 'General from the menu');

    // A page opened fresh, as another tab or an old bookmark, with a section's own address: it still works.
    // The mark is gone once the reloaded page answers, so the wait is not already true before reloading.
    await goTo(page, '#/settings/levels');
    await page.waitFor(`location.hash === '#/settings/levels' && document.querySelector('.ds-page-tab.is-active')?.textContent.trim() === 'Niveles'`, 'Niveles before the reload');
    await page.eval('window.__beforeReload = true; setTimeout(() => location.reload(), 0); true');
    await page.waitFor(`!window.__beforeReload && location.hash === '#/settings/levels' && document.querySelector('.st-page .ds-page-title')?.textContent === 'IA' && document.querySelector('.ds-page-tab.is-active')?.textContent.trim() === 'Niveles'`, 'Niveles from a fresh page');

    // A group is a step, a tab replaces the step: from Status, General, then Datos, then two arrows to
    // Copia de seguridad; «×» goes back to General, and once more to Status, not through the tabs.
    await goTo(page, '#/status');
    await page.waitFor(`!!document.querySelector('.st-status-page')`, 'Status before Ajustes');
    await page.eval(`location.hash = '#/settings/appearance'`);
    await page.waitFor(`location.hash === '#/settings/appearance' && !!document.querySelector('.st-page .ds-page-tabs')`, 'Apariencia from its address');
    await page.click('Datos', '.st-nav');
    await page.waitFor(`location.hash === '#/settings/trash' && document.querySelector('.st-page .ds-page-title')?.textContent === 'Datos'`, 'Datos from the menu');
    await page.eval(`document.querySelector('.ds-page-tabs [role="tab"]').focus()`);
    await page.key('ArrowRight');
    await page.waitFor(`location.hash === '#/settings/history' && document.querySelector('.ds-page-tab.is-active')?.textContent.trim() === 'Historial'`, 'the next tab with the arrow');
    await page.key('ArrowRight');
    await page.waitFor(`location.hash === '#/settings/backup' && document.querySelector('.ds-page-tab.is-active')?.textContent.trim() === 'Copia de seguridad'`, 'another tab with the arrow');
    await page.click('Cerrar', '.st-page');
    await page.waitFor(`location.hash === '#/settings/appearance' && document.querySelector('.st-page .ds-page-title')?.textContent === 'General'`, '× back to the group before, not through the tabs');
    await page.click('Cerrar', '.st-page');
    await page.waitFor(`location.hash === '#/status' && !!document.querySelector('.st-status-page')`, '× back to Status, without a group change');

    // The phone: the picker, not the menu; a group, then Estado.
    await page.setViewport(390, 844);
    await page.touch();
    await goTo(page, '#/settings/models');
    await page.waitFor(`!!document.querySelector('.st-mobile-nav') && getComputedStyle(document.querySelector('.st-nav')).display === 'none'`, 'the picker on the phone');
    assert.equal(await page.eval<boolean>(`!!document.querySelector('.ds-page-tools')`), true, 'the picker has its row on the phone');
    await page.eval(`(() => {
      const i = document.querySelector('#st-mobile-section');
      i.value = 'general';
      i.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.waitFor(`location.hash === '#/settings/appearance' && document.querySelector('.st-page .ds-page-title')?.textContent === 'General'`, 'General from the picker');
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('.ds-page-tabs [role="tab"]')].map((t) => t.textContent.trim())`), ['Apariencia e idioma', 'Avisos', 'Atajos', 'Módulos', 'Red'], 'the tabs sit under the picker');
    await page.click('Avisos', '.ds-page-tabs');
    await page.waitFor(`location.hash === '#/settings/notifications' && document.querySelector('.st-page .ds-page-title')?.textContent === 'General'`, 'a tab from the phone');
    await page.eval(`(() => {
      const i = document.querySelector('#st-mobile-section');
      i.value = '__status';
      i.dispatchEvent(new Event('change', { bubbles: true }));
    })()`);
    await page.waitFor(`location.hash === '#/status' && !!document.querySelector('.st-status-page')`, 'Estado from the picker');
    assert.equal(await page.eval<string>(`getComputedStyle(document.querySelector('.st-status-page .ds-page-title')).fontSize`), '22px', 'the title stays at 22 on the phone');
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
