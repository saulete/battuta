import assert from 'node:assert/strict';
import test from 'node:test';
import { writeFile } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { join } from 'node:path';
import { hasOpenSsl, testCert } from './support/tls-cert.ts';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';

/**
 * The page keeps `img-src 'self' data: blob:`: a document's remote image never loads, and neither
 * would any https image that reached the page from another screen. The mail body is the exception,
 * and only its own route allows one after «Mostrar imágenes».
 */

const chrome = await findChrome();
const skip = chrome && hasOpenSsl() ? false : chrome ? 'no openssl here' : 'no Chrome here';

test('an https image in a markdown screen never loads, and the page policy blocks one injected raw', { skip, timeout: 300_000 }, async () => {
  const cert = await testCert();
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z6m8AAAAASUVORK5CYII=', 'base64');
  const hits: string[] = [];
  const pixel = createHttpsServer({ key: cert.key, cert: cert.cert }, (req, res) => {
    hits.push(req.url ?? '');
    res.writeHead(200, { 'content-type': 'image/png' });
    res.end(png);
  });
  await new Promise<void>((resolve) => pixel.listen(0, '127.0.0.1', () => resolve()));
  const port = (pixel.address() as { port: number }).port;
  const s = await browserApp({});
  const b = await openBrowser(chrome!, s.dir, 1440, 900, { ignoreCertificateErrors: true });
  try {
    await signIn(b.page, s);
    const proj = await s.project();
    await writeFile(join(proj, 'informe.md'), `# Informe\n\nTexto.\n\n![seguimiento](https://127.0.0.1:${port}/markdown.png)\n`);
    const projects = await s.get<{ id: string; path: string }[]>('/api/projects');
    const pid = projects.find((p) => p.path === proj)!.id;
    await goTo(b.page, `#/project/${pid}/files`);
    const row = `[...document.querySelectorAll('.tree-row')].find((b) => b.textContent.includes('informe.md'))`;
    await b.page.waitFor(row, 'the file tree');
    await b.page.eval(`${row}.click()`);
    await b.page.waitFor(`!!document.querySelector('article.doc h1')`, 'the markdown document');
    await b.page.waitFor(
      `[...document.querySelectorAll('article.doc a')].some((a) => a.textContent.includes('Imagen de otra web'))`,
      'the remote image held as a link',
    );
    assert.equal(hits.length, 0, 'the markdown image never asked');
    assert.equal(b.page.requests.some((u) => u.includes(`127.0.0.1:${port}`)), false);

    // As if another screen put an https image in the page without its sanitizer: the policy stops it.
    const violation = await b.page.eval<string>(`new Promise((resolve) => {
      document.addEventListener('securitypolicyviolation', (e) => resolve(e.violatedDirective + ' ' + e.blockedURI), { once: true });
      document.querySelector('article.doc').insertAdjacentHTML('beforeend', '<img alt="x" src="https://127.0.0.1:${port}/raw.png">');
      setTimeout(() => resolve(''), 3_000);
    })`);
    assert.match(violation, /img-src/);
    assert.match(violation, new RegExp(`127\\.0\\.0\\.1:${port}/raw\\.png`));
    assert.equal(hits.length, 0, 'the page never asks for the raw image');
    assert.deepEqual(b.page.errors, []);
  } finally {
    await b.close();
    await new Promise<void>((resolve) => pixel.close(() => resolve()));
    await s.close();
  }
});
