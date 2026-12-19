import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { openA11y, skip, type A11yPage } from './a11y-axe-support.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { buildWeb } from '../scripts/web-build.ts';

/**
 * The apps of this installation as the page shows them (docs/spec.md, «Aplicaciones»), in the light
 * theme at desktop width: Estado's line, Ajustes › Módulos with its «Aplicaciones», the rail with an
 * app's places unfolded, and the screen of an installed app built into the page. The server has the
 * example app installed (test/fixtures/apps/example), and serves a page built with it; a second app is
 * installed from the page (a copy waiting for the restart) and «Instalar aplicación» is opened.
 */
const ROOT = fileURLToPath(new URL('..', import.meta.url));
const EXAMPLE = fileURLToPath(new URL('./fixtures/apps/example', import.meta.url));
const PROBE = fileURLToPath(new URL('./fixtures/apps/probe', import.meta.url));
let axe: A11yPage;
let cleanup: (() => Promise<void>) | undefined;
before(async () => {
  if (skip) return;
  const out = await tempDir('battuta-axe-apps-');
  cleanup = out.cleanup;
  // Its own data and projects folders, as the start it is served to: the example app lives in this checkout, which may be under ~/Projects.
  const own = { BATTUTA_HOME: join(out.dir, 'datos'), BATTUTA_CLONE_DIR: join(out.dir, 'proyectos') };
  await buildWeb({ root: ROOT, outdir: out.dir, env: { ...process.env, ...own, BATTUTA_APP_PATHS: EXAMPLE, BATTUTA_EXTENSION: undefined } });
  axe = await openA11y({ apps: [EXAMPLE], webRoot: out.dir });
});
after(async () => { await axe?.close(); await cleanup?.(); });

test('axe: no accessibility violations on Estado, Módulos (a copy waiting for the restart, «Instalar aplicación» open), the rail with apps and an installed app\'s screen (light, desktop)', { skip }, async () => {
  await axe.view(1280, 860, false, 'light');
  assert.equal((await axe.post('/api/apps/install', { folder: PROBE })).status, 200, 'installed from the page');
  const shots = await axe.check(['status', 'settings/modules', 'settings/modules > Instalar aplicación']);
  assert.equal(axe.report(shots), '', 'axe-core found violations');
  await axe.evaluate('location.hash = "#/settings/modules"');
  await until(async () => (await axe.evaluate('[...document.querySelectorAll(".md-name")].some((x) => x.textContent === "Ejemplo")')) === true, 'Módulos lists the example app');
  await until(async () => (await axe.evaluate('[...document.querySelectorAll(".md-name")].some((x) => x.textContent === "Sonda")')) === true, 'Módulos lists the copy waiting for the restart');
  // Its module on, from its switch: its screen, built into the page, is pressed too.
  await axe.evaluate('document.querySelector(\'[aria-labelledby="md-example"]\').click()');
  await until(async () => (await axe.evaluate('document.querySelector(\'[aria-labelledby="md-example"]\')?.getAttribute("aria-checked")')) === 'true', 'the example app on');
  const screen = await axe.check(['example']);
  assert.equal(axe.report(screen), '', 'axe-core found violations');
  assert.match(String(await axe.evaluate('document.querySelector(".example-screen")?.textContent ?? ""')), /compilada en la página/);
});
