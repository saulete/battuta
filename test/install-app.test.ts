import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request } from 'node:http';
import { createApp } from '../src/wiring.ts';
import { appIconPng } from '../src/server/app-icon.ts';
import { webManifest, MANIFEST_PATH } from '../src/server/manifest.ts';
import { APP_COLORS, themeColorMetas } from '../src/shared/app-colors.ts';
import { withoutSecrets } from '../src/system/exec.ts';
import { exitOf, tempDir } from './helpers.ts';
import { decodePng } from './png.ts';
import { findChrome } from './chrome.ts';

async function startApp(env: Record<string, string> = {}) {
  const { dir, cleanup } = await tempDir();
  const webRoot = join(dir, 'dist');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'app.js'), 'console.log(1)');
  const app = await createApp({ env: { BATTUTA_HOME: join(dir, 'home'), CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, ...env }, port: 0, webRoot });
  const base = `http://127.0.0.1:${app.port}`;
  return { app, base, async close() { await app.close(); await cleanup(); } };
}

/** A request with exactly these headers: fetch() replaces Sec-Fetch-Mode with its own. */
function rawGet(base: string, path: string, headers: Record<string, string>): Promise<number> {
  return new Promise((resolve, reject) => {
    const req = request(`${base}${path}`, { method: 'GET', headers }, (res) => { res.resume(); res.on('end', () => resolve(res.statusCode ?? 0)); });
    req.on('error', reject);
    req.end();
  });
}

const luminance = (hex: string) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4)) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};

test('the manifest makes Battuta installable: name, standalone window, its home page and icons in the usual sizes', () => {
  const m = webManifest({ lang: 'es', theme: 'system' });
  assert.equal(m.name, 'Battuta');
  assert.equal(m.short_name, 'Battuta');
  assert.equal(m.display, 'standalone');
  assert.equal(m.start_url, '/');
  assert.equal(m.scope, '/');
  assert.equal(m.id, '/');
  assert.equal(m.lang, 'es');
  const sizes = m.icons.map((i) => `${i.sizes} ${i.purpose}`);
  assert.ok(sizes.includes('192x192 any') && sizes.includes('512x512 any') && sizes.includes('512x512 maskable'), sizes.join(', '));
  for (const i of m.icons) assert.equal(i.type, 'image/png');
  assert.notEqual(webManifest({ lang: 'en', theme: 'system' }).description, m.description, 'the description follows the interface language');
  // The window's bar matches the theme chosen in Ajustes; «como el sistema» starts light and the page corrects it.
  assert.equal(webManifest({ lang: 'en', theme: 'dark' }).theme_color, APP_COLORS.dark);
  assert.equal(webManifest({ lang: 'en', theme: 'light' }).theme_color, APP_COLORS.light);
});

test('the icons are real PNGs of their size; the maskable and the home-screen ones fill the square', () => {
  for (const [size, shape] of [[192, 'any'], [512, 'any'], [512, 'maskable'], [180, 'full']] as const) {
    const png = decodePng(appIconPng(size, shape));
    assert.equal(png.width, size);
    assert.equal(png.height, size);
    const corner = png.px(0, 0)[3];
    if (shape === 'any') assert.equal(corner, 0, 'a rounded tile with transparent corners');
    else assert.equal(corner, 255, `${shape}: no transparency (iOS and maskable crops)`);
  }
  // Readable on the light and the dark dock alike (WCAG AA for the mark on its tile).
  const ratio = (luminance('#FFFFFF') + 0.05) / (luminance(APP_COLORS.accent) + 0.05);
  assert.ok(ratio >= 4.5, `white on the accent: ${ratio.toFixed(2)}`);
});

test('theme-color follows the theme: one colour when chosen, both with media queries for «como el sistema»', () => {
  assert.deepEqual(themeColorMetas('light'), [{ content: APP_COLORS.light }]);
  assert.deepEqual(themeColorMetas('dark'), [{ content: APP_COLORS.dark }]);
  assert.deepEqual(themeColorMetas('system'), [{ content: APP_COLORS.light, media: '(prefers-color-scheme: light)' }, { content: APP_COLORS.dark, media: '(prefers-color-scheme: dark)' }]);
});

