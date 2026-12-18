import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { browserLangs } from '../src/shared/i18n/t.ts';
import { tempDir } from './helpers.ts';

// On a server, until the person chooses a language, the page follows the browser.

test('browserLangs orders the Accept-Language tags by weight and drops the unusable ones', () => {
  assert.deepEqual(browserLangs('fr-FR, es;q=0.5, en;q=0.8'), ['fr-FR', 'en', 'es']);
  assert.deepEqual(browserLangs('es-ES,es;q=0.9,en;q=0.8'), ['es-ES', 'es', 'en']);
  assert.deepEqual(browserLangs('en;q=0, es'), ['es']);
  assert.deepEqual(browserLangs('*, ;q=1, es;q=abc'), []);
  assert.deepEqual(browserLangs(undefined), []);
  assert.deepEqual(browserLangs(''), []);
});

async function start(extraEnv: Record<string, string>, files: { settings?: Record<string, unknown>; ui?: Record<string, unknown> } = {}) {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  if (files.settings) await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, ...files.settings }));
  if (files.ui) await writeFile(join(home, 'ui.json'), JSON.stringify({ version: 1, sidebar: { collapsed: false, width: 250 }, ...files.ui }));
  const app = await createApp({ env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8', ...extraEnv }, port: 0, webRoot: dir, engine: new FakeEngine() });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  return {
    page: async (al?: string) => /<html lang="(\w+)"/.exec(await (await fetch(`${base}/`, { headers: al ? { 'accept-language': al } : {} })).text())?.[1],
    stateLang: async (al?: string) => ((await (await fetch(`${base}/api/state`, { headers: { 'x-battuta-session': session, ...(al ? { 'accept-language': al } : {}) } })).json()) as { lang: string }).lang,
    saveRail: async () => (await fetch(`${base}/api/ui`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify({ sidebar: { collapsed: true, width: 250 } }) })).status,
    uiFile: async () => JSON.parse(await readFile(join(home, 'ui.json'), 'utf8').catch(() => '{}')) as Record<string, unknown>,
    close: async () => { await app.close(); await cleanup(); },
  };
}

const server = { BATTUTA_CONTAINER: '1' };

test('on a server with no language chosen, the page and the app follow the browser, and the first one is kept', async () => {
  const s = await start(server);
  try {
    // Before anyone signs in, each page is in its browser's language; nothing is kept.
    assert.equal(await s.page('es-ES,es;q=0.9'), 'es');
    assert.equal(await s.page('en-GB'), 'en');
    // The first signed-in request with a browser language keeps it, without counting as a choice.
    assert.equal(await s.stateLang('es-ES,es;q=0.9,en;q=0.8'), 'es');
    const saved = await s.uiFile();
    assert.equal(saved.detectedLanguage, 'es');
    // From then on, every signed-in browser sees that language; the page with no session keeps each
    // browser's own.
    assert.equal(await s.stateLang('en-GB'), 'es');
    assert.equal(await s.page('en-GB'), 'en');
    // Saving the rail keeps it.
    assert.equal(await s.saveRail(), 204);
    assert.equal((await s.uiFile()).detectedLanguage, 'es');
  } finally { await s.close(); }
});

test('a bad detectedLanguage in ui.json is ignored without losing the rest', async () => {
  const s = await start(server, { ui: { detectedLanguage: 'xx', sidebar: { collapsed: true, width: 300 } } });
  try {
    assert.equal(await s.page('es-ES'), 'es');
    assert.equal(await s.stateLang('es-ES'), 'es');
    assert.deepEqual((await s.uiFile()).sidebar, { collapsed: true, width: 300 });
  } finally { await s.close(); }
});

test('on a server, the kept browser language survives a restart (signed in; the page with no session is the browser\'s)', async () => {
  const s = await start(server, { ui: { detectedLanguage: 'es' } });
  try {
    assert.equal(await s.page('en-GB'), 'en');
    assert.equal(await s.stateLang('en-GB'), 'es');
  } finally { await s.close(); }
});

test('on a server, a browser language Battuta does not have falls back to English; signed in, no header leaves the system one', async () => {
  const s = await start({ ...server, LANG: 'es_ES.UTF-8' });
  try {
    // The page with no session never tells this Battuta's language: English without a browser one.
    assert.equal(await s.page(), 'en');
    assert.equal(await s.stateLang(), 'es');
    assert.equal((await s.uiFile()).detectedLanguage, undefined);
    assert.equal(await s.page('fr-FR'), 'en');
    assert.equal(await s.stateLang('fr-FR'), 'en');
    // Not kept: the next browser in a language Battuta has still decides.
    assert.equal((await s.uiFile()).detectedLanguage, undefined);
    assert.equal(await s.stateLang('es-ES'), 'es');
    assert.equal((await s.uiFile()).detectedLanguage, 'es');
  } finally { await s.close(); }
});

test('on a server, the language chosen in Ajustes rules over the browser once signed in', async () => {
  const s = await start({ BATTUTA_PUBLIC_URL: 'https://battuta.example.com' }, { settings: { language: 'en' } });
  try {
    // The page with no session is the browser's; signed in, the choice rules.
    assert.equal(await s.page('es-ES'), 'es');
    assert.equal(await s.stateLang('es-ES'), 'en');
    assert.equal((await s.uiFile()).detectedLanguage, undefined);
  } finally { await s.close(); }
});

test('on the desktop the system language rules; the browser does not change it', async () => {
  const s = await start({});
  try {
    assert.equal(await s.page('es-ES'), 'en');
    assert.equal(await s.stateLang('es-ES'), 'en');
  } finally { await s.close(); }
});
