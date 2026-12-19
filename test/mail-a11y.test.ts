import assert from 'node:assert/strict';
import test from 'node:test';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createServer as createHttpsServer } from 'node:https';
import { hasOpenSsl, testCert } from './support/tls-cert.ts';
import { join } from 'node:path';
import { createApp, DEFAULT_WEB_ROOT } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { MailSentStore } from '../src/core/mail/sent.ts';
import { MailDrafts } from '../src/core/mail/drafts.ts';
import { MailTagsStore } from '../src/core/mail/tags/store.ts';
import { keywordOf } from '../src/core/mail/tags/names.ts';
import { MailAttachmentFiles, type MailAttachmentIo } from '../src/core/mail/attachments/index.ts';
import { beginMailAttachment, readMailAttachment, removeMailAccount, removeMailAttachment, sweepMailParts } from '../src/system/attachments.ts';
import { startSmtpServer } from './support/smtp-server.ts';
import { findChrome } from './chrome.ts';
import { openBrowser } from './browser.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';

class MemorySecrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(n: string): Promise<string | null> { return this.values.get(n) ?? null; }
  async set(n: string, v: string): Promise<void> { this.values.set(n, v); }
  async delete(n: string): Promise<void> { this.values.delete(n); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const chrome = await findChrome();
const skip = chrome && hasOpenSsl() ? false : chrome ? 'no openssl here' : 'no Chrome here';

for (const start of ['development', 'office'] as const) {
  test(`axe: the Correo section has no violations (${start === 'development' ? 'with' : 'without'} development tools, light and dark, desktop and phone)`, { skip, timeout: 240_000 }, async () => {
    const { dir, cleanup } = await tempDir(`battuta-mail-axe-${start}-`);
    const home = join(dir, 'home');
    await mkdir(home, { recursive: true });
    await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done', modules: { profile: start, overrides: {} } }));
    const secrets = new MemorySecrets();
    await secrets.set('mail.a1', Buffer.from('secreto').toString('base64url'));
    const smtp = await startSmtpServer({ user: 'ana', password: 'secreto', refuseFrom: 'ventas@example.com' });
    await writeFile(join(home, 'mail.json'), JSON.stringify({
      version: 1,
      accounts: [{
        id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
        imap: { host: '127.0.0.1', port: 1, tls: 'plain' },
        smtp: { host: '127.0.0.1', port: smtp.port, tls: 'plain' },
        aliases: ['ventas@example.com'],
        // The signature of the main address: the window puts it under the text, with its own bar.
        signatures: { 'ana@example.com': '<p>Ana<br><em>Battuta</em></p>' },
      }],
      criteria: 'facturas', classify: { model: 'provider/model', budget: { maxTokens: 200_000, maxUsd: null }, ask: 'normal', reviewDays: 14 },
    }));
    const app = await createApp({
      env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
      port: 0, webRoot: DEFAULT_WEB_ROOT, engine: new FakeEngine(), mailOn: true, secrets: secrets as never,
    });
    let raw: SqliteDataStore | null = null;
    let browser: Awaited<ReturnType<typeof openBrowser>> | null = null;
    const cert = await testCert();
    const hits: string[] = [];
    const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Z6m8AAAAASUVORK5CYII=', 'base64');
    const pixel = createHttpsServer({ key: cert.key, cert: cert.cert }, (req, res) => {
      hits.push(req.url ?? '');
      res.writeHead(200, { 'content-type': 'image/png' });
      res.end(png);
    });
    await new Promise<void>((resolve) => pixel.listen(0, '127.0.0.1', () => resolve()));
    const pixelPort = (pixel.address() as { port: number }).port;
    try {
      const base = `http://127.0.0.1:${app.port}`;
      const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
      const post = (path: string, body: unknown) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      await post('/api/demo-project/answer', {});

      raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
      const data = guardDataStore(raw, app.principal);
      const store = new MailStore({ store: data, person: app.principal });
      await store.open();
      // The person's own tags: the column's group and «Etiquetar»'s rows pass axe too.
      const tags = new MailTagsStore({ store: data, person: app.principal });
      await tags.open();
      await tags.create({ account: 'a1', name: 'Facturas', color: 'accent', keyword: keywordOf('Facturas'), remote: 'Facturas' });
      await tags.create({ account: 'a1', name: 'Clientes', color: 'green', keyword: keywordOf('Clientes'), remote: 'Clientes' });
      const now = Date.now();
      const specs = [
        {
          subject: 'Factura de noviembre', from: 'bea@example.com', fromName: 'Bea', draft: 'pending' as const,
          to: 'facturas@example.com', toName: 'Facturas', differs: true,
          text: 'Hola, Bea:\n\nTe paso la factura de marzo.',
          html: `<p>Hola, adjunto la <b>factura</b>.</p><img src="https://127.0.0.1:${pixelPort}/pixel.png" alt="">`,
        },
        { subject: 'Informe de resultados', from: 'bea@example.com', fromName: 'Bea', draft: 'stale' as const, to: 'bea@example.com', toName: 'Bea', differs: false, text: 'Hola, Bea:\n\nAdjunto el informe.', html: null },
        { subject: 'Reunión del jueves', from: 'bea@example.com', fromName: 'Bea', draft: 'unknown' as const, to: 'bea@example.com', toName: 'Bea', differs: false, text: 'Hola, Bea:\n\nConfirmo la reunión.', html: null },
      ];
      const messages: MailStoredMessage[] = specs.map((spec, i) => ({
        account: 'a1', folder: 'INBOX', uid: i + 1, uidValidity: 1,
        messageId: `<axe${i + 1}@example.com>`, inReplyTo: null, references: null,
        date: now - i * 1_000, receivedAt: now - i * 1_000, from: { name: spec.fromName, address: spec.from },
        to: i === 0 ? [{ name: 'Ventas', address: 'ventas@example.com' }] : [], cc: [], subject: spec.subject, snippet: 'Un correo importante.', text: 'Hola, Ana:\n\n¿Me lo confirmas?',
        html: spec.html, size: 100, category: 'important', important: true, classify: 'done',
        // The reader's file cards (open, download) are part of what axe reads.
        ...(i === 0
          ? { attachments: [{ filename: 'Factura noviembre.pdf', safeName: 'Factura noviembre.pdf', mimeType: 'application/pdf', disposition: 'attachment', related: false, contentId: null, size: 12_000 }], hasAttachments: true }
          : { attachments: [], hasAttachments: false }),
      }));
      // «Todo» also shows a bulletin and an unverified sender: their labels and colours must pass axe.
      messages.push(
        {
          account: 'a1', folder: 'INBOX', uid: 4, uidValidity: 1,
          messageId: '<axe4@example.com>', inReplyTo: null, references: null,
          date: now - 10_000, receivedAt: now - 10_000, from: { name: 'Diseño', address: 'boletin@example.com' },
          to: [], cc: [], subject: 'Boletín de diseño', snippet: 'Las novedades del mes.', text: 'Novedades.',
          html: null, attachments: [], hasAttachments: false, size: 100, category: 'list', classify: 'skipped', notified: true,
        },
        {
          account: 'a1', folder: 'INBOX', uid: 5, uidValidity: 1,
          messageId: '<axe5@example.com>', inReplyTo: null, references: null,
          date: now - 11_000, receivedAt: now - 11_000, from: { name: 'Facturas', address: 'facturas@example.net' },
          to: [], cc: [], subject: 'Sin comprobar', snippet: 'Un remitente que no se puede verificar.', text: 'Adjunto.',
          html: null, attachments: [], hasAttachments: false, size: 100, category: 'auth', classify: 'skipped', notified: true,
        },
        ...[
          ['<axe6@example.com>', 'Propuesta de colaboración', 'doubtful'],
          ['<axe7@example.com>', 'Presupuesto de la reforma', 'budget'],
          ['<axe8@example.com>', 'Resumen del trimestre', 'doubtful'],
          ['<axe9@example.com>', 'Llamada el martes', 'doubtful'],
        ].map(([messageId, subject, reason], i) => ({
          account: 'a1', folder: 'INBOX', uid: 6 + i, uidValidity: 1,
          messageId: messageId!, inReplyTo: null, references: null,
          date: now - (12 + i) * 1_000, receivedAt: now - (12 + i) * 1_000,
          from: { name: 'Marta', address: 'marta@example.com' }, to: [], cc: [], subject: subject!,
          snippet: '¿Te viene bien esta semana?', text: 'Hola, Ana:\n\n¿Te viene bien esta semana?',
          html: null, attachments: [], hasAttachments: false, size: 100,
          category: 'review', reason: reason as 'doubtful' | 'budget', classify: 'done', notified: true,
        })),
        {
          account: 'a1', folder: 'INBOX', uid: 10, uidValidity: 1,
          messageId: '<axe10@example.com>', inReplyTo: null, references: null,
          date: now - 40_000, receivedAt: now - 40_000, from: { name: 'Estudio Sur', address: 'hola@estudio.example' },
          to: [], cc: [], subject: 'Correo de antes de conectar', snippet: 'Está en Normal, sin clasificar.', text: 'Hola.',
          html: null, attachments: [], hasAttachments: false, size: 100,
          category: 'normal', classify: 'skipped', notified: true, preconnect: true,
        },
      );
      // A message an earlier version archived only in Battuta: Correo asks once about it.
      messages.push({
        account: 'a1', folder: 'INBOX', uid: 11, uidValidity: 1,
        messageId: '<axe11@example.com>', inReplyTo: null, references: null,
        date: now - 50_000, receivedAt: now - 50_000, from: { name: 'Bea', address: 'bea@example.com' },
        to: [], cc: [], subject: 'Archivado antes', snippet: 'Archivado solo en Battuta.', text: 'Hola.',
        html: null, attachments: [], hasAttachments: false, size: 100, category: 'normal', classify: 'skipped', notified: true,
      });
      await store.writeBatch('a1', 'INBOX', messages, { uidValidity: 1, lastUid: messages.length, baselineAt: 1, lastSyncAt: 1 });
      await store.mark((await store.list('a1', { limit: 20 })).find((r) => Number(r.data.uid) === 11)!.id, { archived: true });
      // The account's folders, as a LIST would leave them: «Mover a» offers them.
      await store.saveFolders('a1', (['INBOX', 'Archive', 'Clientes'] as const).map((name) => ({
        node: { name, flags: [], delimiter: '/', role: name === 'INBOX' ? 'inbox' as const : name === 'Archive' ? 'archive' as const : null, display: name, parent: null, depth: 0, selectable: true },
        synced: true,
      })));
      const rows = await store.list('a1', { limit: 10 });
      // Read and the star in both states: a read row beside the unread ones, a star on, and one the
      // server does not keep (its tooltip and the reader's mark).
      const byUid = (uid: number) => rows.find((r) => Number(r.data.uid) === uid)!.id;
      await store.mark(byUid(4), { seen: true, serverSeen: true, flagged: true, serverFlagged: true });
      await store.mark(byUid(5), { flagged: true, flaggedLocal: true });
      const drafts = new MailDrafts({ store: data, person: app.principal });
      await drafts.open();
      for (const spec of specs) {
        const row = rows.find((r) => r.data.subject === spec.subject)!;
        await store.mark(row.id, { important: true, category: 'important', seen: false });
        await drafts.insert({
          account: 'a1', message: row.id, thread: String(row.data.threadKey ?? row.id),
          from: spec.from, fromName: spec.fromName, to: spec.to, toName: spec.toName, replyToDiffers: spec.differs,
          subject: `Re: ${spec.subject}`, text: spec.text, state: spec.draft, createdAt: now,
        });
      }
      // A draft of the person's with two files: the compose window with its chips is measured too.
      const attachIo: MailAttachmentIo = {
        begin: (account, maxBytes) => beginMailAttachment(home, account, maxBytes),
        read: (account, id) => readMailAttachment(home, account, id),
        remove: (account, id) => removeMailAttachment(home, account, id),
        removeAccount: (account) => removeMailAccount(home, account),
        sweepParts: (before) => sweepMailParts(home, before),
      };
      const attachmentFiles = new MailAttachmentFiles({ store: data, person: app.principal, io: attachIo });
      await attachmentFiles.open();
      const pdfFile = await attachmentFiles.save('a1', 'presupuesto.pdf', (async function* () { yield Buffer.from('%PDF-1.4 presupuesto'); })(), 25 * 1024 * 1024);
      const txtFile = await attachmentFiles.save('a1', 'notas.txt', (async function* () { yield Buffer.from('las notas de la llamada'); })(), 25 * 1024 * 1024);
      const withFiles = await drafts.insert({
        account: 'a1', message: '', thread: '', from: 'ana@example.com', fromName: null,
        to: 'bea@example.com', toName: 'Bea', replyToDiffers: false,
        subject: 'Presupuesto con adjuntos', text: 'Hola Bea: van el presupuesto y las notas.',
        state: 'pending', createdAt: now, kind: 'new', by: 'person', files: [pdfFile.id, txtFile.id],
      });
      await attachmentFiles.claim(withFiles.id, 'a1', [pdfFile.id, txtFile.id]);
      // A sent copy in the first thread: the row says «Respondido», the reader offers «Ver
      // respuesta» and the Sent filter has a row to show.
      const sentStore = new MailSentStore({ store: data, person: app.principal });
      await sentStore.open();
      await sentStore.save([{
        account: 'a1', folder: 'local', uid: 0, uidValidity: 0, messageId: '<axe-reply@example.com>',
        inReplyTo: '<axe1@example.com>', references: '<axe1@example.com>', date: now - 20_000, receivedAt: now - 20_000,
        from: { name: null, address: 'ana@example.com' }, to: [{ name: 'Bea', address: 'bea@example.com' }], cc: [],
        subject: 'Re: Factura de noviembre', snippet: 'Te la mando en cuanto la tenga.', text: 'Te la mando en cuanto la tenga.',
        size: 40, origin: 'local', sentByName: 'Ana',
      }]);

      const { code: link } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
      browser = await openBrowser(chrome!, dir, 1440, 900, { ignoreCertificateErrors: true });
      const page = browser.page;
      await page.goto(`${base}/#c=${link}&to=mail`);
      await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row')`, 'the mail rows');
      await page.waitFor(`!!document.querySelector('.bt-mail-review')`, 'the review strip');
      const axe = await readFile(createRequire(import.meta.url).resolve('axe-core/axe.min.js'), 'utf8');
      await page.eval(axe);
      // Measured once the screen stands still: nothing drawn again or rewritten for 300 ms and nothing
      // finite runs. A part drawn again a few frames after a change of width or theme (a notice coming
      // back in) was otherwise read halfway, its contrast short. Attributes are left out: an open menu
      // or tooltip writes its place again and again while it stays where it is.
      const quiet = `new Promise((ok) => {
        let n = 0;
        const o = new MutationObserver(() => n++);
        o.observe(document.body, { subtree: true, childList: true, characterData: true });
        setTimeout(() => { o.disconnect(); ok(n === 0 && document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming?.().iterations === Infinity)); }, 300);
      })`;
      const runAxe = async (context = 'document') => {
        await until(() => page.eval<boolean>(quiet), 'the screen standing still');
        return page.eval<{ id: string; nodes: { target: string[]; why: string }[] }[]>(`axe.run(${context}, {
          runOnly: { type: 'tag', values: ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] },
          resultTypes: ['violations'],
        }).then((r) => r.violations.map((v) => ({ id: v.id, nodes: v.nodes.map((n) => ({ target: n.target, why: (n.any[0]?.message || n.all[0]?.message || n.none[0]?.message || '').slice(0, 200) })) })))`);
      };
      const frames = 'new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)))';
      const openThread = async (subject: string): Promise<void> => {
        await page.eval(`(() => { const row = [...document.querySelectorAll('.bt-mail-rows .ds-row')].find((r) => r.textContent.includes(${JSON.stringify(subject)})); row?.click(); })()`);
        await page.waitFor(`!!document.querySelector('.bt-mail-reader')`, `the reader of ${subject}`);
        await page.waitFor(`!!document.querySelector('.bt-mail-draft')`, `the supervised reply of ${subject}`);
      };
      const back = async (): Promise<void> => {
        await page.eval(`document.querySelector('.bt-mail-back')?.click()`);
        await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row')`, 'the mail list');
      };
      // The buttons fade their background between themes (`.ds-btn`'s transition), and a window drawn
      // again for a phone comes in with an animation: axe measures only once nothing finite is running
      // (as the axe harness does), or it reads a colour halfway.
      const settledColours = `document.getAnimations().every((a) => a.playState !== 'running' || a.effect?.getTiming?.().iterations === Infinity)`;
      const theme = async (scheme: 'light' | 'dark'): Promise<void> => {
        // As the system would say it: the page's theme follows the system, and a hand-written data-theme
        // was written back by the app whenever its state came again.
        assert.equal(await page.eval<boolean>(`document.documentElement.dataset.theme === 'system'`), true, 'the page follows the system');
        await page.colorScheme(scheme);
        await page.eval(frames);
        await until(() => page.eval<boolean>(settledColours), `the ${scheme} colours to finish changing`);
      };
      const view = async (width: number, height: number): Promise<void> => {
        await page.setViewport(width, height);
        await page.eval(frames);
        await until(() => page.eval<boolean>(settledColours), `the colours to settle at ${width}×${height}`);
      };
      // The screen as the person sees it in the light theme, whatever the machine has set.
      await theme('light');
      const listed = await runAxe();
      assert.deepEqual(listed.filter((v) => v.id !== 'label-content-name-mismatch'), [], JSON.stringify(listed, null, 2));
      const readerAxe = async (label: string): Promise<void> => {
        // The reader, not the page shell: its own mobile heading is a separate screen's rule.
        const found = await runAxe(`document.querySelector('.bt-mail-reader')`);
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `${label}\n${JSON.stringify(found, null, 2)}`);
      };
      const partAxe = async (selector: string, label: string): Promise<void> => {
        const found = await runAxe(`document.querySelector(${JSON.stringify(selector)})`);
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `${label}\n${JSON.stringify(found, null, 2)}`);
      };

      // The question about the old marks, and «Mover a» open over a selection: both pass axe.
      await page.waitFor(`!!document.querySelector('[data-mail-legacy="ask"]')`, 'the question about the old marks');
      await page.eval(`[...document.querySelectorAll('.bt-mail-tools button')].find((b) => b.textContent.trim() === 'Seleccionar')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row-check input')`, 'the row checks');
      await page.eval(`document.querySelector('.bt-mail-rows .ds-row-check input')?.click()`);
      await page.waitFor(`document.querySelector('.bt-mail-selbar .bt-mail-move-to')?.getAttribute('aria-disabled') !== 'true'`, '«Mover a» on');
      await page.eval(`document.querySelector('.bt-mail-selbar .bt-mail-move-to')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-move-menu [role="menuitem"]')`, 'the folders of «Mover a»');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        for (const [width, height, where] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
          await view(width, height);
          await partAxe('.bt-mail-legacy', `Old marks question · ${scheme} · ${where}`);
          await partAxe('.bt-mail-move-menu', `«Mover a» · ${scheme} · ${where}`);
          await partAxe('.bt-mail-selbar', `Selection bar · ${scheme} · ${where}`);
        }
      }
      await view(1440, 900);
      await theme('light');
      await page.eval(`document.querySelector('.bt-mail-selbar-close')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-selbar')`, 'the selection closed');

      // «Etiquetar» open: its rows, each with its tone and what is on, and the new tag's fields.
      await page.eval(`[...document.querySelectorAll('.bt-mail-tools .ds-btn')].find((b) => b.textContent.trim() === 'Etiquetar')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-tagmenu .ds-row')`, 'the tag menu');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        for (const [width, height, where] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
          await view(width, height);
          await partAxe('.bt-mail-tagmenu', `«Etiquetar» · ${scheme} · ${where}`);
        }
      }
      await view(1440, 900);
      await theme('light');
      await page.key('Escape');
      await page.waitFor(`!document.querySelector('.bt-mail-tagmenu')`, 'the tag menu closed');

      // A thread open in its place, and the folders of the phone in their drawer: both pass axe.
      await openThread('Factura de noviembre');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `A thread open · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await readerAxe(`A thread open · ${scheme} · phone`);
      }

      // «Responder» opens the same window as «Responder a todos», with one recipient, the quote and
      // the signature of «Desde»: both themes, desk and phone, pass axe.
      const draftsNow = async (): Promise<string[]> => ((await (await fetch(`${base}/api/mail/drafts`, { headers: { 'x-battuta-session': session } })).json()) as { drafts: { id: string }[] }).drafts.map((d) => d.id);
      const draftsBeforeReply = await draftsNow();
      await view(1440, 900);
      await theme('light');
      await page.eval(`[...document.querySelectorAll('.bt-mail-message-actions button')].find((b) => b.textContent.trim() === 'Responder')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-compose .bt-mail-compose-quote details')`, 'the reply window');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        for (const [width, height, where] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
          await view(width, height);
          await partAxe('.bt-mail-compose', `Reply window · ${scheme} · ${where}`);
        }
      }
      await view(1440, 900);
      await theme('light');
      await page.eval(`[...document.querySelectorAll('.bt-mail-compose .ds-btn')].find((b) => b.textContent.trim() === 'Descartar')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-compose')`, 'the reply window closed');
      for (const id of (await draftsNow()).filter((one) => !draftsBeforeReply.includes(one))) await post(`/api/mail/drafts/${id}/discard`, {});
      await view(390, 844);
      await theme('light');
      await back();
      await page.eval(`document.querySelector('.bt-mail-mobile-head button[aria-label="Carpetas"]')?.click()`);
      await page.waitFor(`!!document.querySelector('.ds-drawer')`, 'the folders drawer');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(390, 844);
        await partAxe('.ds-drawer', `The folders drawer · ${scheme} · phone`);
      }
      await theme('light');
      await page.eval(`document.querySelector('.ds-drawer-head button')?.click()`);
      await page.waitFor(`!document.querySelector('.ds-drawer')`, 'the folders drawer closed');
      await view(1440, 900);

      // «Redactar»: the window docked at the bottom right (a full screen on the phone), with Cc and
      // Cco open, passes axe in both themes and at both widths.
      await page.eval(`document.querySelector('.bt-mail-compose-new')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-compose')`, 'the compose window');
      await page.eval(`[...document.querySelectorAll('.bt-mail-compose .ds-btn')].find((b) => b.textContent.trim() === 'Cc')?.click()`);
      await page.eval(`[...document.querySelectorAll('.bt-mail-compose .ds-btn')].find((b) => b.textContent.trim() === 'Cco')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-compose input[placeholder="Cco"]')`, 'the Cco field');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        await partAxe('.bt-mail-compose', `Compose window · ${scheme} · desktop`);
        await view(390, 844);
        await partAxe('.bt-mail-compose', `Compose window · ${scheme} · phone`);
      }
      await view(1440, 900);
      await theme('light');
      await page.eval(`document.querySelector('.bt-mail-compose button[aria-label="Cerrar"]')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-compose')`, 'the compose window closed');

      // The window of a reply: the quoted original, folded under the text, and «Incluir el mensaje
      // citado» with its bar and its signature, passes axe in both themes at the desk.
      const draftsBefore = await draftsNow();
      await openThread('Factura de noviembre');
      await page.eval(`[...document.querySelectorAll('.bt-mail-message-actions button')].find((b) => b.textContent.trim() === 'Responder a todos')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-compose .bt-mail-compose-quote details')`, 'the reply window with its quote');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        await partAxe('.bt-mail-compose', `Reply window with its quote · ${scheme} · desktop`);
      }
      await theme('light');
      // The window's own quiet save writes the reply as a draft; «Descartar» takes it out again, and
      // a save still in flight when it closed leaves no row behind either: the Drafts list below is
      // what the fixture wrote and nothing else.
      await page.waitFor(`/Guardado en Borradores/.test(document.querySelector('.bt-mail-compose-status')?.textContent ?? '')`, 'the reply saved to the account');
      await page.eval(`[...document.querySelectorAll('.bt-mail-compose .ds-btn')].find((b) => b.textContent.trim() === 'Descartar')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-compose')`, 'the reply window closed');
      for (const id of (await draftsNow()).filter((one) => !draftsBefore.includes(one))) await post(`/api/mail/drafts/${id}/discard`, {});
      await back();

      // Ajustes › Correo, the card of the account with its signature editor open: its bar and its
      // address picker pass axe in both themes at the desk.
      await page.eval(`location.hash = '#/settings/mail'`);
      await page.waitFor(`!!document.querySelector('.mst-account-signature')`, 'the signature of the account');
      await page.eval(`(() => { const d = document.querySelector('.mst-account-signature'); if (d) d.open = true; })()`);
      await page.waitFor(`!!document.querySelector('.mst-account-signature [role="textbox"]')`, 'the signature editor');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        await partAxe('.mst-account-signature', `Signature editor · ${scheme} · desktop`);
      }
      await theme('light');
      await view(1440, 900);
      await page.eval(`location.hash = '#/mail'`);
      await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row')`, 'the mail list again');

      // «Por revisar» starts folded: the chevron opens it before its rows are measured.
      await page.eval(`document.querySelector('.bt-mail-review-toggle')?.click()`);
      await page.waitFor(`document.querySelectorAll('.bt-mail-review-row').length > 0`, 'the review rows');

      // «Por revisar» in both themes and at 390 px: its two buttons per row are 44 px and the
      // budget line stays inside the header.
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Review · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await partAxe('.bt-mail-review', `Review block · ${scheme} · phone`);
        const sizes = await page.eval<number[]>(`[...document.querySelectorAll('.bt-mail-review-row .bt-mail-review-phone .ds-btn')].filter((b) => b.getBoundingClientRect().height > 0).map((b) => b.getBoundingClientRect().height)`);
        assert.equal(sizes.length, 6, 'two buttons in each of the three rows');
        assert.equal(sizes.every((h) => h >= 44), true, `44 px in the review block · ${scheme}`);
        const lines = await page.eval<Array<{ fits: boolean; tops: number[] }>>(`[...document.querySelectorAll('.bt-mail-review-row .bt-mail-review-line')].map((line) => ({ fits: line.scrollWidth <= line.clientWidth + 1, tops: [...line.querySelectorAll('.ds-btn')].map((b) => Math.round(b.getBoundingClientRect().top)) }))`);
        assert.equal(lines.length, 3, 'one line in each of the three rows');
        assert.equal(lines.every((l) => l.fits && new Set(l.tops).size === 1), true, `the two buttons fit in one line · ${scheme}`);
      }
      await view(1440, 900);
      await theme('light');

      // «Todo», the «Ver» filter and the Spam label are also checked: the rows now carry colours
      // and a reason the earlier inbox did not have.
      const pickTab = async (label: string): Promise<void> => {
        await page.eval(`[...document.querySelectorAll('.bt-mail-tabs button')].find((b) => b.textContent.includes(${JSON.stringify(label)}))?.click()`);
      };
      const pickFolder = async (label: string): Promise<void> => {
        await page.eval(`[...document.querySelectorAll('.bt-mail-nav .ds-row')].find((r) => r.textContent.includes(${JSON.stringify(label)}))?.click()`);
      };
      await pickTab('Todos');
      await page.waitFor(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].some((r) => r.textContent.includes('Boletín de diseño'))`, 'the Todo rows');
      await page.waitFor(`!!document.querySelector('.bt-mail-previous')`, 'the old mail notice');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Todo · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await partAxe('.bt-mail-tools', `Todo toolbar · ${scheme} · phone`);
        await partAxe('.bt-mail-rows', `Todo rows · ${scheme} · phone`);
        await partAxe('.bt-mail-previous', `Old mail notice · ${scheme} · phone`);
        // At 390 px the text keeps the notice's width beside its icon, and its buttons go under it.
        const notice = await page.eval<{ banner: number; body: number; below: boolean }>(`(() => {
          const banner = document.querySelector('.bt-mail-previous .ds-banner').getBoundingClientRect();
          const body = document.querySelector('.bt-mail-previous .ds-banner-body').getBoundingClientRect();
          const actions = document.querySelector('.bt-mail-previous .bt-mail-previous-actions').getBoundingClientRect();
          return { banner: banner.width, body: body.width, below: actions.top >= body.bottom - 1 };
        })()`);
        assert.ok(notice.body >= notice.banner * 0.75, `the old mail notice's text is not squeezed · ${scheme}: ${JSON.stringify(notice)}`);
        assert.equal(notice.below, true, `its buttons under the text · ${scheme}`);
      }
      await view(1440, 900);
      await theme('light');
      await pickFolder('Enviados');
      await page.waitFor(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].some((r) => r.textContent.includes('Re: Factura de noviembre'))`, 'the Sent row');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Sent · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await partAxe('.bt-mail-tools', `Sent toolbar · ${scheme} · phone`);
        await partAxe('.bt-mail-rows', `Sent rows · ${scheme} · phone`);
      }
      await view(1440, 900);
      await theme('light');

      // «Borradores», its own list: the three drafts the specs left (pending, stale and unknown)
      // and the person's with its files, with their recipients, dates and warnings, pass axe in
      // both themes and at 390 px.
      await pickFolder('Borradores');
      await page.waitFor(`document.querySelectorAll('.bt-mail-drafts .bt-mail-rows .ds-row').length === 4`, 'the draft rows');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Drafts · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await partAxe('.bt-mail-drafts', `Drafts list · ${scheme} · phone`);
      }

      // The compose window with two files passes axe too: the chips, their × and the cap.
      await view(1440, 900);
      await theme('light');
      await page.eval(`[...document.querySelectorAll('.bt-mail-drafts .bt-mail-rows .ds-row')].find((r) => r.textContent.includes('Presupuesto con adjuntos'))?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-compose .ds-chip')`, 'the compose window with its files');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        await partAxe('.bt-mail-compose', `Compose window with files · ${scheme} · desktop`);
        await view(390, 844);
        await partAxe('.bt-mail-compose', `Compose window with files · ${scheme} · phone`);
      }
      await view(1440, 900);
      await theme('light');
      await page.eval(`document.querySelector('.bt-mail-compose button[aria-label="Cerrar"]')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-compose')`, 'the compose window with files closed');
      await page.waitFor(`!!document.querySelector('.bt-mail-drafts')`, 'the drafts list again');
      await view(1440, 900);
      await theme('light');
      await pickFolder('Enviados');
      await page.waitFor(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].some((r) => r.textContent.includes('Re: Factura de noviembre'))`, 'the Sent row again');
      await openThread('Re: Factura de noviembre');
      await page.eval(`[...document.querySelectorAll('.bt-mail-reader button')].find((b) => b.textContent.trim() === 'Ver respuesta')?.click()`);
      await page.waitFor(`document.activeElement?.classList.contains('bt-mail-message')`, 'the reply focused');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        await readerAxe(`Sent reply with «Ver respuesta» · ${scheme} · desktop`);
      }
      await view(1440, 900);
      await theme('light');
      await back();
      await pickFolder('Spam');
      await page.waitFor(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].some((r) => r.textContent.includes('Sin comprobar'))`, 'the Spam row');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Spam · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await partAxe('.bt-mail-rows', `Spam rows · ${scheme} · phone`);
      }

      // «Destacados»: a star on and one kept only in Battuta, a read row beside unread ones.
      await view(1440, 900);
      await theme('light');
      await pickFolder('Destacados');
      await page.waitFor(`document.querySelectorAll('.bt-mail-rows .bt-mail-star[aria-pressed="true"]').length === 2`, 'the two starred rows');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `Starred · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await partAxe('.bt-mail-rows', `Starred rows · ${scheme} · phone`);
      }
      await view(1440, 900);
      await theme('light');
      await pickFolder('Recibidos');
      await page.waitFor(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].some((r) => r.textContent.includes('Boletín de diseño'))`, 'the inbox again');

      // The quick buttons of the chosen row and the fixed selection bar also pass axe.
      await view(1440, 900);
      await theme('light');
      await page.eval(`document.querySelector('.bt-mail-rows .ds-row')?.focus()`);
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await partAxe('.bt-mail-rows', `the chosen row and its move buttons · ${scheme}`);
      }
      await theme('light');
      await page.eval(`[...document.querySelectorAll('.bt-mail-toolrow button')].find((b) => b.textContent.trim() === 'Seleccionar')?.click()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-selbar')`, 'the selection bar');
      await page.eval(`document.querySelector('.bt-mail-rows .ds-row')?.click()`);
      await page.waitFor(`document.querySelector('.bt-mail-selbar')?.textContent.includes('1 seleccionado')`, 'the checked row');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        const found = await runAxe();
        assert.deepEqual(found.filter((v) => v.id !== 'label-content-name-mismatch'), [], `the selection bar · ${scheme} · desktop\n${JSON.stringify(found, null, 2)}`);
        await view(390, 844);
        await partAxe('.bt-mail-selbar', `the selection bar · ${scheme} · phone`);
      }
      await view(1440, 900);
      await theme('light');
      await page.eval(`document.querySelector('.bt-mail-selbar-close')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-selbar')`, 'the selection bar closed');

      await view(1440, 900);
      await theme('light');
      await pickTab('Importantes');
      await page.waitFor(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].some((r) => r.textContent.includes('Factura de noviembre'))`, 'the important rows again');
      await page.waitFor(`[...document.querySelectorAll('.bt-mail-rows .ds-row')].some((r) => r.textContent.includes('Factura de noviembre') && r.textContent.includes('Respondido'))`, 'the replied mark');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        await partAxe('.bt-mail-rows', `Important rows with «Respondido» · ${scheme} · desktop`);
      }
      await view(1440, 900);
      await theme('light');

      let first = true;
      for (const spec of specs) {
        await openThread(spec.subject);
        if (first) {
          first = false;
          assert.equal(hits.length, 0, 'no remote image before consent');
          await page.eval(`document.querySelector('.bt-mail-reader button') && [...document.querySelectorAll('.bt-mail-reader button')].find((b) => b.textContent.trim() === 'Mostrar imágenes')?.click()`);
          await page.waitFor(`[...document.querySelectorAll('.bt-mail-reader button')].some((b) => b.textContent.trim() === 'Mostrar imágenes' && !b.offsetParent)`, 'the image consent', 2_000).catch(() => {});
          await until(() => hits.some((u) => u.includes('/pixel.png')), 'the image request after consent', 5_000);
          assert.equal(hits.some((u) => u.includes('/pixel.png')), true, 'after consent the frame asks for the image');
        }
        for (const scheme of ['light', 'dark'] as const) {
          await theme(scheme);
          for (const [width, height, where] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
            await view(width, height);
            await readerAxe(`${spec.subject} (${spec.draft}) · ${scheme} · ${where}`);
          }
        }
        await view(1440, 900);
        await theme('light');
        await back();
      }

      // The search: its field and its results (the first step) pass axe on a computer and a phone.
      await page.eval(`(() => {
        const input = document.querySelector('.bt-mail-searchbar input');
        input.focus();
        input.value = 'factura';
        input.dispatchEvent(new Event('input', { bubbles: true }));
        input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
      })()`);
      await page.waitFor(`!!document.querySelector('.bt-mail-search') && document.querySelector('.bt-mail-search').textContent.includes('Resultados para')`, 'the search results');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        await view(1440, 900);
        await partAxe('.bt-mail-search', `the search · ${scheme} · desktop`);
      }
      await view(390, 844);
      await theme('light');
      await partAxe('.bt-mail-search', 'the search · light · phone');
      await view(1440, 900);
      await page.eval(`document.querySelector('.bt-mail-search [aria-label="Cerrar la búsqueda"]')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-search')`, 'the search closed');
      await page.waitFor(`!!document.querySelector('.bt-mail-rows .ds-row')`, 'the list after the search');

      // «Responder» in a thread with an automatic draft, and the draft's «Editar» in the window:
      // both pass axe.
      const press = (scope: string, label: string) => page.eval(`[...document.querySelectorAll(${JSON.stringify(`${scope} button`)})].find((b) => b.textContent.trim() === ${JSON.stringify(label)})?.click()`);
      await openThread(specs[0]!.subject);
      await press('.bt-mail-message', 'Responder');
      await page.waitFor(`!!document.querySelector('.bt-mail-compose .bt-mail-compose-quote details')`, 'the reply window with its quote');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        for (const [width, height, where] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
          await view(width, height);
          await partAxe('.bt-mail-compose', `the reply window · ${scheme} · ${where}`);
        }
      }
      await view(1440, 900);
      await theme('light');
      await press('.bt-mail-compose', 'Descartar');
      await page.waitFor(`!document.querySelector('.bt-mail-compose')`, 'the reply window closed');
      await page.waitFor(`!!document.querySelector('.bt-mail-draft')`, 'the card again');
      await press('.bt-mail-draft', 'Editar');
      await page.waitFor(`!!document.querySelector('.bt-mail-compose .bt-mail-rich-text')?.textContent`, 'the draft in the window');
      await partAxe('.bt-mail-compose', 'the automatic draft in the window');

      // The alias is refused: the card says it, and the window says it and offers the main address.
      await page.eval(`document.querySelector('.bt-mail-compose button[aria-label="Cerrar"]')?.click()`);
      await page.waitFor(`!document.querySelector('.bt-mail-compose')`, 'the draft window closed');
      await page.waitFor(`!!document.querySelector('.bt-mail-draft')`, 'the card after the draft');
      await press('.bt-mail-draft', 'Enviar');
      await page.waitFor(`!!document.querySelector('.bt-mail-draft [data-mail-alias="refused"]')`, 'the card’s alias refusal');
      const cardStatus = await page.eval<string>(`document.querySelector('.bt-mail-draft [role="status"]')?.textContent ?? ''`);
      assert.match(cardStatus, /Battuta no puede enviar desde ventas@example\.com/, 'the card announces it');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        for (const [width, height, where] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
          await view(width, height);
          await readerAxe(`the card with the refused alias · ${scheme} · ${where}`);
        }
      }
      await view(1440, 900);
      await theme('light');
      await press('.bt-mail-draft', 'Editar');
      await page.waitFor(`!!document.querySelector('.bt-mail-compose .bt-mail-rich-text')?.textContent`, 'the refused draft in the window');
      await press('.bt-mail-compose', 'Enviar');
      await page.waitFor(`!!document.querySelector('.bt-mail-compose .bt-mail-compose-status')?.textContent.includes('Battuta no puede enviar desde ventas@example.com')`, 'the window’s alias refusal');
      await page.waitFor(`!![...document.querySelectorAll('.bt-mail-compose .ds-btn')].find((b) => b.textContent.trim() === 'Enviar con ana@example.com')`, 'the main address offered');
      for (const scheme of ['light', 'dark'] as const) {
        await theme(scheme);
        for (const [width, height, where] of [[1440, 900, 'desktop'], [390, 844, 'phone']] as const) {
          await view(width, height);
          await partAxe('.bt-mail-compose', `the reply with the refused alias · ${scheme} · ${where}`);
        }
      }
      assert.deepEqual(page.errors, []);
    } finally {
      await browser?.close();
      await new Promise<void>((resolve) => pixel.close(() => resolve()));
      await smtp.close().catch(() => {});
      await raw?.close().catch(() => {});
      await app.close();
      await cleanup();
    }
  });
}
