import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, DEFAULT_WEB_ROOT } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MemorySecrets } from './support/mail-service.ts';
import { findChrome } from './chrome.ts';
import { openBrowser } from './browser.ts';
import { tempDir } from './helpers.ts';

/**
 * Correo's scrolls, in a real browser: the window never scrolls; the folders, the list and the
 * thread each have their own scroll; and an HTML body grows to its content instead of carrying a
 * fixed inner scroll that competes with the thread. Desktop and phone, with many folders and a long
 * newsletter.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const NEWSLETTER = '<table width="600" cellpadding="0" cellspacing="0" border="0" style="width:100%;max-width:600px;margin:0 auto;border-collapse:collapse;background-color:#f4f4f4">'
  + '<tr><td style="padding:24px 32px;background-color:#1d3557;color:#ffffff;font-family:Arial,sans-serif;font-size:24px;text-align:center"><h1 style="margin:0;font-size:28px;color:#ffffff">Novedades de marzo</h1></td></tr>'
  + Array.from({ length: 24 }, (_, i) => `<tr><td style="padding:12px 32px;color:#333333;font-family:Arial,sans-serif;font-size:15px;line-height:1.6"><p style="margin:0 0 8px">Párrafo ${i + 1}: una newsletter larga con tabla, colores, márgenes y tipografía para ver el scroll del cuerpo.</p></td></tr>`).join('')
  + '</table>';

const WITH_IMAGES = '<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.6">'
  + '<p style="margin:0 0 12px">Una foto remota antes del texto.</p>'
  + '<img src="https://example.com/foto.png" width="600" alt="Foto remota">'
  + '<p style="margin:12px 0 0">Y un párrafo después de la imagen.</p></div>';

test('Correo: one scroll per panel, and the HTML body grows instead of scrolling inside its frame', { skip, timeout: 300_000 }, async () => {
  const { dir, cleanup } = await tempDir('battuta-mail-scroll-');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done', modules: { profile: 'development', overrides: {} } }));
  const secrets = new MemorySecrets();
  await secrets.set('mail.a1', Buffer.from('secreto').toString('base64url'));
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
      smtp: { host: '127.0.0.1', port: 1, tls: 'plain' },
      aliases: [],
    }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: DEFAULT_WEB_ROOT, engine: new FakeEngine(), mailOn: true, secrets,
  });
  let raw: SqliteDataStore | null = null;
  let browser: Awaited<ReturnType<typeof openBrowser>> | null = null;
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const open = async (): Promise<string> => ((await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string }).code;
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: await open() }) })).json()) as { session: string };
    await fetch(`${base}/api/demo-project/answer`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: '{}' });
    const link = await open();

    raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
    const data = guardDataStore(raw, app.principal);
    const store = new MailStore({ store: data, person: app.principal });
    await store.open();
    const now = Date.now();
    const folders = [
      { account: 'a1', name: 'INBOX', flags: [], delimiter: '/', role: 'inbox', parent: null, depth: 0, display: 'INBOX', selectable: true, synced: true, unseen: 2 },
      ...Array.from({ length: 32 }, (_, i) => ({
        account: 'a1', name: `Carpeta ${String(i + 1).padStart(2, '0')}`, flags: [], delimiter: '/', role: null, parent: null, depth: 0,
        display: `Carpeta ${String(i + 1).padStart(2, '0')}`, selectable: true, synced: i < 4, unseen: i === 31 ? 5 : 0,
        uidNext: 0, uidValidity: 0, highestModSeq: null, seenAt: now,
      })),
    ];
    await store.saveFolders('a1', folders.map((f) => ({ node: f as never, synced: f.synced, unseen: f.unseen })));
    const messages: MailStoredMessage[] = [
      {
        account: 'a1', folder: 'INBOX', uid: 1, uidValidity: 1,
        messageId: '<news@example.com>', inReplyTo: null, references: null,
        date: now, receivedAt: now, from: { name: 'Bea', address: 'bea@example.net' }, to: [{ name: 'Ana', address: 'ana@example.com' }], cc: [],
        subject: 'Newsletter de marzo', snippet: 'Novedades del mes.', text: 'Novedades del mes.',
        html: NEWSLETTER, attachments: [], hasAttachments: false, size: 2000,
        category: 'important', important: true, classify: 'done',
      },
      ...Array.from({ length: 55 }, (_, i) => ({
        account: 'a1', folder: 'INBOX', uid: i + 2, uidValidity: 1,
        messageId: `<m${i}@example.com>`, inReplyTo: null, references: null,
        date: now - (i + 1) * 60_000, receivedAt: now - (i + 1) * 60_000,
        from: { name: 'Remitente', address: 'r@example.net' }, to: [{ name: 'Ana', address: 'ana@example.com' }], cc: [],
        subject: `Correo ${i + 1}`, snippet: 'Un fragmento del correo para la lista.', text: 'Hola.',
        html: null, attachments: [], hasAttachments: false, size: 100,
        category: 'normal', important: false, classify: 'done',
      })),
      {
        account: 'a1', folder: 'INBOX', uid: 57, uidValidity: 1,
        messageId: '<photo@example.com>', inReplyTo: null, references: null,
        date: now - 2_000, receivedAt: now - 2_000, from: { name: 'Bea', address: 'bea@example.net' }, to: [{ name: 'Ana', address: 'ana@example.com' }], cc: [],
        subject: 'Foto remota', snippet: 'Una foto remota.', text: 'Una foto remota.',
        html: WITH_IMAGES, attachments: [], hasAttachments: false, size: 2000,
        category: 'normal', important: false, classify: 'done',
      },
    ];
    for (let at = 0; at < messages.length; at += 20) {
      const part = messages.slice(at, at + 20);
      await store.writeBatch('a1', 'INBOX', part, { uidValidity: 1, lastUid: at + part.length, baselineAt: 1, lastSyncAt: 1 });
    }

    browser = await openBrowser(chrome!, dir, 1280, 860);
    const page = browser.page;
    await page.goto(`${base}/#c=${link}&to=mail`);
    await page.eval(`window.__cspViolations = []; document.addEventListener('securitypolicyviolation', (e) => { window.__cspViolations.push({ directive: e.effectiveDirective, blocked: e.blockedURI }); }); true`);
    await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row')`, 'the mail rows');
    await page.waitFor(`!!document.querySelector('.bt-mail-nav .bt-mail-nav-account .ds-row')`, 'the folders');

    const windowStill = async (where: string): Promise<void> => {
      const w = await page.eval<{ y: number; doc: number; inner: number }>(`({ y: Math.round(scrollY), doc: document.documentElement.scrollHeight, inner: innerHeight })`);
      assert.equal(w.y, 0, `${where}: the window did not scroll`);
      assert.ok(w.doc <= w.inner, `${where}: the document is ${w.doc}px in a ${w.inner}px window`);
    };

    // Desktop: the folders and the list scroll on their own; the last folder is reachable.
    await windowStill('desktop list');
    const nav = await page.eval<{ overflow: string; scrollH: number; clientH: number; lastVisible: boolean; beyond: number }>(`(() => {
      const nav = document.querySelector('.ds-md-nav .bt-mail-nav');
      const rows = [...nav.querySelectorAll('.bt-mail-nav-account .ds-row')];
      const last = rows.find((r) => r.textContent.includes('Carpeta 32'));
      nav.scrollTop = nav.scrollHeight;
      const r = last.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      return {
        overflow: getComputedStyle(nav).overflowY, scrollH: nav.scrollHeight, clientH: nav.clientHeight,
        lastVisible: r.bottom <= n.bottom + 1 && r.top >= n.top - 1,
        beyond: rows.filter((row) => row.textContent.includes('Sin contenido')).length,
      };
    })()`);
    assert.ok(nav.overflow === 'auto' || nav.overflow === 'scroll', 'the navigation column scrolls');
    assert.ok(nav.scrollH > nav.clientH, `the folders column overflows (${nav.scrollH} > ${nav.clientH})`);
    assert.equal(nav.lastVisible, true, 'the last folder is reachable in the column');
    assert.equal(nav.beyond, 28, 'the 28 folders outside the cap show without content');

    await page.eval(`[...document.querySelectorAll('.bt-mail-tabs button')].find((b) => b.textContent.includes('Todos'))?.click()`);
    await page.waitFor(`document.querySelectorAll('.bt-mail-rows .ds-row').length >= 50`, 'every row in Todo');
    const list = await page.eval<{ overflow: string; scrollH: number; clientH: number; moved: boolean }>(`(() => {
      const body = document.querySelector('.bt-mail-listbody');
      body.scrollTop = 300;
      return { overflow: getComputedStyle(body).overflowY, scrollH: body.scrollHeight, clientH: body.clientHeight, moved: body.scrollTop > 0 };
    })()`);
    assert.ok(list.overflow === 'auto' || list.overflow === 'scroll', 'the list scrolls on its own');
    assert.ok(list.scrollH > list.clientH && list.moved, 'the list scrolls through its rows');
    await windowStill('after scrolling the list');

    // The thread: the frame grows to the newsletter, so the thread's scroll holds all of it.
    await page.eval(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].find((r) => r.textContent.includes('Newsletter de marzo'))?.click()`);
    await page.waitFor(`location.hash.startsWith('#/mail/') && !!document.querySelector('.bt-mail-reader .bt-mail-frame')`, 'the thread with its frame');
    await page.waitFor(`document.querySelector('.bt-mail-frame').getBoundingClientRect().height > 1000`, 'the frame measured to its content');
    const thread = await page.eval<{ frame: number; frameStyle: string; rOverflow: string; rScrollH: number; rClientH: number; rMoved: boolean }>(`(() => {
      const frame = document.querySelector('.bt-mail-frame');
      const r = document.querySelector('.bt-mail-rscroll');
      const before = { frame: Math.round(frame.getBoundingClientRect().height), frameStyle: frame.getAttribute('style') ?? '', rOverflow: getComputedStyle(r).overflowY, rScrollH: r.scrollHeight, rClientH: r.clientHeight, rMoved: false };
      r.scrollTop = 250;
      return { ...before, rMoved: r.scrollTop > 0 };
    })()`);
    assert.ok(thread.frame > 1000, `the frame is as tall as the newsletter (${thread.frame})`);
    assert.match(thread.frameStyle, /height:\s*\d{4,}px/, 'the frame height comes from the measured body');
    assert.ok(thread.rOverflow === 'auto' || thread.rOverflow === 'scroll', 'the thread scrolls on its own');
    assert.ok(thread.rScrollH > thread.rClientH && thread.rMoved, 'the thread scrolls through the email');
    await windowStill('desktop thread');
    await page.eval(`document.querySelector('.bt-mail-back')?.click()`);
    await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row')`, 'the list back');

    // A body with remote images shown keeps the bounded fallback: the page's CSP would stop its
    // measurement copy from loading them and give a shorter height than the visible frame.
    await page.eval(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].find((r) => r.textContent.includes('Foto remota'))?.click()`);
    await page.waitFor(`location.hash.startsWith('#/mail/') && !!document.querySelector('.bt-mail-reader .bt-mail-frame')`, 'the thread with a remote image');
    await page.click('Mostrar imágenes', '.bt-mail-reader');
    await page.waitFor(`(() => { const f = document.querySelector('.bt-mail-frame'); return !!f && /images=1/.test(f.src); })()`, 'the frame with images shown');
    await page.waitFor(`performance.getEntriesByType('resource').some((e) => e.initiatorType === 'fetch' && e.name.includes('/api/mail/body/') && e.name.includes('images=1') && e.responseEnd > 0)`, 'the body fetched with images for its measurement');
    await page.eval(`new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))`);
    const imageThread = await page.eval<{ unmeasured: boolean; style: string; height: number; fallback: number; src: string; csp: unknown[] }>(`(() => {
      const frame = document.querySelector('.bt-mail-frame');
      const probe = document.createElement('div');
      probe.className = 'bt-mail-frame is-unmeasured';
      document.body.append(probe);
      const fallback = Math.round(probe.getBoundingClientRect().height);
      probe.remove();
      return {
        unmeasured: frame.classList.contains('is-unmeasured'), style: frame.getAttribute('style') ?? '',
        height: Math.round(frame.getBoundingClientRect().height), fallback, src: frame.src,
        csp: window.__cspViolations ?? [],
      };
    })()`);
    assert.equal(imageThread.unmeasured, true, 'visible images keep the bounded fallback');
    assert.equal(imageThread.style, '', 'no measured height is applied to a body with visible images');
    assert.equal(imageThread.height, imageThread.fallback, 'the frame keeps the bounded height instead of a short measured one');
    assert.match(imageThread.src, /images=1/, 'the visible frame asks for the images');
    assert.deepEqual(imageThread.csp, [], 'the page CSP refuses no image of the measurement copy');
    assert.equal(page.errors.some((error) => /content security policy/i.test(error)), false, 'no CSP error in the console');
    await page.eval(`document.querySelector('.bt-mail-back')?.click()`);
    await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row')`, 'the list back from the image thread');

    // Phone: one pane at a time, the list and the drawer's folders scroll inside, and the thread too.
    await page.setViewport(390, 844);
    await page.waitFor(`!!document.querySelector('.bt-mail-mobile-head')`, 'the phone heading');
    await windowStill('phone list');
    const phoneList = await page.eval<{ scrollH: number; clientH: number; moved: boolean }>(`(() => {
      const body = document.querySelector('.bt-mail-listbody');
      body.scrollTop = 200;
      return { scrollH: body.scrollHeight, clientH: body.clientHeight, moved: body.scrollTop > 0 };
    })()`);
    assert.ok(phoneList.scrollH > phoneList.clientH && phoneList.moved, 'the phone list scrolls inside');

    await page.eval(`document.querySelector('.bt-mail-mobile-head button[aria-label="Carpetas"]')?.click()`);
    await page.waitFor(`!!document.querySelector('.ds-drawer .bt-mail-nav')`, 'the folders drawer');
    const drawer = await page.eval<{ navOverflow: string; navScrollH: number; navClientH: number; lastVisible: boolean; bodyScrollH: number; bodyClientH: number }>(`(() => {
      const body = document.querySelector('.ds-drawer-body');
      const nav = document.querySelector('.ds-drawer .bt-mail-nav');
      nav.scrollTop = nav.scrollHeight;
      const last = [...nav.querySelectorAll('.bt-mail-nav-account .ds-row')].find((r) => r.textContent.includes('Carpeta 32'));
      const r = last.getBoundingClientRect();
      const n = nav.getBoundingClientRect();
      return {
        navOverflow: getComputedStyle(nav).overflowY, navScrollH: nav.scrollHeight, navClientH: nav.clientHeight,
        lastVisible: r.bottom <= n.bottom + 1 && r.top >= n.top - 1,
        bodyScrollH: body.scrollHeight, bodyClientH: body.clientHeight,
      };
    })()`);
    assert.ok(drawer.navOverflow === 'auto' || drawer.navOverflow === 'scroll', 'the drawer folder list scrolls');
    assert.ok(drawer.navScrollH > drawer.navClientH && drawer.lastVisible, 'the last folder is reachable in the drawer');
    assert.ok(drawer.bodyScrollH <= drawer.bodyClientH + 1, 'the drawer around the folder list does not scroll');
    await windowStill('phone drawer');
    await page.eval(`document.querySelector('.ds-drawer-head button')?.click()`);
    await page.waitFor(`!document.querySelector('.ds-drawer')`, 'the drawer closed');

    await page.eval(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].find((r) => r.textContent.includes('Newsletter de marzo'))?.click()`);
    await page.waitFor(`location.hash.startsWith('#/mail/') && !!document.querySelector('.bt-mail-reader .bt-mail-frame')`, 'the phone thread');
    await page.waitFor(`document.querySelector('.bt-mail-frame').getBoundingClientRect().height > 1200`, 'the phone frame measured');
    const phoneThread = await page.eval<{ frame: number; rScrollH: number; rClientH: number; listShown: boolean; readerShown: boolean; backFocused: boolean }>(`(() => {
      const frame = document.querySelector('.bt-mail-frame');
      const r = document.querySelector('.bt-mail-rscroll');
      const list = document.querySelector('.ds-md-pane--list');
      const reader = document.querySelector('.ds-md-pane--detail');
      return {
        frame: Math.round(frame.getBoundingClientRect().height), rScrollH: r.scrollHeight, rClientH: r.clientHeight,
        listShown: getComputedStyle(list).display !== 'none', readerShown: getComputedStyle(reader).display !== 'none',
        backFocused: document.activeElement?.classList.contains('bt-mail-back') === true,
      };
    })()`);
    assert.ok(phoneThread.frame > 1200, `the phone frame is as tall as the newsletter (${phoneThread.frame})`);
    assert.ok(phoneThread.rScrollH > phoneThread.rClientH, 'the phone thread scrolls on its own');
    assert.equal(phoneThread.listShown, false, 'one pane at a time: the list hides');
    assert.equal(phoneThread.readerShown, true, 'the reader is shown');
    assert.equal(phoneThread.backFocused, true, 'the focus goes to the way back');
    await windowStill('phone thread');
  } finally {
    await browser?.close();
    await raw?.close();
    await app.close();
    await cleanup();
  }
});
