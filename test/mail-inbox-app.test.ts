import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { createApp } from '../src/wiring.ts';
import { FakeEngine } from '../src/engine/fake.ts';
import { SqliteDataStore } from '../src/system/data-store-sqlite.ts';
import { guardDataStore } from '../src/core/data-store.ts';
import { MailStore, type MailStoredMessage } from '../src/core/mail/store.ts';
import { tempDir } from './helpers.ts';
import { until } from './until.ts';
import { mac } from '../src/server/auth.ts';

class MemorySecrets {
  readonly kind = 'env' as const;
  readonly values = new Map<string, string>();
  async get(name: string): Promise<string | null> { return this.values.get(name) ?? null; }
  async set(name: string, value: string): Promise<void> { this.values.set(name, value); }
  async delete(name: string): Promise<void> { this.values.delete(name); }
  async check(): Promise<{ ok: true }> { return { ok: true }; }
}

const message = (n: number, over: Partial<MailStoredMessage> = {}): MailStoredMessage => ({
  account: 'a1', folder: 'INBOX', uid: n, uidValidity: 1,
  messageId: `<i${n}@example.com>`, inReplyTo: null, references: null,
  date: 1_000 + n, receivedAt: 1_000 + n,
  from: { name: 'Bea', address: 'bea@example.com' }, to: [], cc: [],
  subject: `Asunto ${n}`, snippet: `Linea ${n}`, text: `Cuerpo ${n}`,
  html: `<p>Cuerpo <b>${n}</b><img src="https://example.com/x.png"></p>`,
  attachments: [], hasAttachments: false, size: 10,
  category: 'normal', classify: 'pending',
  ...over,
});

