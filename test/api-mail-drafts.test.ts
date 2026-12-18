import assert from 'node:assert/strict';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mailRoutes } from '../src/server/routes/mail.ts';
import { HttpError, type Ctx, type Route } from '../src/server/http.ts';
import { MailReplyError } from '../src/core/mail/reply.ts';
import { MailSendError } from '../src/core/mail/send.ts';
import { MailActionError } from '../src/core/mail/actions.ts';
import type { MailService } from '../src/core/mail/service.ts';
import type { MailDraftView } from '../src/shared/mail.ts';

/**
 * The supervised reply's routes, as the inbox's card reads them: the list of drafts, and the three
 * decisions. «Enviar» is the person's approval (through the send gate); a draft whose thread moved on
 * answers 409, and a send that needs the person or the server says which.
 */
const draft: MailDraftView = {
  id: 'd1', account: 'a1', accountName: 'Trabajo', message: 'm1',
  from: { name: 'Bea', address: 'bea@example.com' }, to: { name: 'Bea', address: 'bea@example.com' },
  replyToDiffers: false, replyFrom: 'ana@example.com', accountAddress: 'ana@example.com',
  subject: 'Hola', text: 'Hola, Bea.', html: '', state: 'pending', createdAt: 1,
  kind: 'reply', by: 'auto', byName: null, toAll: [{ name: 'Bea', address: 'bea@example.com' }], cc: [], bcc: [], savedAt: 1, saved: 'saved', files: [], elsewhere: false,
};

interface Answer { status: number; body: unknown }

async function call(route: Route, o: { params?: Record<string, string>; body?: unknown } = {}): Promise<Answer> {
  let status = 0;
  let text = '';
  const res = { writeHead: (s: number) => { status = s; }, end: (b: string) => { text = b; } } as unknown as ServerResponse;
  const ctx = {
    req: {} as IncomingMessage, res, url: new URL('http://x/'), params: o.params ?? {},
    body: async () => o.body ?? {}, raw: async () => Buffer.alloc(0),
  } as unknown as Ctx;
  await route.handler(ctx);
  return { status, body: text ? JSON.parse(text) : null };
}

function routes(mail: MailService): { list: Route; send: Route; take: Route; ignore: Route } {
  const all = mailRoutes(mail, { secret: 'test', person: 'p1' });
  return {
    list: all.find((r) => r.method === 'GET' && r.path === '/api/mail/drafts')!,
    send: all.find((r) => r.method === 'POST' && r.path === '/api/mail/drafts/:id/send')!,
    take: all.find((r) => r.method === 'POST' && r.path === '/api/mail/drafts/:id/take')!,
    ignore: all.find((r) => r.method === 'POST' && r.path === '/api/mail/drafts/:id/ignore')!,
  };
}

function stub(o: { sendDraft?: (id: string) => Promise<unknown>; takeDraft?: (id: string) => Promise<unknown>; ignoreDraft?: (id: string) => Promise<unknown> } = {}): MailService {
  return {
    drafts: async () => ({ drafts: [draft], created: [] }),
    sendDraft: o.sendDraft ?? (async (id: string) => ({ draft: { ...draft, id, state: 'sent' }, sent: { account: 'a1', messageId: '<battuta-0123456789abcdef0123456789abcdef@example.com>', recipients: 1 } })),
    takeDraft: o.takeDraft ?? (async (id: string) => ({ ...draft, id, state: 'taken' })),
    ignoreDraft: o.ignoreDraft ?? (async (id: string) => ({ ...draft, id, state: 'ignored' })),
  } as unknown as MailService;
}

test('mail drafts: the card lists, sends, takes and ignores', async () => {
  const r = routes(stub());
  const list = await call(r.list);
  assert.equal(list.status, 200);
  assert.deepEqual((list.body as { drafts: MailDraftView[] }).drafts, [draft]);

  const sent = await call(r.send, { params: { id: 'd1' } });
  assert.equal(sent.status, 200);
  assert.equal((sent.body as { draft: MailDraftView }).draft.state, 'sent');
  assert.equal((sent.body as { sent: { recipients: number } }).sent.recipients, 1);

  const taken = await call(r.take, { params: { id: 'd1' } });
  assert.equal((taken.body as { draft: MailDraftView }).draft.state, 'taken');
  const ignored = await call(r.ignore, { params: { id: 'd1' } });
  assert.equal((ignored.body as { draft: MailDraftView }).draft.state, 'ignored');
});

