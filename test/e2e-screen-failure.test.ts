import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { findChrome } from './chrome.ts';
import { browserApp, goTo, openBrowser, signIn } from './browser.ts';
import type { AppState } from '../src/shared/api.ts';

/**
 * A screen that breaks while drawing never blanks the app (the page's error boundary): in a real
 * browser, Rutinas, Recetas, Skills and a session are made to break on purpose — only through
 * createApp's test option in code — and each says so, keeps the rail, lets another address draw
 * again without reloading, and reports the error to the server's log.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';
const ROOT = fileURLToPath(new URL('..', import.meta.url));

test('Rutinas, Recetas, Skills and a session that break: the screen says so, the rail stays, another address draws again, the server hears it', { skip, timeout: 180_000 }, async () => {
  const logged: string[] = [];
  const realError = console.error;
  console.error = (...a: unknown[]) => { logged.push(a.map(String).join(' ')); realError(...a); };
  const s = await browserApp({}, { testFailScreens: ['routines', 'recipes', 'library', 'session'] });
  const b = await openBrowser(chrome!, s.dir, 1440, 900);
  const page = b.page;
  try {
    const proj = await s.project();
    const sid = await s.session(proj, 'hola');
    await signIn(page, s);
    for (const [hash, screen] of [['#/routines', 'routines'], ['#/recipes', 'recipes'], ['#/library', 'library'], [`#/session/${sid}`, 'session']] as const) {
      await goTo(page, hash);
      await page.waitFor(`/algo ha fallado en esta pantalla/i.test(document.querySelector('main')?.innerText ?? '')`, `the broken ${screen} screen says so`);
      assert.ok(await page.eval<boolean>(`[...document.querySelectorAll('main button')].some((x) => x.textContent.trim() === 'Recargar')`), `«Recargar» on the broken ${screen} screen`);
      assert.ok(await page.eval<boolean>(`!!document.querySelector('.bt-rail, nav')`), `the rail stays with the broken ${screen} screen`);
      // Another address draws again, with no reload: «Bandeja» pressed in the rail (its count is in its text).
      assert.equal(await page.eval<string>(`(() => { const el = document.querySelector('.bt-rail-nav button');
        if (!el) return 'missing'; el.click(); return 'ok'; })()`), 'ok', 'the inbox door in the rail');
      await page.waitFor(`location.hash.startsWith('#/your-turn') && !/algo ha fallado en esta pantalla/i.test(document.querySelector('main')?.innerText ?? '')`, `another screen draws after the broken ${screen} one`);
      const deadline = Date.now() + 10_000;
      while (!logged.some((l) => l.startsWith('page error:') && l.includes(`the ${screen} screen breaks on purpose`))) {
        assert.ok(Date.now() < deadline, `the server's log heard the broken ${screen} screen`);
        await new Promise((r) => setTimeout(r, 100));
      }
    }
    // What reached the server is only the error and the screen: never the session's id.
    for (const l of logged.filter((x) => x.startsWith('page error:'))) assert.doesNotMatch(l, new RegExp(sid), 'no session id in the report');
  } finally {
    console.error = realError;
    await b.close();
    await s.close();
  }
});

test('a normal Battuta has no way to break a screen on purpose: no option in its state, nothing in the real start, nothing a request or the environment can turn on', async () => {
  const s = await browserApp({});
  try {
    const state = await s.get<AppState>('/api/state');
    assert.equal(state.testFailScreens, undefined, 'the page state never carries it');
    // The real start never passes it, and nothing but createApp's own option reads it.
    const main = await readFile(join(ROOT, 'src', 'main.ts'), 'utf8');
    assert.doesNotMatch(main, /testFailScreens/, 'the real start never passes it');
    const uses = async (...file: string[]) => (await readFile(join(ROOT, 'src', ...file), 'utf8')).split('\n')
      .filter((l) => l.includes('testFailScreens') && !l.trim().startsWith('*') && !l.trim().startsWith('//')).map((l) => l.trim());
    assert.deepEqual(await uses('wiring', 'app-options.ts'), ['testFailScreens?: string[];'], 'only the option: no environment variable, setting or route');
    assert.deepEqual(await uses('wiring.ts'), [], 'createApp itself never names it');
    assert.deepEqual(await uses('wiring', 'app-state.ts'), [
      '...(opts.testFailScreens?.length ? { testFailScreens: [...opts.testFailScreens] } : {}),',
    ], 'only the state it goes into');
    // A request cannot turn it on (no route takes it).
    for (const path of ['/api/settings', '/api/ui', '/api/state']) await s.post(path, { testFailScreens: ['routines'] }).catch(() => {});
    assert.equal((await s.get<AppState>('/api/state')).testFailScreens, undefined, 'still not there after requests that name it');
  } finally { await s.close(); }
});