test('the inbox API lists important threads, reads one and marks it without writing the server', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, }],
    corrections: [{ value: 'jefa@example.com', important: true }],
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), mailOn: true,
    secrets: new MemorySecrets() as never,
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };

    const raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
    const data = guardDataStore(raw, app.principal);
    const store = new MailStore({ store: data, person: app.principal });
    await store.open();
    await store.writeBatch('a1', 'INBOX', [message(1), message(2, { inReplyTo: '<i1@example.com>', references: '<i1@example.com>' })], { uidValidity: 1, lastUid: 2, baselineAt: 1, lastSyncAt: 1 });
    const id = (await store.list('a1', { limit: 10 })).find((r) => Number(r.data.uid) === 2)!.id;
    await store.mark(id, { important: true, category: 'important', classify: 'done' });

    const listed = (await (await fetch(`${base}/api/mail/inbox?filter=important`, { headers: h })).json()) as { threads: { id: string; accountName: string; important: boolean; messages: number }[]; accounts: { id: string }[]; model: boolean };
    assert.equal(listed.accounts[0]?.id, 'a1');
    assert.equal(listed.threads.length, 1);
    assert.equal(listed.threads[0]?.accountName, 'Trabajo');
    assert.equal(listed.threads[0]?.important, true);
    assert.equal(listed.model, false);

    const sent = (await (await fetch(`${base}/api/mail/inbox?filter=sent`, { headers: h })).json()) as { filter: string; threads: unknown[] };
    assert.equal(sent.filter, 'sent', 'the Sent filter is a valid one');
    assert.equal(sent.threads.length, 0, 'there is nothing sent yet');

    const thread = (await (await fetch(`${base}/api/mail/thread/${listed.threads[0]!.id}`, { headers: h })).json()) as { messages: { hasHtml: boolean; hasRemote: boolean; html?: unknown }[] };
    assert.equal(thread.messages[0]?.hasHtml, true);
    assert.equal(thread.messages[0]?.hasRemote, true);
    assert.equal('html' in (thread.messages[0] ?? {}), false, 'the raw body does not travel to the page');

    // Archiving is in the account now (/api/mail/relocate): a mark of an earlier version stays hidden as it was.
    assert.equal((await fetch(`${base}/api/mail/thread/${listed.threads[0]!.id}/mark`, { method: 'POST', headers: h, body: JSON.stringify({ archived: true }) })).status, 400);
    for (const row of await store.list('a1', { limit: 10 })) await store.mark(row.id, { archived: true });
    const all =(await (await fetch(`${base}/api/mail/inbox?filter=all`, { headers: h })).json()) as { threads: unknown[] };
    assert.equal(all.threads.length, 0);
    const archived = (await (await fetch(`${base}/api/mail/inbox?filter=archived`, { headers: h })).json()) as { threads: unknown[] };
    assert.equal(archived.threads.length, 1);

    // A new reply returns the thread to the list, and its latest mark decides.
    await store.writeBatch('a1', 'INBOX', [message(3, { messageId: '<i3@example.com>', inReplyTo: '<i1@example.com>', references: '<i1@example.com>', subject: 'Re: Asunto 2' })], { uidValidity: 1, lastUid: 3, baselineAt: 1, lastSyncAt: 1 });
    const revived = (await (await fetch(`${base}/api/mail/inbox?filter=all`, { headers: h })).json()) as { threads: unknown[] };
    assert.equal(revived.threads.length, 1, 'the new reply brings the archived thread back');
    assert.equal(((await (await fetch(`${base}/api/mail/inbox?filter=archived`, { headers: h })).json()) as { threads: unknown[] }).threads.length, 0);

    // A message without Message-ID has no thread key: it is its own thread and can be opened and marked.
    await store.writeBatch('a1', 'INBOX', [message(4, { messageId: null, subject: 'Sin identificador', category: 'important', important: true })], { uidValidity: 1, lastUid: 4, baselineAt: 1, lastSyncAt: 1 });
    const noId = (await (await fetch(`${base}/api/mail/inbox?filter=important`, { headers: h })).json()) as { threads: { id: string; subject: string }[] };
    const own = noId.threads.find((x) => x.subject === 'Sin identificador')!;
    assert.ok(own);
    assert.equal((await fetch(`${base}/api/mail/thread/${own.id}`, { headers: h })).status, 200);
    assert.equal((await fetch(`${base}/api/mail/thread/${own.id}/mark`, { method: 'POST', headers: h, body: JSON.stringify({ seen: true }) })).status, 200);
    assert.equal((await fetch(`${base}/api/mail/thread/${'f'.repeat(64)}/mark`, { method: 'POST', headers: h, body: JSON.stringify({ seen: true }) })).status, 404);

    // What an earlier version discarded only here is in «Archivados en Battuta» with the archived, as it was.
    const markOne = (body: unknown): Promise<Response> => fetch(`${base}/api/mail/mark`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const keptSubjects = async (account = ''): Promise<string[]> => ((await (await fetch(`${base}/api/mail/inbox?filter=archived${account}`, { headers: h })).json()) as { threads: { subject: string }[] }).threads.map((x) => x.subject);
    assert.equal((await markOne({ id: own.id, discarded: true })).status, 400, 'discarding is the trash in the account now');
    await store.mark(own.id, { discarded: true });
    assert.deepEqual(await keptSubjects(), ['Sin identificador'], 'the old discarded message is listed with the old archived');
    assert.deepEqual(await keptSubjects('&account=a1'), ['Sin identificador'], 'the same with all accounts and with one chosen');
    assert.equal((await markOne({ id: own.id, seen: false })).status, 200);
    const unmarked = await store.mark(own.id);
    assert.equal(unmarked?.data.seen, false, 'a message can be marked unread again');
    assert.equal(unmarked?.data.discarded, true, 'a field the patch does not name stays as it was');
    await store.mark(own.id, { discarded: false });
    assert.deepEqual(await keptSubjects(), []);
    // Kept out of the lists below, as an earlier version left it.
    await store.mark(own.id, { archived: true });
    assert.equal((await markOne({ id: 'f'.repeat(64), seen: true })).status, 404, 'an unknown message is not found');
    assert.equal((await markOne({ id: own.id })).status, 400, 'a mark with nothing to change is refused');

    // Each row carries its label and, when a rule set it, the reason in a code the screen words.
    await store.writeBatch('a1', 'INBOX', [
      message(5, { messageId: '<i5@example.com>', subject: 'Boletín', category: 'list', classify: 'skipped' }),
      message(6, { messageId: '<i6@example.com>', subject: 'Sin comprobar', category: 'auth', classify: 'skipped' }),
      message(7, { messageId: '<i7@example.com>', subject: 'Aviso', category: 'notice', classify: 'pending' }),
      message(8, { messageId: '<i8@example.com>', subject: 'Respuesta automática', category: 'reply', classify: 'skipped' }),
      message(9, { messageId: '<i9@example.com>', subject: 'Rebote', category: 'bounce', classify: 'skipped' }),
      message(10, { messageId: '<i10@example.com>', subject: 'Hilo mixto', category: 'normal', classify: 'skipped' }),
      message(11, {
        messageId: '<i11@example.com>', inReplyTo: '<i10@example.com>', references: '<i10@example.com>',
        subject: 'Re: Hilo mixto', category: 'important', important: true, classify: 'done',
      }),
      message(12, {
        messageId: '<i12@example.com>', subject: 'Importante del modelo', category: 'important', important: true,
        classify: 'done', model: 'provider/model',
      }),
      message(13, {
        messageId: '<i13@example.com>', subject: 'De la jefa', category: 'important', important: true,
        classify: 'done', from: { name: 'Jefa', address: 'jefa@example.com' },
      }),
      // A forged References points at an important thread. The last message is what the row shows,
      // and an unverified one keeps its Spam label: the earlier important one cannot rescue it.
      message(14, {
        messageId: '<i14@example.com>', subject: 'Factura original', category: 'important', important: true,
        classify: 'done', model: 'provider/model',
      }),
      message(15, {
        messageId: '<i15@example.com>', inReplyTo: '<i14@example.com>', references: '<i14@example.com>',
        subject: 'Re: Factura original', category: 'auth', classify: 'skipped',
        from: { name: 'Facturas', address: 'facturas@example.net' },
      }),
    ], { uidValidity: 1, lastUid: 15, baselineAt: 1, lastSyncAt: 1 });
    type Labelled = { id: string; subject: string; label: string; reason: string | null; important: boolean };
    const pick = (r: Labelled): { label: string; reason: string | null; important: boolean } => ({ label: r.label, reason: r.reason, important: r.important });
    const allRows = async (): Promise<Labelled[]> => ((await (await fetch(`${base}/api/mail/inbox?filter=all`, { headers: h })).json()) as { threads: Labelled[] }).threads;
    const row = async (subject: string): Promise<Labelled> => (await allRows()).find((x) => x.subject === subject)!;
    assert.deepEqual(pick(await row('Boletín')), { label: 'bulletin', reason: 'list', important: false });
    assert.deepEqual(pick(await row('Sin comprobar')), { label: 'spam', reason: 'unverified', important: false });
    assert.deepEqual(pick(await row('Aviso')), { label: 'normal', reason: 'service', important: false });
    assert.deepEqual(pick(await row('Respuesta automática')), { label: 'normal', reason: 'reply', important: false });
    assert.deepEqual(pick(await row('Rebote')), { label: 'normal', reason: 'bounce', important: false });
    assert.deepEqual(pick(await row('Re: Hilo mixto')), { label: 'important', reason: null, important: true }, 'any important message makes the thread important');
    assert.deepEqual(pick(await row('Importante del modelo')), { label: 'important', reason: 'criteria', important: true }, 'the model with the criteria is the reason');
    assert.deepEqual(pick(await row('De la jefa')), { label: 'important', reason: 'moved', important: true }, 'a correction is the person moving it');
    const forgedRow = await row('Re: Factura original');
    assert.deepEqual(pick(forgedRow), { label: 'spam', reason: 'unverified', important: false }, 'a forged References does not make the last unverified message important');
    const forgedThread = (await (await fetch(`${base}/api/mail/thread/${forgedRow.id}`, { headers: h })).json()) as { thread: { label: string; reason: string | null } };
    assert.deepEqual({ label: forgedThread.thread.label, reason: forgedThread.thread.reason }, { label: 'spam', reason: 'unverified' }, 'the reader keeps the same label');
    const only = async (filter: string): Promise<string[]> => ((await (await fetch(`${base}/api/mail/inbox?filter=${filter}`, { headers: h })).json()) as { threads: Labelled[] }).threads.map((x) => x.subject).sort();
    assert.deepEqual(await only('bulletin'), ['Boletín']);
    assert.deepEqual(await only('spam'), ['Re: Factura original', 'Sin comprobar'].sort());
    assert.deepEqual(await only('normal'), ['Aviso', 'Re: Asunto 2', 'Rebote', 'Respuesta automática'].sort(), 'the revived thread takes its latest message label');
    assert.deepEqual(await only('important'), ['De la jefa', 'Importante del modelo', 'Re: Hilo mixto'].sort(), 'a mixed thread is only under its important label, unless its last message is Spam');

    // A manual move is written now and undone exactly; the route keeps the label inside the four.
    const moved = (await (await fetch(`${base}/api/mail/move`, {
      method: 'POST', headers: h, body: JSON.stringify({ ids: [forgedRow.id], label: 'bulletin' }),
    })).json()) as { id: string; label: string; threads: number };
    assert.equal(moved.label, 'bulletin');
    assert.equal(moved.threads, 1);
    assert.deepEqual(await only('bulletin'), ['Boletín', 'Re: Factura original'].sort());
    assert.deepEqual(pick(await row('Re: Factura original')), { label: 'bulletin', reason: 'moved-unverified', important: false }, 'a bulletin moved by hand keeps the warning, not «lista de correo»');
    assert.equal((await fetch(`${base}/api/mail/move/${moved.id}/undo`, { method: 'POST', headers: h })).status, 200);
    assert.deepEqual(await only('spam'), ['Re: Factura original', 'Sin comprobar'].sort(), 'undo returns the forged thread to Spam');
    assert.equal((await fetch(`${base}/api/mail/move/${moved.id}/undo`, { method: 'POST', headers: h })).status, 404, 'one undo only');

    // Moving an unverified sender to Importante keeps the warning and never makes it verified.
    const authMove = (await (await fetch(`${base}/api/mail/move`, {
      method: 'POST', headers: h, body: JSON.stringify({ ids: [forgedRow.id], label: 'important' }),
    })).json()) as { id: string };
    assert.deepEqual(pick(await row('Re: Factura original')), { label: 'important', reason: 'moved-unverified', important: true });
    assert.deepEqual(await only('important'), ['De la jefa', 'Importante del modelo', 'Re: Factura original', 'Re: Hilo mixto'].sort());
    assert.equal((await store.importantUnnotified()).some((item) => item.message.id === forgedRow.id), false, 'a manual move never rings the bell');
    assert.equal((await fetch(`${base}/api/mail/move/${authMove.id}/undo`, { method: 'POST', headers: h })).status, 200);

    // A new message in a thread moved by hand does not take it out of the chosen label.
    const bulletinRow = await row('Boletín');
    const bulletinMove = (await (await fetch(`${base}/api/mail/move`, {
      method: 'POST', headers: h, body: JSON.stringify({ ids: [bulletinRow.id], label: 'spam' }),
    })).json()) as { id: string };
    await store.writeBatch('a1', 'INBOX', [
      message(16, {
        messageId: '<i16@example.com>', references: '<i5@example.com>', inReplyTo: '<i5@example.com>',
        subject: 'Nueva respuesta', category: 'normal', classify: 'skipped', receivedAt: 1_016,
      }),
    ], { uidValidity: 1, lastUid: 16, baselineAt: 1, lastSyncAt: 1 });
    assert.deepEqual(pick(await row('Nueva respuesta')), { label: 'spam', reason: 'moved', important: false }, 'the manual label stays after a new message');
    assert.ok((await only('spam')).includes('Nueva respuesta'));
    assert.equal((await fetch(`${base}/api/mail/move/${bulletinMove.id}/undo`, { method: 'POST', headers: h })).status, 200);

    // A later unverified or blocked message wins over the manual label: the warning is not hidden.
    const bounceRow = await row('Rebote');
    const bounceMove = (await (await fetch(`${base}/api/mail/move`, {
      method: 'POST', headers: h, body: JSON.stringify({ ids: [bounceRow.id], label: 'important' }),
    })).json()) as { id: string };
    await store.writeBatch('a1', 'INBOX', [
      message(18, {
        messageId: '<i18@example.com>', references: '<i9@example.com>', inReplyTo: '<i9@example.com>',
        subject: 'Respuesta sin verificar', category: 'auth', classify: 'skipped', receivedAt: 1_018,
        from: { name: 'Facturas', address: 'facturas@example.net' },
      }),
    ], { uidValidity: 1, lastUid: 18, baselineAt: 1, lastSyncAt: 1 });
    assert.deepEqual(pick(await row('Respuesta sin verificar')), { label: 'spam', reason: 'unverified', important: false }, 'the later auth message wins over the manual label');
    assert.ok((await only('spam')).includes('Respuesta sin verificar'));
    const lateThread = (await (await fetch(`${base}/api/mail/thread/${(await row('Respuesta sin verificar')).id}`, { headers: h })).json()) as { thread: { label: string; reason: string | null } };
    assert.deepEqual({ label: lateThread.thread.label, reason: lateThread.thread.reason }, { label: 'spam', reason: 'unverified' });
    assert.equal((await fetch(`${base}/api/mail/move/${bounceMove.id}/undo`, { method: 'POST', headers: h })).status, 200);

    assert.equal((await fetch(`${base}/api/mail/move`, {
      method: 'POST', headers: h, body: JSON.stringify({ ids: [forgedRow.id], label: 'later' }),
    })).status, 400, 'only the four labels');

    // The body has its own route and policy: the iframe gets a 60 s ticket, never the page's session.
    const ticket = async (images: boolean): Promise<string> => {
      const res = await fetch(`${base}/api/mail/body-token`, { method: 'POST', headers: h, body: JSON.stringify({ id, images }) });
      assert.equal(res.status, 200);
      return ((await res.json()) as { url: string }).url;
    };
    const hiddenUrl = await ticket(false);
    assert.match(hiddenUrl, /^\/api\/mail\/body\//);
    assert.equal((await fetch(`${base}/api/mail/body/${encodeURIComponent(id)}?images=0`)).status, 403, 'no ticket, no body');
    const hidden = await fetch(`${base}${hiddenUrl}`);
    assert.equal(hidden.status, 200);
    assert.match(hidden.headers.get('content-security-policy') ?? '', /img-src 'none'/);
    assert.match(hidden.headers.get('content-security-policy') ?? '', /frame-ancestors 'self'/);
    const hiddenBody = await hidden.text();
    assert.match(hiddenBody, /Cuerpo/);
    assert.equal(hiddenBody.includes('<img'), false);
    assert.equal(hiddenBody.includes('example.com/x.png'), false);
    assert.equal((await fetch(`${base}${hiddenUrl.replace('images=0', 'images=1')}`)).status, 403, 'the ticket names its image policy');
    const otherId = (await store.list('a1', { limit: 20 })).find((r) => Number(r.data.uid) === 1)!.id;
    assert.equal((await fetch(`${base}${hiddenUrl.replace(encodeURIComponent(id), encodeURIComponent(otherId))}`)).status, 403, 'the ticket names its message');

    const shownUrl = await ticket(true);
    const shown = await fetch(`${base}${shownUrl}`);
    assert.equal(shown.status, 200);
    assert.match(shown.headers.get('content-security-policy') ?? '', /img-src https:/);
    assert.match(await shown.text(), /<img src="https:\/\/example\.com\/x\.png"/);
    assert.equal((await fetch(`${base}${shownUrl.replace(/token=[^&]+$/, 'token=forged.signature')}`)).status, 403);
    assert.equal((await fetch(`${base}/api/mail/body-token`, { method: 'POST', headers: h, body: JSON.stringify({ id: 'f'.repeat(64), images: false }) })).status, 404);

    // The master token does not sign a body, and rotating it does not bless one signed with the old.
    const oldToken = app.token;
    const payload = Buffer.from(JSON.stringify({ p: app.principal.id, id, i: 0, e: Date.now() + 60_000, n: 'forged' })).toString('base64url');
    const forged = `${base}/api/mail/body/${encodeURIComponent(id)}?images=0&token=${encodeURIComponent(`${payload}.${mac(oldToken, `mail-body:${payload}`)}`)}`;
    assert.equal((await fetch(forged)).status, 403, 'the master token does not sign a body');
    assert.equal((await fetch(`${base}/api/rotate-token`, { method: 'POST', headers: { 'x-battuta-token': oldToken } })).status, 204);
    assert.notEqual(app.token, oldToken);
    assert.equal((await fetch(forged)).status, 403, 'an old master-signed ticket stays invalid after rotation');
    await raw.close();
  } finally {
    await app.close();
    await cleanup();
  }
});


