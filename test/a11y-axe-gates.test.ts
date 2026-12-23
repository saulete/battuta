import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { createApp, DEFAULT_WEB_ROOT, type AppOptions } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { tempDir } from './helpers.ts';
import { findChrome } from './chrome.ts';
import { openBrowser, type Page } from './browser.ts';
import { until } from './until.ts';
import { RULES, skip } from './a11y-axe-support.ts';
import { CLAUDE_MIN } from '../src/system/claude-cli.ts';
import type { Secrets } from '../src/system/secrets.ts';

/**
 * The pages that are shown before the shell: no session (the way in), the first time without
 * skipping, Battuta closed and a module that is off; and what a new install shows first inside it. Each one needs its own state; `screenGroups`
 * starts past all of them, so it can never visit them. axe looks at each state in light, dark and
 * on a phone, and the module that is off also with the Office profile.
 */

const chrome = await findChrome();
const axeSource = readFileSync(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');

interface GateApp {
  base: string;
  signIn: () => Promise<string>;
  post: (path: string, body?: unknown) => Promise<Response>;
  close: () => Promise<void>;
}

/**
 * Claude Code installed and signed out, so the start-up is blocked and «Prepara Battuta» shows. Labels,
 * not `if (...)` blocks, in the `.cmd`: a parenthesis inside `echo` would close the block.
 */
const SIGNED_OUT = JSON.stringify({ loggedIn: false, authMethod: 'none', apiProvider: 'firstParty' });
const signedOutCli = process.platform === 'win32'
  ? `@echo off\r\nif "%1"=="--version" goto version\r\nif "%1"=="auth" goto auth\r\nexit /b 1\r\n:version\r\necho ${CLAUDE_MIN} (Claude Code)\r\nexit /b 0\r\n:auth\r\necho ${SIGNED_OUT}\r\nexit /b 1\r\n`
  : `#!/bin/sh\nif [ "$1" = "--version" ]; then printf '%s\\n' "${CLAUDE_MIN} (Claude Code)"; exit 0; fi\nif [ "$1" = "auth" ]; then printf '%s\\n' '${SIGNED_OUT}'; exit 1; fi\nexit 1\n`;
/** Keys in memory: never the keychain of the machine that runs the test. */
const memorySecrets = (): Secrets => {
  const values = new Map<string, string>();
  return { kind: 'keychain', get: async (n) => values.get(n) ?? null, set: async (n, v) => { values.set(n, v); }, delete: async (n) => { values.delete(n); }, check: async () => ({ ok: true }) };
};

async function start(over: Record<string, unknown> = {}, o: { signedOut?: boolean } = {}): Promise<GateApp> {
  const t = await tempDir('battuta-axe-gates-');
  const home = join(t.dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', modules: { start: 'development' }, firstTime: 'done', prepare: 'done', ...over }));
  await writeFile(join(home, 'demo-project.json'), JSON.stringify({ offer: 'answered' }));
  const claude = join(t.dir, process.platform === 'win32' ? 'claude.cmd' : 'claude');
  if (o.signedOut) { await writeFile(claude, signedOutCli); await chmod(claude, 0o755); }
  const app = await createApp({
    env: { BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8', ...(o.signedOut ? { HOME: join(t.dir, 'user'), BATTUTA_CLAUDE_PATH: claude } : {}) },
    port: 0,
    webRoot: DEFAULT_WEB_ROOT,
    engine: new FakeEngine({ turns: {} }),
    ...(o.signedOut ? { secrets: memorySecrets() } : {}),
    // The closed page, without stopping the test's server: the close announces its state and does nothing else.
    onShutdown: () => {},
  } as Partial<AppOptions>);
  const base = `http://127.0.0.1:${app.port}`;
  const openCode = async () => ((await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string }).code;
  const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: await openCode() }) })).json()) as { session: string };
  const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return {
    base,
    signIn: async () => `${base}/#c=${await openCode()}`,
    post,
    close: async () => { await app.close().catch(() => {}); await t.cleanup(); },
  };
}

