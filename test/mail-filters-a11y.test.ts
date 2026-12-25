import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, DEFAULT_WEB_ROOT } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { findChrome } from './chrome.ts';
import { openBrowser } from './browser.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * Ajustes › Avanzado › Filtros del correo in a real page: the list with a filter, its warning and its last run,
 * and «Crear filtro» over it. The document is checked with axe in both themes, at 1280 and 390.
 */
const chrome = await findChrome();
const built = await readFile(join(DEFAULT_WEB_ROOT, 'app.js')).then(() => true, () => false);
const skip = chrome && built ? false : chrome ? 'no built page (npm run build:web)' : 'no Chrome here';

test('axe: Filtros and «Crear filtro» have no violations (light and dark, desktop and phone)', { skip, timeout: 180_000 }, async () => {
  const { dir, cleanup } = await tempDir('battuta-mail-filters-axe-');
  const shots = join(process.cwd(), '.battuta-tmp', 'shots-filters');
  await mkdir(shots, { recursive: true });
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done', modules: { profile: 'development', overrides: {} } }));
  const now = Date.now();
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
      hiddenFolders: [], aliases: [], keepImported: 5_000, notices: 'important',
    }],
    filters: [{
      id: 'f-axe', name: 'Facturas de Bea', enabled: true, condition: { from: 'bea' },
      actions: [{ kind: 'read' }, { kind: 'star' }], createdAt: now - 120_000, lastRunAt: now - 60_000,
      lastRunCount: 3, warnedAt: 0, warnedFor: null,
    }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: DEFAULT_WEB_ROOT, engine: new FakeEngine(), mailOn: true,
  });
  let browser: Awaited<ReturnType<typeof openBrowser>> | null = null;
  let raw: SqliteDataStore | null = null;
  let threaded = '';
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    await fetch(`${base}/api/demo-project/answer`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: '{}' });
    const { code: link } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    // A message with the filter's record on it: the reader's line and its «Deshacer» pass axe too.
    raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
    const data = guardDataStore(raw, app.principal);
    const store = new MailStore({ store: data, person: app.principal });
    await store.open();
    const message: MailStoredMessage = {
      account: 'a1', folder: 'INBOX', uid: 1, uidValidity: 1,
      messageId: '<filtros-axe@example.com>', inReplyTo: null, references: null,
      date: now - 30_000, receivedAt: now - 30_000,
      from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
      subject: 'Factura de noviembre', snippet: 'Hola, Bea te pasa la factura.',
      text: 'Hola, Ana:\n\nTe paso la factura.', html: null,
      attachments: [], hasAttachments: false, size: 100, category: 'normal', important: false, classify: 'done', notified: true,
    };
    await store.writeBatch('a1', 'INBOX', [message], { uidValidity: 1, lastUid: 1, baselineAt: 1, lastSyncAt: 1 });
    const row = (await store.list('a1', { limit: 1 }))[0]!;
    threaded = row.id;
    await store.mark(row.id, {
      filterAt: now - 20_000, filterId: 'f-axe', filterName: 'Facturas de Bea',
      filterActions: JSON.stringify({
        actions: [{ kind: 'move', folder: 'Clientes' }, { kind: 'star' }],
        seenBefore: false, flaggedBefore: false, by: 'filter',
      }),
      filterSeen: false, filterUndone: false, actionBy: 'filter', actionAt: now - 20_000, trashedAt: 0,
    });
    browser = await openBrowser(chrome!, dir, 1280, 860);
    const page = browser.page;
    await page.goto(`${base}/#c=${link}&to=settings/mailFilters`);
    await page.waitFor(`!!document.querySelector('[data-mail-filters] .ds-row')`, 'the filters card');
    await page.waitFor(`[...document.querySelectorAll('[data-mail-filters] .ds-row')].some((r) => r.textContent.includes('Facturas de Bea'))`, 'the filter row');
    await page.eval(`document.querySelector('[data-mail-filters]')?.scrollIntoView({ block: 'start' })`);
    const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    await page.eval(axe);
    const runAxe = (context = 'document') => page.eval<{ id: string; nodes: { target: string[] }[] }[]>(`axe.run(${context}, {
      runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
      resultTypes: ['violations'],
    }).then((r) => r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => ({ target: n.target })) })))`);
    const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';
    const theme = async (scheme: 'light' | 'dark'): Promise<void> => {
      // As the system would say it: the page's theme follows the system, and a hand-written data-theme
      // was written back by the app whenever its state came again.
      assert.equal(await page.eval<boolean>(`document.documentElement.dataset.theme === 'system'`), true, 'the page follows the system');
      await page.colorScheme(scheme);
      await page.eval(frames);
      await until(() => page.eval<boolean>('document.getAnimations().every((a) => !(a instanceof CSSTransition) || a.playState !== "running")'), `the ${scheme} colours to finish changing`);
    };
    const view = async (width: number, height: number): Promise<void> => {
      await page.setViewport(width, height);
      await page.eval(frames);
    };
    for (const scheme of ['light', 'dark'] as const) {
      await theme(scheme);
      for (const [width, height, where] of [[1280, 860, 'desktop'], [390, 844, 'phone']] as const) {
        await view(width, height);
        const found = await runAxe(`document.querySelector('[data-mail-filters]')`);
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Filters card · ${scheme} · ${where}\n${JSON.stringify(found, null, 2)}`);
        await page.screenshot(join(shots, `filters-${scheme}-${width}.png`));
      }
    }
    await view(1280, 860);
    await theme('light');
    await page.eval(`[...document.querySelectorAll('[data-mail-filters] button')].find((b) => b.textContent.trim() === 'Crear filtro')?.click()`);
    await page.waitFor(`!!document.querySelector('.ds-dialog .bt-filter-form')`, 'the filter form');
    for (const scheme of ['light', 'dark'] as const) {
      await theme(scheme);
      for (const [width, height, where] of [[1280, 860, 'desktop'], [390, 844, 'phone']] as const) {
        await view(width, height);
        const found = await runAxe(`document.querySelector('.ds-dialog')`);
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Filter form · ${scheme} · ${where}\n${JSON.stringify(found, null, 2)}`);
        await page.screenshot(join(shots, `filter-form-${scheme}-${width}.png`));
      }
    }
    // The trash's yes, on screen: the count, «No» and «Sí, guardar».
    await view(1280, 860);
    await theme('light');
    await page.type('Nombre', 'A la Papelera');
    await page.type('De', 'bea');
    await page.eval(`[...document.querySelector('.ds-dialog').querySelectorAll('input[type="checkbox"]')][3].click()`);
    await page.eval(frames);
    await page.eval(`[...document.querySelectorAll('.ds-dialog button')].find((b) => b.textContent.trim() === 'Guardar')?.click()`);
    await page.waitFor(`!!document.querySelector('.ds-dialog .mst-note.is-warn')`, 'the trash confirmation');
    for (const scheme of ['light', 'dark'] as const) {
      await theme(scheme);
      for (const [width, height, where] of [[1280, 860, 'desktop'], [390, 844, 'phone']] as const) {
        await view(width, height);
        await page.eval(`document.querySelector('.ds-dialog .mst-note.is-warn')?.scrollIntoView({ block: 'center' })`);
        await page.eval(frames);
        const found = await runAxe(`document.querySelector('.ds-dialog')`);
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Trash confirmation · ${scheme} · ${where}\n${JSON.stringify(found, null, 2)}`);
        await page.screenshot(join(shots, `filter-confirm-${scheme}-${width}.png`));
      }
    }
    await view(1280, 860);
    await theme('light');
    await page.eval(`[...document.querySelectorAll('.ds-dialog button')].find((b) => b.textContent.trim() === 'No')?.click()`);
    await page.eval(frames);
    await page.eval(`[...document.querySelectorAll('.ds-dialog button')].find((b) => b.textContent.trim() === 'Cancelar')?.click()`);
    await page.waitFor(`!document.querySelector('.ds-dialog')`, 'the filter form closed');

    // The reader of a message a filter touched: its line, with «Deshacer».
    await page.eval(`location.hash = ${JSON.stringify(`#/mail/${encodeURIComponent(threaded)}`)}`);
    await page.waitFor(`!!document.querySelector('.bt-mail-reader')`, 'the reader');
    await page.waitFor(`!!document.querySelector('.bt-mail-reader .bt-mail-filter-line')`, 'the filter line with its undo');
    for (const scheme of ['light', 'dark'] as const) {
      await theme(scheme);
      for (const [width, height, where] of [[1280, 860, 'desktop'], [390, 844, 'phone']] as const) {
        await view(width, height);
        const found = await runAxe(`document.querySelector('.bt-mail-reader')`);
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Reader with a filter line · ${scheme} · ${where}\n${JSON.stringify(found, null, 2)}`);
        await page.screenshot(join(shots, `filter-reader-${scheme}-${width}.png`));
      }
    }
    assert.deepEqual(page.errors, []);
  } finally {
    await browser?.close();
    await raw?.close().catch(() => {});
    await app.close();
    await cleanup();
  }
});
