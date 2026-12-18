import { test } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { chosenLang } from '../src/system/chosen-lang.ts';
import { fakeTenancy } from './fake-tenancy.ts';
import { tempDir } from './helpers.ts';

// The language a person chooses (Ajustes or the first start) is theirs, kept in their ui.json.

const json = async (f: string) => JSON.parse(await readFile(f, 'utf8').catch(() => '{}')) as Record<string, unknown>;

async function start(dir: string, extraEnv: Record<string, string> = {}, o: { settings?: Record<string, unknown>; ui?: Record<string, unknown>; tenancy?: ReturnType<typeof fakeTenancy> } = {}) {
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  if (o.settings) await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, ...o.settings }));
  if (o.ui) await writeFile(join(home, 'ui.json'), JSON.stringify({ version: 1, sidebar: { collapsed: false, width: 250 }, ...o.ui }));
  const app = await createApp({ env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'en_US.UTF-8', ...extraEnv }, port: 0, webRoot: dir, engine: new FakeEngine(), ...(o.tenancy ? { tenancy: o.tenancy } : {}) });
  const base = `http://127.0.0.1:${app.port}`;
  const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
  const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
  return {
    home,
    choose: async (language: string) => (await fetch(`${base}/api/settings/general`, { method: 'POST', headers: h, body: JSON.stringify({ language }) })).status,
    stateLang: async (al?: string) => ((await (await fetch(`${base}/api/state`, { headers: { ...h, ...(al ? { 'accept-language': al } : {}) } })).json()) as { lang: string }).lang,
    page: async (al?: string) => /<html lang="(\w+)"/.exec(await (await fetch(`${base}/`, { headers: al ? { 'accept-language': al } : {} })).text())?.[1],
    close: () => app.close(),
  };
}

test('choosing a language keeps it in the person\'s ui.json, not in the server\'s settings.json', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir);
  try {
    assert.equal(await s.stateLang(), 'en');
    assert.equal(await s.choose('es'), 204);
    assert.equal(await s.stateLang(), 'es');
    assert.equal((await json(join(s.home, 'ui.json'))).language, 'es');
    assert.equal((await json(join(s.home, 'settings.json'))).language, undefined);
    assert.equal(chosenLang(s.home), 'es', 'the start and the desktop launcher read the same');
  } finally { await s.close(); await cleanup(); }
});

test('a language chosen before (settings.json) still rules; the person\'s choice beats it; then the browser and the system', async () => {
  const { dir, cleanup } = await tempDir();
  const old = await start(dir, { LANG: 'es_ES.UTF-8' }, { settings: { language: 'en' } });
  try { assert.equal(await old.stateLang(), 'en'); } finally { await old.close(); }
  const mine = await start(join(dir, 'b'), { LANG: 'en_US.UTF-8' }, { settings: { language: 'en' }, ui: { language: 'es' } });
  try { assert.equal(await mine.stateLang(), 'es'); } finally { await mine.close(); await cleanup(); }
});

test('on a server, a chosen language ends following the browser once signed in; the page with no session keeps the browser\'s', async () => {
  const { dir, cleanup } = await tempDir();
  const s = await start(dir, { BATTUTA_CONTAINER: '1' });
  try {
    assert.equal(await s.page('es-ES'), 'es');
    assert.equal(await s.choose('en'), 204);
    // The page goes out with no session: it never tells the person's choice.
    assert.equal(await s.page('es-ES'), 'es');
    assert.equal(await s.stateLang('es-ES'), 'en');
  } finally { await s.close(); await cleanup(); }
});

test('with several people, each one\'s choice is theirs', async () => {
  const { dir, cleanup } = await tempDir();
  const people = fakeTenancy(join(dir, 'people'));
  const ana = await start(dir, { BATTUTA_CONTAINER: '1' }, { tenancy: people });
  try {
    assert.equal(await ana.choose('es'), 204);
    assert.equal((await json(join(dir, 'home', 'settings.json'))).language, undefined, 'the server\'s settings are not touched');
  } finally { await ana.close(); }
  people.setCurrent(people.people[1]!);
  const luis = await start(dir, { BATTUTA_CONTAINER: '1' }, { tenancy: people });
  try {
    assert.equal(await luis.stateLang('en-GB'), 'en', 'Luis still follows his browser');
  } finally { await luis.close(); await cleanup(); }
});

test('chosenLang: ui.json first, then settings.json; anything else is no choice', async () => {
  const { dir, cleanup } = await tempDir();
  try {
    assert.equal(chosenLang(dir), null);
    await writeFile(join(dir, 'settings.json'), JSON.stringify({ version: 1, language: 'en' }));
    assert.equal(chosenLang(dir), 'en');
    await writeFile(join(dir, 'ui.json'), JSON.stringify({ version: 1, language: 'es' }));
    assert.equal(chosenLang(dir), 'es');
    await writeFile(join(dir, 'ui.json'), JSON.stringify({ version: 1, language: 'fr' }));
    assert.equal(chosenLang(dir), 'en');
    await writeFile(join(dir, 'ui.json'), '{ broken');
    assert.equal(chosenLang(dir), 'en');
  } finally { await cleanup(); }
});
