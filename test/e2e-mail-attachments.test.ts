import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, DEFAULT_WEB_ROOT } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { MemorySecrets } from './support/mail-service.ts';
import { startImapServer } from './support/imap-server.ts';
import { findChrome } from './chrome.ts';
import { openBrowser, type Page } from './browser.ts';
import { tempDir } from './helpers.ts';

/**
 * The files of a received message, as a real browser opens them from Correo: the account's server
 * is a local IMAP with one message carrying a PDF, a picture and an archive. On a computer the PDF
 * and the picture show inside Battuta and the arrow downloads any of them; on a phone with no PDF
 * viewer the PDF downloads. Each click is on the exact element, and each download is checked by its
 * bytes, not by the screen.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

const PDF = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n');
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');
const ZIP = Buffer.from('504b0506000000000000000000000000000000000000', 'hex');

const message = [
  'Message-ID: <papeles@example.com>', 'From: Bea <bea@example.net>', 'To: ana@example.com', 'Subject: Los papeles de marzo',
  `Date: ${new Date().toUTCString()}`, 'MIME-Version: 1.0', 'Content-Type: multipart/mixed; boundary="b1"', '',
  '--b1', 'Content-Type: text/plain; charset=utf-8', '', 'Van los papeles.',
  '--b1', 'Content-Type: application/pdf; name="Factura marzo.pdf"', 'Content-Disposition: attachment; filename="Factura marzo.pdf"', 'Content-Transfer-Encoding: base64', '', PDF.toString('base64'),
  '--b1', 'Content-Type: image/png; name="plano.png"', 'Content-Disposition: attachment; filename="plano.png"', 'Content-Transfer-Encoding: base64', '', PNG.toString('base64'),
  '--b1', 'Content-Type: application/zip; name="fotos.zip"', 'Content-Disposition: attachment; filename="fotos.zip"', 'Content-Transfer-Encoding: base64', '', ZIP.toString('base64'),
  '--b1--', '',
].join('\r\n');

/** Every file the page saves, by its name and bytes: what `saveAs` hands the browser, read back. */
const CATCH_DOWNLOADS = `(() => {
  window.__saved = [];
  window.__blobs = new Map();
  const hex = async (b) => [...new Uint8Array(await b.arrayBuffer())].map((x) => x.toString(16).padStart(2, '0')).join('');
  window.__hexOf = async (url) => { const b = window.__blobs.get(url); return b ? { type: b.type, hex: await hex(b) } : null; };
  const make = URL.createObjectURL;
  URL.createObjectURL = (b) => { const url = make.call(URL, b); window.__blobs.set(url, b); return url; };
  // What each file's request answered, for a failure to say where a download stopped.
  window.__asked = [];
  const get = window.fetch;
  window.fetch = function (input, init) {
    const url = String(input && input.url ? input.url : input);
    const p = get.call(this, input, init);
    if (url.includes('/attachments/')) {
      const one = { file: url.split('/attachments/')[1], status: 'waiting' };
      window.__asked.push(one);
      p.then((r) => { one.status = r.status; }, (e) => { one.status = 'failed: ' + e; });
    }
    return p;
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!this.download) return click.call(this);
    const name = this.download;
    window.__hexOf(this.href).then((b) => window.__saved.push({ name, hex: b ? b.hex : '' }));
  };
  return true;
})()`;

/**
 * The files saved once there are `n`. A wait that ends without them says what the page knew: the
 * requests for files and their answers, an error notice, and whether this is still the page the
 * test prepared (a new page would have lost the catcher).
 */
const saved = async (page: Page, n: number): Promise<{ name: string; hex: string }[]> => {
  try {
    return await page.waitFor<{ name: string; hex: string }[]>(`!!window.__saved && window.__saved.length >= ${n} && window.__saved`, `${n} file(s) saved`);
  } catch (e) {
    const known = await page.eval<string>(`JSON.stringify({ samePage: !!window.__saved, saved: (window.__saved || []).map((f) => f.name), asked: window.__asked || null,
      notices: [...document.querySelectorAll('[role=alert], [role=status]')].map((el) => el.textContent.trim()).filter(Boolean) })`).catch(() => 'the page did not answer');
    throw new Error(`${(e as Error).message}\nwhat the page knew: ${known}`);
  }
};
const card = (n: number) => `.bt-mail-attachments > li:nth-child(${n}) .ds-deliv-open`;
const arrow = (name: string) => `.bt-mail-attachments button[aria-label="Descargar ${name}"]`;

