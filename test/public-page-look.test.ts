import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { request } from 'node:http';
import { createApp } from '../src/wiring.ts';
import { MANIFEST_PATH } from '../src/server/manifest.ts';
import { APP_COLORS } from '../src/shared/app-colors.ts';
import { tempDir } from './helpers.ts';

/**
 * The page and the manifest are served with no session, so what they are drawn with must not
 * tell anything of the person who owns this Battuta. Only on a computer that serves nobody else (no
 * public address, no extension, not in a container) and from that same computer do they keep the
 * person's language and theme; anywhere else, the browser's language and the system's theme.
 */
async function start(env: Record<string, string> = {}) {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  // The owner chose Spanish and the dark theme; a tunnel's address is allowed.
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, theme: 'dark', language: 'es', allowedOrigins: ['https://tunnel.example'] }));
  const webRoot = join(dir, 'dist');
  await mkdir(webRoot);
  await writeFile(join(webRoot, 'app.js'), 'console.log(1)');
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH ?? '', LANG: 'es_ES.UTF-8', ...env }, port: 0, webRoot });
  return { app, async close() { await app.close(); await cleanup(); } };
}

/** A GET with exactly these headers (fetch() would set its own Host and fetch metadata). */
function get(port: number, path: string, headers: Record<string, string>): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const r = request({ host: '127.0.0.1', port, path, method: 'GET', headers }, (res) => {
      let b = '';
      res.on('data', (c) => { b += c; });
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body: b }));
    });
    r.on('error', reject);
    r.end();
  });
}
const look = (page: string) => ({ lang: /<html lang="([a-z]+)"/.exec(page)?.[1], theme: /data-theme="([a-z]+)"/.exec(page)?.[1] });

test('a computer that serves nobody else, asked from itself: the page keeps the person\'s language and theme', async () => {
  const s = await start();
  try {
    const here = { host: `127.0.0.1:${s.app.port}`, 'accept-language': 'en-US,en;q=0.9' };
    const page = await get(s.app.port, '/', here);
    assert.equal(page.status, 200);
    assert.deepEqual(look(page.body), { lang: 'es', theme: 'dark' });
    const manifest = JSON.parse((await get(s.app.port, MANIFEST_PATH, here)).body) as { lang: string; theme_color: string };
    assert.deepEqual([manifest.lang, manifest.theme_color], ['es', APP_COLORS.dark]);
  } finally { await s.close(); }
});

test('the same computer reached through a tunnel: nothing of the person, the browser\'s language and the system\'s theme', async () => {
  const s = await start();
  try {
    const tunnel = { host: 'tunnel.example', origin: 'https://tunnel.example', 'accept-language': 'en-GB,en;q=0.8' };
    const page = await get(s.app.port, '/', tunnel);
    assert.equal(page.status, 200);
    assert.deepEqual(look(page.body), { lang: 'en', theme: 'system' });
    assert.match(page.body, /<meta name="theme-color" content="#[0-9A-F]{6}" media="\(prefers-color-scheme: dark\)">/, 'both colours, by the system\'s');
    const manifest = JSON.parse((await get(s.app.port, MANIFEST_PATH, tunnel)).body) as { lang: string; theme_color: string };
    assert.deepEqual([manifest.lang, manifest.theme_color], ['en', APP_COLORS.light]);
  } finally { await s.close(); }
});

test('a server with a public address: the browser\'s language (English for any other) and the system\'s theme', async () => {
  const s = await start({ BATTUTA_PUBLIC_URL: 'https://battuta.example.com' });
  try {
    const host = { host: 'battuta.example.com' };
    for (const [accept, lang] of [['es-ES,es;q=0.9', 'es'], ['en-US', 'en'], ['de-DE,de;q=0.9', 'en'], ['', 'en']] as const) {
      const headers = { ...host, ...(accept ? { 'accept-language': accept } : {}) };
      const page = await get(s.app.port, '/', headers);
      assert.equal(page.status, 200, accept);
      assert.deepEqual(look(page.body), { lang, theme: 'system' }, accept);
      const manifest = JSON.parse((await get(s.app.port, MANIFEST_PATH, headers)).body) as { lang: string; theme_color: string };
      assert.deepEqual([manifest.lang, manifest.theme_color], [lang, APP_COLORS.light], accept);
    }
    // Even asked from the computer it runs on: it serves others, so nothing of the person.
    const local = await get(s.app.port, '/', { host: `127.0.0.1:${s.app.port}`, 'accept-language': 'en' });
    if (local.status === 200) assert.deepEqual(look(local.body), { lang: 'en', theme: 'system' });
  } finally { await s.close(); }
});