test('mail drafts: a stale draft is 409, a missing one 404, and a send that needs the person 403', async () => {
  const stale = routes(stub({ sendDraft: async () => { throw new MailReplyError('stale'); } }));
  await assert.rejects(call(stale.send, { params: { id: 'd1' } }), (e: unknown) => e instanceof HttpError && e.status === 409 && e.message === 'stale');
  const missing = routes(stub({ sendDraft: async () => { throw new MailReplyError('not-found'); } }));
  await assert.rejects(call(missing.send, { params: { id: 'd1' } }), (e: unknown) => e instanceof HttpError && e.status === 404);
  const asked = routes(stub({ sendDraft: async () => { throw new MailSendError('needs-approval'); } }));
  await assert.rejects(call(asked.send, { params: { id: 'd1' } }), (e: unknown) => e instanceof HttpError && e.status === 403 && e.message === 'needs-approval');
  const smtp = routes(stub({ sendDraft: async () => { throw new MailSendError('smtp', 'auth'); } }));
  await assert.rejects(call(smtp.send, { params: { id: 'd1' } }), (e: unknown) => e instanceof HttpError && e.status === 502 && (e.extra as { smtp?: string }).smtp === 'auth');
  const alias = routes(stub({ sendDraft: async () => { throw new MailSendError('smtp', 'mail', undefined, undefined, 'ventas@example.com'); } }));
  await assert.rejects(call(alias.send, { params: { id: 'd1' } }), (e: unknown) => e instanceof HttpError && e.status === 502 && e.message === 'alias-refused');
  const unusable = routes(stub({ sendDraft: async () => { throw new MailSendError('bad-sender', undefined, undefined, undefined, 'ventas@example.com'); } }));
  await assert.rejects(call(unusable.send, { params: { id: 'd1' } }), (e: unknown) => e instanceof HttpError && e.status === 400 && e.message === 'alias-refused');
  const notPending = routes(stub({ takeDraft: async () => { throw new MailReplyError('not-pending'); } }));
  await assert.rejects(call(notPending.take, { params: { id: 'd1' } }), (e: unknown) => e instanceof HttpError && e.status === 409);
});

test('mail reply: the edited text of a draft and its start reach the service', async () => {
  const calls: unknown[][] = [];
  const to = { name: 'Bea', address: 'bea@example.com' };
  const mail = {
    sendDraft: async (...a: unknown[]) => { calls.push(['sendDraft', ...a]); return { draft, sent: { recipients: 1 } }; },
    replyRecipient: async (...a: unknown[]) => { calls.push(['replyRecipient', ...a]); return { to, replyToDiffers: true, subject: 'Re: Hola' }; },
  } as unknown as MailService;
  const all = mailRoutes(mail, { secret: 'test', person: 'p1' });
  const find = (method: string, path: string) => all.find((r) => r.method === method && r.path === path)!;
  await call(find('POST', '/api/mail/drafts/:id/send'), { params: { id: 'd1' }, body: { text: 'Editado' } });
  await call(find('POST', '/api/mail/drafts/:id/send'), { params: { id: 'd1' } });
  await call(find('POST', '/api/mail/drafts/:id/send'), { params: { id: 'd1' }, body: { main: true } });
  const start = await call(find('GET', '/api/mail/messages/:id/reply'), { params: { id: 'm1' } });
  assert.equal((start.body as { replyToDiffers: boolean }).replyToDiffers, true);
  assert.deepEqual(calls, [
    ['sendDraft', 'd1', 'Editado'], ['sendDraft', 'd1', undefined], ['sendDraft', 'd1', undefined, { main: true }],
    ['replyRecipient', 'm1'],
  ]);
});