test('«Por revisar» is its own block, expires to Normal and the old mail tells its cost first', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, }],
    criteria: 'Facturas y clientes.',
    classify: { model: 'provider/model', budget: { maxTokens: 100_000 } },
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), mailOn: true,
    secrets: new MemorySecrets() as never,
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown): Promise<Response> => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const inbox = async (filter: string): Promise<import('../src/shared/mail.ts').MailInboxView> =>
      await (await fetch(`${base}/api/mail/inbox?filter=${filter}`, { headers: h })).json() as import('../src/shared/mail.ts').MailInboxView;
    const raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
    const data = guardDataStore(raw, app.principal);
    const store = new MailStore({ store: data, person: app.principal });
    await store.open();
    const now = Date.now();
    await store.writeBatch('a1', 'INBOX', [
      message(1, { messageId: '<r1@example.com>', subject: 'Dudoso', category: 'review', reason: 'doubtful', classify: 'done', notified: true, receivedAt: now - 1_000 }),
      message(2, { messageId: '<r2@example.com>', subject: 'Sin tope', category: 'review', reason: 'budget', classify: 'done', notified: true, receivedAt: now - 2_000 }),
      message(3, { messageId: '<o1@example.com>', subject: 'Viejo 1', category: 'normal', classify: 'skipped', preconnect: true, receivedAt: now - 5_000 }),
      message(4, { messageId: '<o2@example.com>', subject: 'Viejo 2', category: 'normal', classify: 'skipped', preconnect: true, receivedAt: now - 6_000 }),
      message(5, { messageId: '<i1@example.com>', subject: 'Importante', category: 'important', important: true, classify: 'done', notified: true, receivedAt: now - 500 }),
    ], { uidValidity: 1, lastUid: 5, baselineAt: 1, lastSyncAt: 1 });

    const important = await inbox('important');
    assert.deepEqual(important.threads.map((r) => r.subject), ['Importante'], 'the block is not one of the regular rows');
    assert.equal(important.review.total, 2);
    assert.equal(important.review.failure, 'budget');
    assert.deepEqual(important.review.rows.map((r) => [r.subject, r.review]), [['Dudoso', 'doubtful'], ['Sin tope', 'budget']]);
    assert.equal(important.review.rows.every((r) => r.label === 'normal' && r.important === false), true);
    const readReview = (await store.list('a1', { limit: 10 })).find((r) => r.data.subject === 'Sin tope')!.id;
    await store.mark(readReview, { seen: true });
    assert.equal((await inbox('important')).unread, 2, 'a read review row is not counted as «sin leer»');

    const all = await inbox('all');
    assert.equal(all.previous?.count, 2, 'the old normal mail waits for its offer');
    assert.equal(all.previous?.total, 2, 'there are no more waiting behind these');
    assert.equal(all.previous?.maxTokens, 100_000);
    assert.ok((all.previous?.left ?? -1) <= 100_000, 'the what-is-left figure is not above the cap');
    assert.ok((all.previous?.tokens ?? 0) > 100, 'the cost includes instructions, headers and answers');
    assert.deepEqual(all.threads.filter((r) => r.review).map((r) => r.subject).sort(), ['Dudoso', 'Sin tope'], 'Todo keeps it with its mark');

    // «Los otros» leaves a bulk mark, and its undo returns the row to review.
    const reviewId = (await store.list('a1', { limit: 10 })).find((r) => r.data.subject === 'Dudoso')!.id;
    const bulkMove = await (await post('/api/mail/move', { ids: [reviewId], label: 'normal', bulk: true })).json() as { id: string };
    const movedMark = await store.mark(reviewId);
    assert.equal(movedMark?.data.bulk, true);
    assert.equal(movedMark?.data.manualLabel, 'normal');
    await post(`/api/mail/move/${bulkMove.id}/undo`, {});
    const undone = await store.mark(reviewId);
    assert.equal(undone?.data.category, 'review', 'the undo returns it to the block');
    assert.equal(undone?.data.bulk, false, 'and the bulk flag goes with the move');

    // The expiry is adjustable and turns an old doubtful row into Normal, marked «sin revisar».
    assert.equal((await post('/api/mail/settings', { classify: { reviewDays: 1 } })).status, 200);
    await store.writeBatch('a1', 'INBOX', [
      message(6, { messageId: '<r3@example.com>', subject: 'Caducado', category: 'review', reason: 'doubtful', classify: 'done', notified: true, receivedAt: now - 2 * 86_400_000 }),
    ], { uidValidity: 1, lastUid: 6, baselineAt: 1, lastSyncAt: 1 });
    const expiredView = await inbox('important');
    assert.equal(expiredView.review.rows.some((r) => r.subject === 'Caducado'), false, 'it leaves the block');
    const expired = (await inbox('all')).threads.find((r) => r.subject === 'Caducado');
    assert.equal(expired?.label, 'normal');
    assert.equal(expired?.reason, 'unreviewed');

    const queued = await post('/api/mail/classify-previous', {});
    assert.equal(queued.status, 200);
    assert.equal(((await queued.json()) as { queued: number }).queued, 2);

    // «Ahora no» is saved: the offer stays hidden until its time.
    await store.writeBatch('a1', 'INBOX', [
      message(7, { messageId: '<o3@example.com>', subject: 'Viejo 3', category: 'normal', classify: 'skipped', preconnect: true, receivedAt: now - 7_000 }),
    ], { uidValidity: 1, lastUid: 7, baselineAt: 1, lastSyncAt: 1 });
    assert.equal((await inbox('all')).previous?.count, 1, 'a new old message is offered');
    await post('/api/mail/settings', { classify: { previousUntil: Date.now() + 7 * 86_400_000 } });
    assert.equal((await inbox('all')).previous, undefined, '«Not now» is remembered by the server');
    await post('/api/mail/settings', { classify: { previousUntil: 0 } });
    assert.equal((await inbox('all')).previous?.count, 1, 'and it can be brought back');
    await raw.close();
  } finally {
    await app.close();
    await cleanup();
  }
});

