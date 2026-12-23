import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp, DEFAULT_WEB_ROOT } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MemorySecrets } from './support/mail-service.ts';
import { findChrome } from './chrome.ts';
import { openBrowser } from './browser.ts';
import { tempDir } from './helpers.ts';

/**
 * The rows of Correo as a real browser draws them: the quick actions of a row (Normal, Spam and the
 * rest) come as a layer over its date, so the row and the list keep their height under the mouse;
 * and «Comprobar ahora» is a button of its own, away from the check of «seleccionar todos». On a
 * phone, «Redactar» covers neither the last row nor the answers of a thread, and each answer is once.
 */

const chrome = await findChrome();
const skip = !chrome && 'no Chrome here';

interface RowShape { row: number; list: number; actions: { inside: boolean } }
/** What the first row and the whole list measure, and whether the actions lie inside the row's box. */
const ROW_SHAPE = `(() => {
  const row = document.querySelector('.bt-mail-row');
  const actions = row.querySelector('.bt-mail-row-actions');
  const r = row.getBoundingClientRect();
  const a = actions.getBoundingClientRect();
  return {
    row: Math.round(r.height),
    list: Math.round(document.querySelector('.bt-mail-rows').scrollHeight),
    actions: { inside: a.top >= r.top - 1 && a.bottom <= r.bottom + 1 },
  };
})()`;