test('mail drafts: saving, discarding and «Enviar igual» reach the service; a refused permission is 403', async () => {
  const calls: unknown[][] = [];
  const mail = {
    saveDraft: async (...a: unknown[]) => { calls.push(['saveDraft', ...a]); return draft; },
    discardDraft: async (...a: unknown[]) => { calls.push(['discardDraft', ...a]); return { ...draft, state: 'discarded' }; },
    sendDraft: async (...a: unknown[]) => { calls.push(['sendDraft', ...a]); return { draft, sent: { recipients: 1 } }; },
  } as unknown as MailService;
  const all = mailRoutes(mail, { secret: 'test', person: 'p1' });
  const find = (path: string) => all.find((r) => r.method === 'POST' && r.path === path)!;
  const saved = await call(find('/api/mail/drafts'), { body: { key: 'k0123456789abcdef', message: 'm1', text: '' } });
  assert.deepEqual((saved.body as { draft: MailDraftView }).draft, draft);
  const dropped = await call(find('/api/mail/drafts/:id/discard'), { params: { id: 'd1' } });
  assert.equal((dropped.body as { draft: MailDraftView }).draft.state, 'discarded');
  await call(find('/api/mail/drafts/:id/send'), { params: { id: 'd1' }, body: { seen: 'm2', anyway: true } });
  assert.deepEqual(calls, [
    ['saveDraft', { key: 'k0123456789abcdef', message: 'm1', text: '' }],
    ['discardDraft', 'd1'],
    ['sendDraft', 'd1', undefined, { seen: 'm2', anyway: true }],
  ]);
  const is = (status: number, message: string) => (x: unknown) => x instanceof HttpError && x.status === status && x.message === message;
  const failing = (e: Error) => mailRoutes({ saveDraft: async () => { throw e; }, sendDraft: async () => { throw e; } } as unknown as MailService, { secret: 'test', person: 'p1' });
  const save = (e: Error) => call(failing(e).find((r) => r.method === 'POST' && r.path === '/api/mail/drafts')!, { body: { id: 'd1', text: 'Hola' } });
  await assert.rejects(save(new MailActionError('denied')), is(403, 'denied'));
  await assert.rejects(save(new MailReplyError('bad-recipient')), is(400, 'bad-recipient'));
  await assert.rejects(save(new MailReplyError('not-pending')), is(409, 'not-pending'));
  const send = (e: Error) => call(failing(e).find((r) => r.path === '/api/mail/drafts/:id/send')!, { params: { id: 'd1' } });
  await assert.rejects(send(new MailReplyError('elsewhere')), is(409, 'elsewhere'));
  await assert.rejects(send(new MailReplyError('newer')), is(409, 'newer'));
});