test('Battuta serves its manifest and icons, with no session data, behind the same Host and Origin checks', async () => {
  const s = await startApp({ LANG: 'en_US.UTF-8' });
  try {
    const page = await (await fetch(`${s.base}/`)).text();
    assert.match(page, new RegExp(`<link rel="manifest" href="${MANIFEST_PATH}">`));
    assert.match(page, /<link rel="apple-touch-icon" href="\/apple-touch-icon\.png">/);
    assert.match(page, /<link rel="icon" href="\/favicon-32\.png" sizes="32x32" type="image\/png">/);
    assert.match(page, /<meta name="theme-color" content="#[0-9A-F]{6}" media="\(prefers-color-scheme: dark\)">/);

    const res = await fetch(`${s.base}${MANIFEST_PATH}`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/manifest+json; charset=utf-8');
    assert.equal(res.headers.get('set-cookie'), null);
    assert.equal(res.headers.get('cache-control'), 'no-store', 'never kept in the browser cache');
    const text = await res.text();
    const m = JSON.parse(text) as ReturnType<typeof webManifest>;
    assert.equal(m.lang, 'en');
    assert.equal(m.start_url, '/', 'the window opens the home page, with nothing in the address');
    assert.doesNotMatch(text, new RegExp(s.app.token), 'no token');
    assert.doesNotMatch(text, /x-battuta|code=|token|\?/i, 'nothing about sign-in, no query in any address');
    assert.deepEqual(Object.keys(m).sort(), ['background_color', 'description', 'dir', 'display', 'icons', 'id', 'lang', 'name', 'scope', 'short_name', 'start_url', 'theme_color']);

    const others: Record<string, string> = { '/apple-touch-icon.png': '180x180', '/favicon-32.png': '32x32' };
    for (const path of [...m.icons.map((i) => i.src), ...Object.keys(others)]) {
      const icon = await fetch(`${s.base}${path}`);
      assert.equal(icon.status, 200, path);
      assert.equal(icon.headers.get('content-type'), 'image/png', path);
      assert.equal(icon.headers.get('cache-control'), 'no-store', path);
      const png = decodePng(Buffer.from(await icon.arrayBuffer()));
      const want = m.icons.find((i) => i.src === path)?.sizes ?? others[path];
      assert.equal(`${png.width}x${png.height}`, want, path);
    }

    // The same doors as the assets: another site cannot pull them in, nor a rebinding host.
    for (const path of [MANIFEST_PATH, '/icon-192.png', '/apple-touch-icon.png', '/favicon-32.png']) {
      assert.equal(await rawGet(s.base, path, { 'sec-fetch-site': 'cross-site', 'sec-fetch-mode': 'no-cors', 'sec-fetch-dest': 'image' }), 403, `${path} cross-site`);
      assert.equal(await rawGet(s.base, path, { host: 'evil.example' }), 403, `${path} other host`);
      assert.equal(await rawGet(s.base, path, { origin: 'https://evil.example' }), 403, `${path} other origin`);
      assert.equal(await rawGet(s.base, path, { 'sec-fetch-site': 'same-origin', 'sec-fetch-mode': 'cors', 'sec-fetch-dest': 'manifest' }), 200, `${path} from the page`);
    }
  } finally { await s.close(); }
});

const chrome = await findChrome();

// The real check: Chrome itself reads the page, fetches the manifest and the icons through
// Battuta's Host, Origin and fetch-metadata checks, and says whether it would offer «Instalar».
test('Chrome finds Battuta installable, with nothing in the way', { skip: !chrome && 'no Chrome here' }, async () => {
  const s = await startApp({ LANG: 'es_ES.UTF-8' });
  const profile = await tempDir('battuta-install-');
  const proc = spawn(chrome!, ['--headless=new', `--user-data-dir=${profile.dir}`, '--remote-debugging-port=0', 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'], env: withoutSecrets() });
  try {
    const wsUrl = await new Promise<string>((resolve, reject) => {
      let err = '';
      proc.stderr!.on('data', (d: Buffer) => { err += d; const m = /DevTools listening on (ws:\/\/\S+)/.exec(err); if (m) resolve(m[1]!); });
      setTimeout(() => reject(new Error('chrome did not start')), 20_000);
    });
    const targets = await (await fetch(`http://127.0.0.1:${new URL(wsUrl).port}/json`)).json() as { type: string; webSocketDebuggerUrl: string }[];
    const ws = new WebSocket(targets.find((t) => t.type === 'page')!.webSocketDebuggerUrl);
    await new Promise((r) => ws.addEventListener('open', r));
    let id = 0;
    const waiting = new Map<number, (v: Record<string, unknown>) => void>();
    const loaded: (() => void)[] = [];
    ws.addEventListener('message', (e) => {
      const m = JSON.parse(String(e.data)) as { id?: number; method?: string; result?: Record<string, unknown> };
      if (m.id) waiting.get(m.id)?.(m.result ?? {});
      if (m.method === 'Page.loadEventFired') loaded.splice(0).forEach((f) => f());
    });
    const send = (method: string, params: Record<string, unknown> = {}) => new Promise<Record<string, unknown>>((res) => { const n = ++id; waiting.set(n, res); ws.send(JSON.stringify({ id: n, method, params })); });
    await send('Page.enable');
    const onLoad = new Promise<void>((r) => loaded.push(r));
    await send('Page.navigate', { url: `${s.base}/` });
    await onLoad;
    const manifest = await send('Page.getAppManifest') as { url: string; errors: unknown[]; data?: string };
    assert.equal(manifest.url, `${s.base}${MANIFEST_PATH}`);
    assert.deepEqual(manifest.errors, [], 'the manifest parses cleanly');
    assert.equal((JSON.parse(manifest.data ?? '{}') as { lang?: string }).lang, 'es');
    const { installabilityErrors } = await send('Page.getInstallabilityErrors') as { installabilityErrors: { errorId: string }[] };
    assert.deepEqual(installabilityErrors.map((e) => e.errorId), [], 'Chrome would offer «Instalar Battuta»');
    ws.close();
  } finally {
    // Chrome is gone before its profile goes: one still closing writes into it again.
    proc.kill();
    await Promise.race([exitOf(proc), new Promise((r) => setTimeout(r, 5000).unref())]);
    await profile.cleanup().catch(() => {});
    await s.close();
  }
});