test('a thread keeps an older important and a manual label wins over a later doubt', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, }],
    criteria: 'Facturas y clientes.',
    classify: { model: 'provider/model', budget: { maxTokens: 100_000 } },
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), mailOn: true,
    secrets: new MemorySecrets() as never,
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
    const store = new MailStore({ store: guardDataStore(raw, app.principal), person: app.principal });
    await store.open();
    const now = Date.now();
    await store.writeBatch('a1', 'INBOX', [
      message(1, { messageId: '<t1a@example.com>', subject: 'Importante antiguo', category: 'important', important: true, classify: 'done', notified: true, receivedAt: now - 10_000 }),
      message(2, { messageId: '<t1b@example.com>', inReplyTo: '<t1a@example.com>', references: '<t1a@example.com>', subject: 'Re: Importante antiguo', category: 'normal', reason: 'unreviewed', classify: 'done', notified: true, receivedAt: now - 9_000 }),
      message(3, { messageId: '<t2a@example.com>', subject: 'Hilo con etiqueta', category: 'normal', classify: 'skipped', notified: true, receivedAt: now - 8_000 }),
      message(4, { messageId: '<t2b@example.com>', inReplyTo: '<t2a@example.com>', references: '<t2a@example.com>', subject: 'Re: Hilo con etiqueta', category: 'review', reason: 'doubtful', classify: 'done', notified: true, receivedAt: now - 7_000 }),
    ], { uidValidity: 1, lastUid: 4, baselineAt: 1, lastSyncAt: 1 });
    const rows = await store.list('a1', { limit: 10 });
    const manualId = rows.find((r) => r.data.subject === 'Hilo con etiqueta')!.id;
    await store.mark(manualId, {
      category: 'spam', important: false, manual: true, manualLabel: 'spam',
      movedAt: now, movedBy: 'p1', movedByName: 'Ana', classify: 'skipped',
    });

    const all = (await (await fetch(`${base}/api/mail/inbox?filter=all`, { headers: h })).json()) as import('../src/shared/mail.ts').MailInboxView;
    const keptImportant = all.threads.find((r) => r.subject === 'Re: Importante antiguo')!;
    assert.equal(keptImportant.label, 'important', 'an older important still keeps the thread');
    const manual = all.threads.find((r) => r.subject === 'Re: Hilo con etiqueta')!;
    assert.equal(manual.label, 'spam', 'the manual label wins over the later doubt');

    const important = (await (await fetch(`${base}/api/mail/inbox?filter=important`, { headers: h })).json()) as import('../src/shared/mail.ts').MailInboxView;
    assert.equal(important.review.rows.some((r) => r.subject === 'Re: Hilo con etiqueta'), false, 'the manual thread is not in the block');
    assert.equal(important.threads.some((r) => r.subject === 'Re: Importante antiguo'), true);
    await raw.close();
  } finally {
    await app.close();
    await cleanup();
  }
});