test('the row of the list keeps its height while its quick actions show', { skip, timeout: 300_000 }, async () => {
  const { dir, cleanup } = await tempDir('battuta-mail-row-');
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done', modules: { profile: 'development', overrides: {} } }));
  const secrets = new MemorySecrets();
  await secrets.set('mail.a1', Buffer.from('secreto').toString('base64url'));
  // The account's server is a closed port: the screen is what is measured, not a sync.
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
      smtp: { host: '127.0.0.1', port: 1, tls: 'plain' },
      aliases: [],
    }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, webRoot: DEFAULT_WEB_ROOT, engine: new FakeEngine(), mailOn: true, secrets,
  });
  let raw: SqliteDataStore | null = null;
  let browser: Awaited<ReturnType<typeof openBrowser>> | null = null;
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const open = async (): Promise<string> => ((await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string }).code;
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: await open() }) })).json()) as { session: string };
    await fetch(`${base}/api/demo-project/answer`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: '{}' });
    const link = await open();

    raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
    const data = guardDataStore(raw, app.principal);
    const store = new MailStore({ store: data, person: app.principal });
    await store.open();
    const now = Date.now();
    const thread = (subject: string, i: number): MailStoredMessage => ({
      account: 'a1', folder: 'INBOX', uid: i + 1, uidValidity: 1,
      messageId: `<row${i + 1}@example.com>`, inReplyTo: null, references: null,
      date: now - i * 60_000, receivedAt: now - i * 60_000,
      from: { name: 'Bea', address: 'bea@example.net' }, to: [{ name: 'Ana', address: 'ana@example.com' }], cc: [],
      subject, snippet: '¿Nos lo confirmas?', text: 'Hola, Ana:\n\n¿Nos lo confirmas?',
      html: null, attachments: [], hasAttachments: false, size: 100,
      category: 'important', important: true, classify: 'done',
    });
    const messages: MailStoredMessage[] = [
      ...['Presupuesto de diciembre', 'Factura de noviembre', 'Reunión del jueves'].map(thread),
      // «Por revisar»: a message the model has not decided, which on a phone has a line of its own
      // under the row's text.
      { ...thread('Una duda del presupuesto', 3), category: 'review', important: false, classify: 'done', reason: 'doubtful' },
      // Enough mail in «Todos» for the phone's list to scroll, and a thread of two messages on top.
      ...Array.from({ length: 14 }, (_, i): MailStoredMessage => ({ ...thread(`Aviso ${i + 1}`, i + 4), category: 'normal', important: false })),
      { ...thread('Re: Presupuesto de diciembre', 18), date: now, receivedAt: now, inReplyTo: '<row1@example.com>', references: '<row1@example.com>' },
    ];
    await store.writeBatch('a1', 'INBOX', messages, { uidValidity: 1, lastUid: messages.length, baselineAt: 1, lastSyncAt: 1 });

    browser = await openBrowser(chrome!, dir, 1280, 860);
    const page = browser.page;
    await page.goto(`${base}/#c=${link}&to=mail`);
    await page.waitFor(`document.querySelectorAll('.bt-mail-row').length >= 3`, 'the rows of the list');
    // By its name alone: a tab's button also says how many wait in it.
    const tab = (name: string): Promise<unknown> => page.eval(`[...document.querySelectorAll('.bt-mail-tabs [role="tab"]')].find((el) => el.textContent.startsWith(${JSON.stringify(name)})).click()`);

    // Still, with the mouse away: the row's height and the list's.
    const still = await page.eval<RowShape>(ROW_SHAPE);
    await page.mouseMove('.bt-mail-row');
    await page.waitFor(`getComputedStyle(document.querySelector('.bt-mail-row .bt-mail-row-actions')).display !== 'none'`, 'the quick actions of the row under the mouse');
    const hovered = await page.eval<RowShape>(ROW_SHAPE);
    assert.equal(hovered.row, still.row, `the row keeps its height under the mouse (${JSON.stringify({ still, hovered })})`);
    assert.equal(hovered.list, still.list, 'and the list does not grow a scroll line');
    assert.equal(hovered.actions.inside, true, 'the actions are a layer inside the row, not a line under it');

    // «Comprobar ahora»: a button of its own, not the check's twin.
    const tools = await page.eval<{ tag: string; gap: number; icon: boolean }>(`(() => {
      const check = document.querySelector('.bt-mail-toolrow .ds-check, .bt-mail-toolrow .bt-mail-all');
      const now = document.querySelector('.bt-mail-check');
      return { tag: now?.tagName ?? '', gap: Math.round(now.getBoundingClientRect().left - check.getBoundingClientRect().right), icon: !!now?.querySelector('svg') };
    })()`);
    assert.equal(tools.tag, 'BUTTON', 'it is a button');
    assert.equal(tools.icon, true, 'with its own icon');
    assert.ok(tools.gap >= 8, `away from the check of «seleccionar todos» (${tools.gap} px)`);

    // On a phone, the «Por revisar» row keeps its quick answers as a line under the text: the
    // layer of the row's own actions never reaches it.
    await page.setViewport(390, 844);
    // No model classifies here, so Correo opened in «Todos».
    await tab('Importantes');
    await page.waitFor(`!!document.querySelector('.bt-mail-review')`, 'the review block on the phone');
    await page.click('Ver los 1');
    await page.waitFor(`!!document.querySelector('.bt-mail-row.bt-mail-review-row .bt-mail-review-phone')`, 'the review row');
    const review = await page.eval<{ position: string; transform: string; shadow: string; below: boolean }>(`(() => {
      const row = document.querySelector('.bt-mail-row.bt-mail-review-row');
      const line = row.querySelector('.bt-mail-review-phone');
      const text = row.querySelector('.ds-row');
      const a = line.getBoundingClientRect();
      const t = text.getBoundingClientRect();
      const cs = getComputedStyle(line);
      return { position: cs.position, transform: cs.transform, shadow: cs.boxShadow, below: a.top >= t.bottom - 1 };
    })()`);
    assert.equal(review.position, 'relative', 'the line is not the layer of a row');
    assert.equal(review.transform, 'none');
    assert.equal(review.shadow, 'none', 'and it brings no layer shadow');
    assert.equal(review.below, true, 'it goes under the text, where it was');

    // «Redactar» floats over the phone's list: the last row can still be read whole over it.
    await tab('Todos');
    await page.waitFor(`document.querySelectorAll('.bt-mail-row').length >= 15`, 'every mail');
    const last = await page.eval<{ row: number; fab: number; scrolls: boolean }>(`(() => {
      const body = document.querySelector('.bt-mail-listbody');
      body.scrollTop = body.scrollHeight;
      const rows = [...document.querySelectorAll('.bt-mail-row')];
      return { row: rows.at(-1).getBoundingClientRect().bottom, fab: document.querySelector('.bt-mail-compose-fab').getBoundingClientRect().top, scrolls: body.scrollHeight > body.clientHeight };
    })()`);
    assert.ok(last.scrolls, 'the list is longer than the screen');
    assert.ok(last.row <= last.fab, `the last row ends over «Redactar» (${JSON.stringify(last)})`);

    // Choosing several, the bar with what to do with them is not under «Redactar» either.
    const seen = (selector: string): string => `[...document.querySelectorAll('${selector}')].filter((el) => el.checkVisibility())`;
    await page.eval(`document.querySelector('.bt-mail-row .ds-check input, .bt-mail-row input[type=checkbox]').click()`);
    await page.waitFor(`!!document.querySelector('.bt-mail-selbar')`, 'the selection bar');
    assert.equal(await page.eval<number>(`${seen('.bt-mail-compose-fab')}.length`), 0, 'no «Redactar» over the selection bar');
    await page.eval(`document.querySelector('.bt-mail-selbar-close').click()`);
    await page.waitFor(`${seen('.bt-mail-compose-fab')}.length === 1`, 'and it comes back');

    // The open thread: its foot has the two answers, whole, once each and with nothing over them;
    // archive and trash are in the bar at the top. An older message still has its own answers.
    await page.eval(`[...document.querySelectorAll('.bt-mail-row .ds-row')].find((el) => /Presupuesto de diciembre/.test(el.textContent)).click()`);
    await page.waitFor(`!!document.querySelector('.bt-mail-reader-foot') && document.querySelectorAll('.bt-mail-old').length === 1`, 'the thread and its foot');
    const foot = await page.eval<{ labels: string[]; inside: boolean; covered: string[]; all: number; reply: number; fab: number; top: string[] }>(`(() => {
      const buttons = [...document.querySelectorAll('.bt-mail-reader-foot button')];
      const named = (name) => ${seen('.bt-mail-reader button')}.filter((b) => b.textContent.trim() === name).length;
      return {
        labels: buttons.map((b) => b.textContent.trim()),
        inside: buttons.every((b) => { const r = b.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && b.scrollWidth <= b.clientWidth; }),
        covered: buttons.filter((b) => { const r = b.getBoundingClientRect(); return !b.contains(document.elementFromPoint(r.right - 6, r.top + r.height / 2)); }).map((b) => b.textContent.trim()),
        all: named('Responder a todos'), reply: named('Responder'), fab: ${seen('.bt-mail-compose-fab')}.length,
        top: ${seen('.bt-mail-rbar button')}.map((b) => b.getAttribute('aria-label')),
      };
    })()`);
    assert.deepEqual(foot.labels, ['Responder', 'Responder a todos']);
    assert.equal(foot.inside, true, 'the two fit in the phone');
    assert.deepEqual(foot.covered, [], 'nothing over them');
    assert.equal(foot.fab, 0, '«Redactar» is the list\'s');
    assert.equal(foot.reply, 1, 'one «Responder»');
    assert.equal(foot.all, 1, 'one «Responder a todos»');
    assert.ok(foot.top.includes('Archivar') && foot.top.includes('Papelera'), `archive and trash at the top (${foot.top.join(', ')})`);
    await page.eval(`document.querySelector('.bt-mail-old summary').click()`);
    await page.waitFor(`${seen('.bt-mail-old .bt-mail-message-actions button')}.filter((b) => /^Responder/.test(b.textContent.trim())).length === 2`, 'an older message keeps its own answers');
  } finally {
    await browser?.close();
    await raw?.close();
    await app.close();
    await cleanup();
  }
});
