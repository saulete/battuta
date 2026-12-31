import { test } from 'node:test';
import assert from 'node:assert/strict';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';
import { signedOutClaude } from './support/signed-out-claude.ts';

/**
 * Ajustes: the menu is the desk's, and the picker is the phone's, at the system's 900 cut. Each entry
 * is one page with its sections one after another; the rest is in «Avanzado», by theme and by its
 * search. «Estado» keeps its place at the end of the menu and of the picker.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

test('Ajustes: entries on the desk, the picker on the phone, and any option from the search of Avanzado', { skip, timeout: 180_000 }, async () => {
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
    const title = (name: string) => `document.querySelector('.st-page .ds-page-title')?.textContent === '${name}'`;
    assert.equal(await page.eval<boolean>(title('Asistente')), true, 'the title is the entry\'s name');
    // Not a server: Servidor has nothing visible.
    assert.deepEqual(await page.eval<string[]>(`[...document.querySelectorAll('.st-nav .nav-item:not(.st-status) .label')].map((x) => x.textContent)`), ['Asistente', 'Correo', 'Conectores', 'General', 'Permisos', 'Datos', 'Avanzado', 'Acerca de']);

    // An entry opens its page, with its first section's address.
    await page.click('General', '.st-nav');
    await page.waitFor(`location.hash === '#/settings/appearance' && ${title('General')}`, 'General from the menu');

    // An address of before, opened fresh as an old bookmark: its content, now inside Avanzado.
    // The mark is gone once the reloaded page answers, so the wait is not already true before reloading.
    await goTo(page, '#/settings/levels');
    await page.waitFor(`location.hash === '#/settings/levels' && ${title('Niveles')}`, 'Niveles before the reload');
    await page.eval('window.__beforeReload = true; setTimeout(() => location.reload(), 0); true');
    await page.waitFor(`!window.__beforeReload && location.hash === '#/settings/levels' && ${title('Niveles')}`, 'Niveles from a fresh page');
    assert.equal(await page.eval<string>(`document.querySelector('.st-nav [aria-current="page"] .label').textContent`), 'Avanzado');

    // The search of «Avanzado» finds an option that is not on the menu and leads to it: its page, in sight and focused.
    await page.click('Avanzado', '.st-nav');
    await page.waitFor(`location.hash === '#/settings/advanced' && !!document.querySelector('.st-advanced input[type="search"]')`, 'Avanzado');
    const search = (within: string, words: string) => page.eval(`(() => { const i = document.querySelector('${within} input[type="search"]'); i.focus(); i.value = '${words}'; i.dispatchEvent(new Event('input', { bubbles: true })); })()`);
    const inSight = (what: string) => `(() => { const r = (${what})?.getBoundingClientRect(); return !!r && r.top >= 0 && r.bottom <= innerHeight; })()`;
    await search('.st-advanced', 'actualizar aplicación');
    await page.waitFor(`document.querySelector('.st-advanced a.ds-row')?.getAttribute('href') === '#/settings/modules?option=modules.appUpdate'`, 'updating an app found first');
    await page.mouseClick('.st-advanced a.ds-row');
    await page.waitFor(`location.hash.startsWith('#/settings/modules') && ${title('Módulos y aplicaciones')}`, 'the page of the modules');
    await page.waitFor(inSight(`document.querySelector('.st-found')`), 'the option in sight');
    await page.eval('history.back()');
    await page.waitFor(`document.querySelector('.st-advanced input[type="search"]')?.value === 'actualizar aplicación' && document.activeElement?.getAttribute('href') === '#/settings/modules?option=modules.appUpdate'`, 'back to the search as it was, on that row');

    // The one of the menu, from any page: ordinary words, and Escape clears them before it closes Ajustes.
    await search('.st-nav', 'modo oscuro');
    await page.mouseClick('.st-nav a.ds-row');
    await page.waitFor(`${title('General')} && document.activeElement?.closest('[role="radiogroup"]')?.getAttribute('aria-label') === 'Tema'`, 'the theme, with the keyboard on it');
    await page.eval(`document.querySelector('.st-nav input[type="search"]').focus()`);
    await page.key('Escape');
    await page.waitFor(`document.querySelector('.st-nav input[type="search"]').value === '' && !document.querySelector('.st-nav a.ds-row') && ${title('General')}`, 'the menu again');

    // A block further down stays in sight once what is above it has come.
    await goTo(page, '#/settings/trash');
    await page.waitFor(`!!document.querySelector('#st-backup input') && document.activeElement?.id === 'st-trash-title'`, 'the backup drawn above');
    assert.equal(await page.eval<boolean>(inSight(`document.querySelector('#st-trash-title')`)), true, 'Papelera in sight');
    await goTo(page, '#/settings/demo');
    await page.waitFor(`document.querySelector('#st-demo')?.contains(document.activeElement) && ${inSight('document.activeElement')}`, 'the demo project, on its title');

    // «×» goes back a step at a time, out of Ajustes at the end.
    await goTo(page, '#/status');
    await page.waitFor(`!!document.querySelector('.st-status-page')`, 'Status before Ajustes');
    await page.eval(`location.hash = '#/settings/appearance'`);
    await page.waitFor(`${title('General')}`, 'General from its address');
    await page.click('Datos', '.st-nav');
    await page.waitFor(`location.hash === '#/settings/backup' && ${title('Datos')}`, 'Datos from the menu');
    await page.click('Cerrar', '.st-page');
    await page.waitFor(`location.hash === '#/settings/appearance' && ${title('General')}`, '× back to the entry before');
    await page.click('Cerrar', '.st-page');
    await page.waitFor(`location.hash === '#/status' && !!document.querySelector('.st-status-page')`, '× back to Status');

    // The phone: the picker, not the menu; an entry, then Estado.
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

test('nothing ready: «Entrar en Claude Code» leads to the key\'s field with a real click', { skip, timeout: 120_000 }, async () => {
  const s = await browserApp({}, {}, async (dir) => ({ BATTUTA_CLAUDE_PATH: await signedOutClaude(dir) }));
  const b = await openBrowser(chrome!, s.dir, 1280, 600);
  const page = b.page;
  try {
    await signIn(page, s);
    await goTo(page, '#/settings/models');
    // OpenCode's row loads apart, above the models: wait for it before pressing something below it.
    await page.waitFor(`!!document.querySelector('#claude-code-switch') && !!document.querySelector('#opencode-switch')`, 'both assistants loaded');
    const label = 'Entrar en Claude Code';
    await page.waitFor(`[...document.querySelectorAll('#st-models button')].some((x) => x.textContent === '${label}')`, 'no assistant ready');
    await page.eval(`[...document.querySelectorAll('#st-models button')].find((x) => x.textContent === '${label}').id = 'press-me'`);
    for (const time of ['first', 'again']) {
      await page.mouseClick('#press-me');
      await page.waitFor(`document.activeElement?.id === 'entry-key' && document.activeElement.type === 'password'
        && (() => { const r = document.activeElement.getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight; })()`, `the key's field in sight, with the keyboard (${time})`);
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await b.close();
    await s.close();
  }
});