test('«Reintentar» puts back only the rows a model, key or price failure left in the block', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done' }));
  await writeFile(join(home, 'mail.json'), JSON.stringify({
    version: 1,
    accounts: [{
      id: 'a1', name: 'Trabajo', address: 'ana@example.com', user: 'ana', provider: 'custom',
      imap: { host: '127.0.0.1', port: 1, tls: 'plain' }, }],
    criteria: 'Facturas y clientes.',
    classify: { model: 'provider/model', budget: { maxTokens: 100_000 } },
  }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(), mailOn: true,
    secrets: new MemorySecrets() as never,
  });
  try {
    const base = `http://127.0.0.1:${app.port}`;
    const { code } = (await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string };
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code }) })).json()) as { session: string };
    const h = { 'x-battuta-session': session, 'content-type': 'application/json' };
    const post = (path: string, body: unknown): Promise<Response> => fetch(`${base}${path}`, { method: 'POST', headers: h, body: JSON.stringify(body) });
    const raw = new SqliteDataStore({ file: join(home, 'store.sqlite'), idleMs: 5_000 });
    const store = new MailStore({ store: guardDataStore(raw, app.principal), person: app.principal });
    await store.open();
    const now = Date.now();
    await store.writeBatch('a1', 'INBOX', [
      message(1, { messageId: '<f1@example.com>', subject: 'Fallo', category: 'review', reason: 'failed', classify: 'done', notified: true, receivedAt: now - 1_000 }),
      message(2, { messageId: '<f2@example.com>', subject: 'Sin clave', category: 'review', reason: 'key', classify: 'done', notified: true, receivedAt: now - 2_000 }),
      message(3, { messageId: '<f3@example.com>', subject: 'Sin precio', category: 'review', reason: 'unpriced', classify: 'done', notified: true, receivedAt: now - 3_000 }),
      message(4, { messageId: '<f4@example.com>', subject: 'Dudoso', category: 'review', reason: 'doubtful', classify: 'done', notified: true, receivedAt: now - 4_000 }),
      message(5, { messageId: '<f5@example.com>', subject: 'Sin tope', category: 'review', reason: 'budget', classify: 'done', notified: true, receivedAt: now - 5_000 }),
    ], { uidValidity: 1, lastUid: 5, baselineAt: 1, lastSyncAt: 1 });
    const idOf = async (subject: string): Promise<string> => (await store.list('a1', { limit: 10 })).find((r) => r.data.subject === subject)!.id;

    // Without criteria there is nothing to retry with: nothing goes back to the queue.
    assert.equal((await post('/api/mail/settings', { criteria: '' })).status, 200);
    const none = await post('/api/mail/review/retry', {});
    assert.equal(none.status, 200);
    assert.deepEqual(await none.json(), { queued: 0 });
    assert.equal((await store.mark(await idOf('Fallo')))?.data.classify, 'done', 'the failed row waits for the criteria');

    assert.equal((await post('/api/mail/settings', { criteria: 'Facturas y clientes.' })).status, 200);
    const retried = await post('/api/mail/review/retry', {});
    assert.equal(retried.status, 200);
    assert.deepEqual(await retried.json(), { queued: 3 }, 'the failed, key and unpriced rows go back');
    // Back in the queue, each one goes through the classifier again; with no model reachable here it
    // settles with that error, which the rows did not carry before.
    for (const subject of ['Fallo', 'Sin clave', 'Sin precio']) {
      const id = await idOf(subject);
      await until(async () => { const mark = await store.mark(id); return mark?.data.classify === 'done' && mark.data.lastError === 'no-model'; }, `${subject} classified again`);
    }
    // A doubt is the model's answer and the budget line waits for the person: neither is retried.
    for (const subject of ['Dudoso', 'Sin tope']) {
      const mark = await store.mark(await idOf(subject));
      assert.equal(mark?.data.classify, 'done', `${subject} stays as it was`);
      assert.equal(mark?.data.category, 'review');
      assert.notEqual(mark?.data.lastError, 'no-model', `${subject} was not classified again`);
    }
    await raw.close();
  } finally {
    await app.close();
    await cleanup();
  }
});

test('the body route is behind the mail module when it is off', async () => {
  const { dir, cleanup } = await tempDir();
  const home = join(dir, 'home');
  await mkdir(home, { recursive: true });
  await writeFile(join(home, 'settings.json'), JSON.stringify({ version: 1, language: 'es', firstTime: 'done', prepare: 'done', modules: { profile: 'development', overrides: { mail: false } } }));
  const app = await createApp({
    env: { HOME: join(dir, 'user'), BATTUTA_HOME: home, CLAUDE_CONFIG_DIR: join(dir, 'claude'), PATH: process.env.PATH },
    port: 0, webRoot: dir, engine: new FakeEngine(),
    secrets: new MemorySecrets() as never,
  });
  try {
    const res = await fetch(`http://127.0.0.1:${app.port}/api/mail/body/${'a'.repeat(64)}?images=0&token=x`);
    assert.equal(res.status, 404);
    assert.deepEqual(await res.json(), { error: 'module_disabled', module: 'mail' });
  } finally {
    await app.close();
    await cleanup();
  }
});