test('mail compose: the start of a forward, a new message text, and a From the account does not have is 400', async () => {
  const calls: unknown[][] = [];
  const mail = {
    forward: async (...a: unknown[]) => {
      calls.push(['forward', ...a]);
      return {
        account: 'a1', accountAddress: 'ana@example.com', from: 'ana@example.com', fromName: 'Bea',
        date: 1, subject: 'Fwd: Hola', to: [{ name: null, address: 'ana@example.com' }], cc: [],
        text: 'Hola.', hasAttachments: true,
      };
    },
    prepareCompose: async (...a: unknown[]) => { calls.push(['prepareCompose', ...a]); return { text: 'Hola, Bea.' }; },
    saveDraft: async (...a: unknown[]) => { calls.push(['saveDraft', ...a]); return draft; },
  } as unknown as MailService;
  const all = mailRoutes(mail, { secret: 'test', person: 'p1' });
  const find = (method: string, path: string) => all.find((r) => r.method === method && r.path === path)!;
  const forward = await call(find('GET', '/api/mail/messages/:id/forward'), { params: { id: 'm1' } });
  assert.equal((forward.body as { subject: string }).subject, 'Fwd: Hola');
  assert.equal((forward.body as { hasAttachments: boolean }).hasAttachments, true);
  const prepared = await call(find('POST', '/api/mail/compose/draft'), {
    body: { account: 'a1', instruction: 'Dile a Bea que el jueves no puedo', to: ['bea@example.com'], subject: 'Jueves' },
  });
  assert.equal((prepared.body as { text: string }).text, 'Hola, Bea.');
  // A reply's window: no instructions are needed, and it names the message the model answers.
  const answered = await call(find('POST', '/api/mail/compose/draft'), {
    body: { account: 'a1', instruction: '', message: 'm1' },
  });
  assert.equal((answered.body as { text: string }).text, 'Hola, Bea.');
  const saved = await call(find('POST', '/api/mail/drafts'), {
    body: { key: 'k0123456789abcdef', account: 'a1', from: 'ventas@example.com', to: ['bea@example.com'], cc: ['c@example.com'], bcc: ['oculta@example.com'], subject: 'Hola', text: '' },
  });
  assert.equal(saved.status, 200);
  assert.deepEqual(calls, [
    ['forward', 'm1'],
    ['prepareCompose', 'a1', 'Dile a Bea que el jueves no puedo', { to: ['bea@example.com'], subject: 'Jueves' }],
    ['prepareCompose', 'a1', '', { message: 'm1' }],
    ['saveDraft', { key: 'k0123456789abcdef', account: 'a1', from: 'ventas@example.com', to: ['bea@example.com'], cc: ['c@example.com'], bcc: ['oculta@example.com'], subject: 'Hola', text: '' }],
  ]);
  // The server checks the «Desde» among the account's own addresses: any other is a 400.
  const bad = mailRoutes({ saveDraft: async () => { throw new MailReplyError('bad-sender'); } } as unknown as MailService, { secret: 'test', person: 'p1' });
  await assert.rejects(
    call(bad.find((r) => r.method === 'POST' && r.path === '/api/mail/drafts')!, { body: { key: 'k0123456789abcdef', account: 'a1', from: 'otro@example.com', text: '' } }),
    (e: unknown) => e instanceof HttpError && e.status === 400 && e.message === 'bad-sender',
  );
  // No model yet: the window sends the person to Ajustes.
  const noModel = mailRoutes({ prepareCompose: async () => { throw new MailReplyError('no-model'); } } as unknown as MailService, { secret: 'test', person: 'p1' });
  await assert.rejects(
    call(noModel.find((r) => r.method === 'POST' && r.path === '/api/mail/compose/draft')!, { body: { account: 'a1', instruction: 'Hola' } }),
    (e: unknown) => e instanceof HttpError && e.status === 409 && e.message === 'no-model',
  );
});

test('the drafts routes through the app: 401 without a session, module_disabled with it off', async () => {
  const { createApp, DEFAULT_WEB_ROOT } = await import('../src/wiring.ts');
  const { FakeEngine } = await import('../src/engine/fake.ts');
  const { join } = await import('node:path');
  const { mkdir, realpath } = await import('node:fs/promises');
  const { tempDir } = await import('./helpers.ts');
  const t = await tempDir();
  const app = await createApp({
    env: { HOME: join(t.dir, 'user'), BATTUTA_HOME: join(t.dir, 'home'), CLAUDE_CONFIG_DIR: join(t.dir, 'claude'), BATTUTA_CLONE_DIR: join(t.dir, 'work'), PATH: process.env.PATH, LANG: 'es_ES.UTF-8' },
    port: 0, engine: new FakeEngine(), webRoot: DEFAULT_WEB_ROOT,
  });
  try {
    await mkdir(join(t.dir, 'user'), { recursive: true });
    const base = `http://127.0.0.1:${app.port}`;
    assert.equal((await fetch(`${base}/api/mail/drafts`)).status, 401);
    const code = async () => ((await (await fetch(`${base}/api/open-code`, { method: 'POST', headers: { 'x-battuta-token': app.token, 'content-type': 'application/json' }, body: '{}' })).json()) as { code: string }).code;
    const { session } = (await (await fetch(`${base}/api/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code: await code() }) })).json()) as { session: string };
    const post = (path: string, body: unknown = {}) => fetch(`${base}${path}`, { method: 'POST', headers: { 'x-battuta-session': session, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    await post('/api/first-time', { action: 'skip' });
    assert.equal((await post('/api/modules', { id: 'mail', on: false })).status, 200);
    const off = await fetch(`${base}/api/mail/drafts`, { headers: { 'x-battuta-session': session } });
    assert.equal(off.status, 404);
    assert.equal(((await off.json()) as { error?: string }).error, 'module_disabled');
    assert.ok(await realpath(t.dir));
  } finally {
    await app.close();
    await t.cleanup();
  }
});
