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
 * and «Comprobar ahora» is a button of its own, away from the check of «seleccionar todos».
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
    ];
    await store.writeBatch('a1', 'INBOX', messages, { uidValidity: 1, lastUid: messages.length, baselineAt: 1, lastSyncAt: 1 });

    browser = await openBrowser(chrome!, dir, 1280, 860);
    const page = browser.page;
    await page.goto(`${base}/#c=${link}&to=mail`);
    await page.waitFor(`document.querySelectorAll('.bt-mail-row').length >= 3`, 'the rows of the list');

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
  } finally {
    await browser?.close();
    await raw?.close();
    await app.close();
    await cleanup();
  }
});