/** Runs the same rules as the main axe tests, over whatever is on screen. */
async function noViolations(page: Page, what: string): Promise<void> {
  await page.eval(axeSource);
  const violations = await page.eval<{ id: string; targets: string[] }[]>(`axe.run(document, { runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] }, resultTypes: ['violations'] })
    .then((r) => r.violations.map((v) => ({ id: v.id, targets: v.nodes.map((n) => n.target.join(' ') + ' — ' + (n.any[0]?.message || n.all[0]?.message || n.none[0]?.message || '').slice(0, 180)) })))`);
  assert.deepEqual(violations.filter((v) => RULES.has(v.id)), [], `axe: ${what}`);
}

async function at(page: Page, width: number, height: number, theme: 'light' | 'dark', what: string): Promise<void> {
  await page.setViewport(width, height);
  await page.eval(`document.documentElement.dataset.theme = '${theme}'; true`);
  // The buttons fade their colour in 120 ms: axe looks at the settled state of the theme.
  await page.eval(`(() => { const s = document.createElement('style'); s.textContent = '* { transition: none !important; }'; document.head.append(s); return true; })()`);
  await page.eval('new Promise((ok) => setTimeout(ok, 100))');
  await noViolations(page, `${what} (${theme}, ${width})`);
}

test('the gate pages pass axe in light, dark and on a phone, and Office for a module that is off', { skip, timeout: 300_000 }, async () => {
  const profile = await tempDir('battuta-axe-gates-chrome-');
  const b = await openBrowser(chrome!, join(profile.dir, 'chrome'), 1280, 860).catch(async (e: unknown) => { await profile.cleanup(); throw e; });
  const page = b.page;
  try {
    // The way in: no session.
    {
      const s = await start();
      try {
        await page.goto(s.base);
        await page.waitFor('!!document.querySelector(".locked .ds-page-title")', 'the locked page');
        await at(page, 1280, 860, 'light', 'Bloqueada');
        await at(page, 1280, 860, 'dark', 'Bloqueada');
        await at(page, 390, 844, 'light', 'Bloqueada');
      } finally { await s.close(); }
    }

    // The first time with an assistant ready: one line, the demo's box and «Empezar».
    {
      const s = await start({ firstTime: 'pending' });
      try {
        await page.goto(await s.signIn());
        await page.waitFor('!!document.querySelector(".first-run .first-run-ready")', 'the first time, ready');
        await at(page, 1280, 860, 'light', 'Primera vez, lista');
        await at(page, 1280, 860, 'dark', 'Primera vez, lista');
        await at(page, 390, 844, 'light', 'Primera vez, lista');
      } finally { await s.close(); }
    }

    // The first time with nothing ready: Claude Code signed out, each way open in turn.
    {
      const s = await start({ firstTime: 'pending', prepare: 'pending' }, { signedOut: true });
      try {
        await page.goto(await s.signIn());
        await page.waitFor('!!document.querySelector(".first-run .prepare-choice")', 'the first time, the ways');
        await at(page, 1280, 860, 'light', 'Primera vez, sin asistente');
        await page.eval(`document.querySelector('.prepare-choice[data-choice="key"]').click(); true`);
        // The menu lists the services once the server answered: one of them is there.
        await page.waitFor('document.querySelectorAll(".first-run-key select option").length > 1', 'the key form with its services');
        await at(page, 1280, 860, 'light', 'Primera vez, la clave');
        await at(page, 1280, 860, 'dark', 'Primera vez, la clave');
        await at(page, 390, 844, 'light', 'Primera vez, la clave');
        await page.eval(`document.querySelector('.prepare-choice[data-choice="account"]').click(); true`);
        await page.waitFor('!!document.querySelector(".first-run-panel code")', 'the account command');
        await at(page, 1280, 860, 'light', 'Primera vez, la cuenta');
        if (await page.eval<boolean>('!!document.querySelector(\'.prepare-choice[data-choice="try"]\')')) {
          await page.eval(`document.querySelector('.prepare-choice[data-choice="try"]').click(); true`);
          await page.waitFor('!!document.querySelector(".first-run .try-note")', 'the warning of the free models');
          await at(page, 1280, 860, 'light', 'Primera vez, probar gratis');
          await at(page, 390, 844, 'dark', 'Primera vez, probar gratis');
        }
      } finally { await s.close(); }
    }

    // A server's question of the developer tools: two answers, each with what it changes.
    {
      const s = await start({ modules: { version: 1, profile: 'development', overrides: {}, pending: true } });
      try {
        await page.goto(await s.signIn());
        await page.waitFor('document.querySelectorAll(".first-profile .prepare-choice").length === 2', 'the developer tools question');
        await at(page, 1280, 860, 'light', 'Herramientas de desarrollo');
        await at(page, 1280, 860, 'dark', 'Herramientas de desarrollo');
        await at(page, 390, 844, 'light', 'Herramientas de desarrollo');
      } finally { await s.close(); }
    }

    // A new install past its welcome: «Primeros pasos» on the cover, their guide in Ajustes and a
    // project nobody has worked in (Mi Espacio, just made).
    {
      const s = await start({ firstTime: 'pending' });
      try {
        const space = (await (await s.post('/api/first-time', { action: 'start' })).json()) as { id: string };
        assert.equal((await s.post('/api/first-time', { action: 'begin', demo: false })).ok, true, 'the welcome is answered');
        await page.setViewport(1280, 860);
        await page.goto(await s.signIn());
        for (const [route, shows, what] of [
          ['your-turn', '.bt-today .bt-first-steps', 'Primeros pasos'],
          ['settings/firstSteps', '.bt-guide-steps .bt-task-md p', 'La guía de Primeros pasos'],
          [`project/${space.id}`, '.bt-project-start .bt-ask-examples', 'Un proyecto nuevo'],
        ] as const) {
          await page.eval(`location.hash = ${JSON.stringify(route)}; true`);
          await page.waitFor(`!!document.querySelector(${JSON.stringify(shows)})`, what);
          await at(page, 1280, 860, 'light', what);
          await at(page, 390, 844, 'light', what);
        }
      } finally { await s.close(); }
    }

    // Te toca with no assistant ready: what is missing, on a computer and on a phone.
    {
      const s = await start({}, { signedOut: true });
      try {
        await page.goto(await s.signIn());
        await page.waitFor('!!document.querySelector(".bt-today .bt-launch-none")', 'the cover without an assistant');
        await at(page, 1280, 860, 'light', 'Te toca sin asistente');
        await at(page, 390, 844, 'light', 'Te toca sin asistente');
      } finally { await s.close(); }
    }

    // Closed: the close tells the page and the server is kept alive here.
    {
      const s = await start();
      try {
        await page.goto(await s.signIn());
        await page.waitFor('!!document.querySelector(".bt-app-shell")', 'the shell');
        const res = await s.post('/api/restart/prepare', { kind: 'close' });
        assert.equal(res.ok, true, 'the close starts');
        await page.waitFor('!!document.querySelector(".closed-page .ds-page-title")', 'the closed page');
        await at(page, 1280, 860, 'light', 'Cerrada');
        await at(page, 1280, 860, 'dark', 'Cerrada');
        await at(page, 390, 844, 'light', 'Cerrada');
      } finally { await s.close(); }
    }

    // A module that is off, with the development profile and with Office.
    {
      const s = await start();
      try {
        await page.goto(await s.signIn());
        await page.waitFor('!!document.querySelector(".bt-app-shell")', 'the shell');
        assert.equal((await s.post('/api/modules', { id: 'mail', on: false })).ok, true, 'mail goes off');
        await page.eval(`location.hash = 'mail'; true`);
        await page.waitFor('!!document.querySelector(".module-off .ds-page-title")', 'the module-off page');
        await at(page, 1280, 860, 'light', 'Módulo apagado');
        await at(page, 1280, 860, 'dark', 'Módulo apagado');
        await at(page, 390, 844, 'light', 'Módulo apagado');

        assert.equal((await s.post('/api/modules/profile', { profile: 'office' })).ok, true, 'the Office profile starts');
        // Office turns the office modules on: Correo appears where development had it off. That is
        // the page's signal that the profile is on before mail is turned off again for the check.
        await page.waitFor('!!document.querySelector(".bt-mail-welcome")', 'the mail screen that only Office opens');
        assert.equal((await s.post('/api/modules', { id: 'mail', on: false })).ok, true, 'mail goes off in Office');
        await page.waitFor('!!document.querySelector(".module-off .ds-page-title")', 'the module-off page in Office');
        await at(page, 1280, 860, 'light', 'Módulo apagado en Oficina');
      } finally { await s.close(); }
    }
  } finally {
    await b.close();
    await profile.cleanup().catch(() => {});
  }
});