test('a received PDF, picture and archive open in Battuta or download, on a computer and on a phone', { skip, timeout: 300_000 }, async () => {
  const { dir, cleanup } = await tempDir('battuta-mail-files-');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done', modules: { profile: 'development', overrides: {} } }));
  const imap = await startImapServer({ user: 'ana', password: 'secreto', mailboxes: ['INBOX'] });
  imap.add('INBOX', message, [], new Date());
  const secrets = new MemorySecrets();
  await secrets.set('mail.a1', Buffer.from('secreto').toString('base64url'));
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: imap.port, tls: 'plain' }, aliases: [],
    }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: DEFAULT_WEB_ROOT, engine: new FakeEngine(), mailOn: true, secrets,
  });
  let browser: Awaited<ReturnType<typeof openBrowser>> | null = null;
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const open = async (): Promise<string> => ((await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string }).code;
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: await open() }) })).json()) as { session: string };
    await fetch(`${base}/api/demo-project/answer`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: '{}' });

    browser = await openBrowser(chrome!, dir, 1280, 860);
    const page = browser.page;
    /** Correo open on the message, with the browser's PDF viewer said to be there or not. */
    const reader = async (pdfViewer: boolean): Promise<void> => {
      // A query of its own each time: a change of the hash alone is not a new page, and fires no load.
      await page.goto(`${base}/?${pdfViewer ? 'computer' : 'phone'}#c=${await open()}&to=mail`);
      await page.eval(`(Object.defineProperty(navigator, 'pdfViewerEnabled', { get: () => ${pdfViewer}, configurable: true }), true)`);
      await page.eval(CATCH_DOWNLOADS);
      // «Todos»: the message has no class yet, so it is not among the important ones.
      await page.waitFor(`(() => { const tab = [...document.querySelectorAll('[role=tab]')].find((e) => e.textContent.trim().startsWith('Todos')); if (tab) tab.dataset.testTab = 'all'; return !!tab; })()`, 'the «Todos» tab');
      await page.mouseClick('[data-test-tab="all"]');
      await page.waitFor(`!!document.querySelector('.bt-mail-row')`, 'the message in the list', 60_000);
      await page.mouseClick('.bt-mail-row');
      await page.waitFor(`document.querySelectorAll('.bt-mail-attachments > li').length === 3`, 'the three cards of the message', 30_000);
    };

    // A computer with a PDF viewer: the PDF shows inside Battuta, from the account's own bytes.
    await reader(true);
    await page.mouseClick(card(1));
    const pdfShown = await page.waitFor<string>(`(() => { const f = document.querySelector('.bt-mail-attachment-view iframe.pdf-view'); return f && f.src.startsWith('blob:') ? f.src : ''; })()`, 'the PDF in the reader');
    const pdfBytes = await page.eval<{ type: string; hex: string }>(`window.__hexOf(${JSON.stringify(pdfShown)})`);
    assert.equal(pdfBytes.type, 'application/pdf');
    assert.equal(pdfBytes.hex, PDF.toString('hex'), 'the PDF shown is the one that arrived');
    assert.equal(await page.eval<boolean>(`document.querySelector('.bt-mail-attachments > li:nth-child(1)').classList.contains('is-open')`), true);
    // The picture too, in an <img>.
    await page.mouseClick(card(2));
    // Loaded, not only there: its height comes with it and moves the card below, which is pressed next.
    await page.waitFor(`(() => { const i = document.querySelector('.bt-mail-attachments > li:nth-child(2) .bt-mail-attachment-view img[src^="blob:"]'); return !!i && i.complete && i.naturalHeight > 0; })()`, 'the picture in the reader, loaded');
    // The archive cannot be shown: pressing it downloads it.
    await page.mouseClick(card(3));
    let files = await saved(page, 1);
    assert.deepEqual(files[0], { name: 'fotos.zip', hex: ZIP.toString('hex') });
    // The arrow downloads the PDF as it came.
    await page.mouseClick(arrow('Factura marzo.pdf'));
    files = await saved(page, 2);
    assert.deepEqual(files[1], { name: 'Factura marzo.pdf', hex: PDF.toString('hex') });
    assert.deepEqual(page.errors, [], 'no error in the page');

    // A phone without a PDF viewer: pressing the PDF downloads it; the picture still shows.
    await page.setViewport(390, 844);
    await page.touch();
    await reader(false);
    await page.mouseClick(card(1));
    files = await saved(page, 1);
    assert.deepEqual(files[0], { name: 'Factura marzo.pdf', hex: PDF.toString('hex') });
    assert.equal(await page.eval<boolean>(`!document.querySelector('.bt-mail-attachment-view')`), true, 'no empty frame for the PDF');
    await page.mouseClick(card(2));
    await page.waitFor(`!!document.querySelector('.bt-mail-attachments > li:nth-child(2) .bt-mail-attachment-view img[src^="blob:"]')`, 'the picture on the phone');
    await page.mouseClick(arrow('plano.png'));
    files = await saved(page, 2);
    assert.deepEqual(files[1], { name: 'plano.png', hex: PNG.toString('hex') });

    // The message left the account (another program moved it): the card says so, nothing is saved.
    imap.mailboxes.get('INBOX')!.messages = [];
    await page.mouseClick(arrow('fotos.zip'));
    await page.waitFor(`document.body.innerText.includes('No se ha podido abrir «fotos.zip»')`, 'the failure said');
    assert.equal(await page.eval<number>('window.__saved.length'), 2, 'nothing more was saved');
  } finally {
    await browser?.close();
    await app.close();
    await imap.close();
    await cleanup();
  }
});
