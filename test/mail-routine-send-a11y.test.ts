import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, DEFAULT_WEB_ROOT } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailDrafts } from '../src/core/mail/drafts.ts';
import { MailRoutineSendStore } from '../src/core/mail/routine-send/store.ts';
import { findChrome } from './chrome.ts';
import { openBrowser } from './browser.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

/**
 * «Puede enviar correo sin preguntarme» in a real page: the routine's «Correo» section, turned on
 * through its warning (the server's answer is waited for), and a routine's email left as a draft in
 * «Te toca» with Enviar, Editar and Descartar. Both pass axe in both themes, at 1280 and 390.
 */
const chrome = await findChrome();
const built = await readFile(join(DEFAULT_WEB_ROOT, 'app.js')).then(() => true, () => false);
const skip = chrome && built ? false : chrome ? 'no built page (npm run build:web)' : 'no Chrome here';

test('axe: a routine’s «Correo» section and its email in «Te toca» have no violations (light and dark, desktop and phone)', { skip, timeout: 180_000 }, async () => {
  const { dir, cleanup } = await tempDir('battuta-mail-routine-send-axe-');
  const shots = join(process.cwd(), '.battuta-tmp', 'shots-routine-send');
  await mkdir(shots, { recursive: true });
  const home = join(dir, 'home');
  const project = join(dir, 'proyecto');
  await mkdir(home, { recursive: true });
  await mkdir(project, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done', modules: { profile: 'development', overrides: {} } }));
  const now = Date.now();
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, smtp: { host: '127.0.0.1', port: 1, tls: 'plain' },
      hiddenFolders: [], aliases: [], keepImported: 5_000, notices: 'important',
    }],
  }));
  await writeFile(join(home, 'routines.json'), JSON.stringify({
    version: 1,
    routines: [{ id: 'acuses', name: 'Acuses de recibo', projectPath: project, kind: 'flow', flow: { name: 'acuses', version: 'a'.repeat(64) }, schedule: '0 8 * * *', missed: 'once', notify: 'problems', paused: false, createdAt: now, lastCheck: now }],
    runs: [],
  }));
  // A routine's email left as a draft, waiting in «Te toca».
  const raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
  let askId = '';
  try {
    const person = { id: 'local', name: 'local' };
    const data = guardDataStore(raw, person);
    const drafts = new MailDrafts({ store: data, person });
    await drafts.open();
    const draft = await drafts.insert({
      account: 'a1', message: '', thread: '', from: '', fromName: null, to: 'bea@example.com', toName: null, replyToDiffers: false,
      subject: 'Recibida tu factura', text: 'Hola, Bea: la he recibido. Gracias.', state: 'pending', createdAt: now - 60_000, savedAt: now - 60_000,
      sync: 'local', kind: 'new', by: 'flow', byName: 'Acuses de recibo', toAll: [{ name: null, address: 'bea@example.com' }], cc: [], bcc: [],
    });
    const asks = new MailRoutineSendStore({ store: data, person });
    await asks.open();
    askId = await asks.ask({
      routine: 'acuses', at: now - 60_000, account: 'a1', routineName: 'Acuses de recibo', project,
      recipients: ['bea@example.com'], subject: 'Recibida tu factura', draft: draft.id, reason: 'new-address',
    });
  } finally { await raw.close(); }

  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: DEFAULT_WEB_ROOT, engine: new FakeEngine(), mailOn: true,
  });
  let browser: Awaited<ReturnType<typeof openBrowser>> | null = null;
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const open = async () => ((await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string }).code;
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: await open() }) })).json()) as { session: string };
    const get = async <T>(path: string): Promise<T> => (await (await fetch(`${base}${path}`, { headers: { 'x-battuta-session': session } })).json()) as T;
    browser = await openBrowser(chrome!, dir, 1280, 860);
    const page = browser.page;
    const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
    const runAxe = (context: string) => page.eval<{ id: string; nodes: { target: string[] }[] }[]>(`axe.run(${context}, {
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
    /** Nothing on its way before the colours are read: a sheet opening or a width changing. What never ends (a pulse) does not hold it. */
    const still = async (what: string): Promise<void> => {
      await page.eval(frames);
      await until(() => page.eval<boolean>(`document.getAnimations().every((a) => a.playState !== "running" || a.effect?.getTiming?.().iterations === Infinity)`), what);
    };
    const each = async (what: string, context: string, shot: string, before?: () => Promise<void>): Promise<void> => {
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        for (const [width, height, where] of [[1280, 860, 'desktop'], [390, 844, 'phone']] as const) {
          await page.setViewport(width, height);
          await page.eval(frames);
          await before?.();
          await still(`the page to settle at ${where}`);
          const found = await runAxe(context);
          assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `${what} · ${scheme} · ${where}\n${JSON.stringify(found, null, 2)}`);
          await page.screenshot(join(shots, `${shot}-${scheme}-${width}.png`));
        }
      }
      await page.setViewport(1280, 860);
      await theme('light');
    };

    // The routine's Ajustes: «Correo», off.
    await page.goto(`${base}/#c=${await open()}&to=your-turn`);
    await page.waitFor(`!!document.querySelector('[data-turn-key]')`, 'the page signed in, with «Te toca»');
    await page.eval(`location.hash = '#/routines/r-acuses?tab=settings'`);
    const section = `document.querySelector('section[aria-labelledby="rt-mail-send-h"]')`;
    await page.waitFor(`!!${section}?.querySelector('[role="switch"]')`, 'the «Correo» section with its switch');
    await page.eval(axe);
    const toSection = async () => { await page.eval(`${section}.scrollIntoView({ block: 'start' }); ${frames}`); };
    await each('Correo, off', section, 'routine-mail-off', toSection);
    // Turned on through its warning: the click on the switch itself, then the box's own button.
    await page.eval(`${section}.querySelector('[role="switch"]').click()`);
    await page.waitFor(`!!${section}.querySelector('.rt-confirm')`, 'the warning before turning it on');
    assert.match(await page.eval<string>(`${section}.querySelector('.rt-confirm').textContent`), /en tu nombre sin preguntarte: como mucho 5 cada 24 horas/);
    await each('Correo, the warning', section, 'routine-mail-warning', toSection);
    await page.eval(`[...${section}.querySelectorAll('.rt-confirm button')].find((b) => b.textContent.trim() === 'Puede enviar correo sin preguntarme').click()`);
    await until(async () => (await get<{ allowed: boolean }>('/api/routines/acuses/mail-send')).allowed, 'the permission saved on the server');
    await page.waitFor(`${section}.querySelector('[role="switch"]').getAttribute('aria-checked') === 'true'`, 'the switch on');
    await each('Correo, on', section, 'routine-mail-on', toSection);
    // Ajustes › Permisos lists it with the routine's name, where it can be taken away.
    const rules = await get<Array<{ actorName?: string; kind?: string; actions?: string[] }>>('/api/permissions');
    assert.ok(rules.some((r) => r.kind === 'mailbox' && r.actorName === 'Acuses de recibo' && r.actions?.includes('send')), JSON.stringify(rules));

    // «Te toca»: the routine's email, opened by its own row.
    await page.eval(`location.hash = '#/your-turn'`);
    const row = `document.querySelector('[data-turn-key="mail-send-${askId}"]')`;
    await page.waitFor(`!!${row}`, 'the routine’s email in «Te toca»');
    assert.match(await page.eval<string>(`${row}.textContent`), /Recibida tu factura/);
    await page.eval(`${row}.click()`);
    const sheet = `document.querySelector('.bt-inbox-sheet')`;
    await page.waitFor(`!!${sheet}?.querySelector('.flow-case-facts')`, 'its sheet with Enviar, Editar and Descartar');
    assert.match(await page.eval<string>(`${sheet}.textContent`), /va a alguien a quien no has escrito/);
    await each('Te toca, a routine’s email', sheet, 'turn-mail-send', async () => {
      // On the phone the list and the sheet share the screen: the row is opened again if it closed.
      if (!(await page.eval<boolean>(`!!${sheet}`))) { await page.eval(`${row}.click()`); await page.waitFor(`!!${sheet}`, 'the sheet again'); }
    });
    // Descartar: the draft goes on the server, and the row leaves «Te toca».
    await page.eval(`[...${sheet}.querySelectorAll('button')].find((b) => b.textContent.trim() === 'Descartar').click()`);
    await until(async () => (await get<{ asks: unknown[] }>('/api/mail/routine-asks')).asks.length === 0, 'the draft discarded on the server');
    await page.waitFor(`!${row}`, 'the row gone from «Te toca»');
    assert.deepEqual(page.errors, []);
  } finally {
    await browser?.close();
    await app.close();
    await cleanup();
  }
});
