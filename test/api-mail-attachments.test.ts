import assert from 'node:assert/strict';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mailRoutes } from '../src/server/routes/mail.ts';
import { HttpError, type Ctx, type Route } from '../src/server/http.ts';
import type { MailService } from '../src/core/mail/service.ts';
import { MailAttachmentError, type MailAttachmentRef } from '../src/shared/mail-attachments.ts';
import type { MailDraftView } from '../src/shared/mail.ts';

/**
 * The two routes the page uses to attach files: the upload, which takes the bytes as they arrive,
 * and the draft save, which names the files by their uuid. A refused one says why, and the cap and
 * the excess travel with the size refusal.
 */
const REF: MailAttachmentRef = { id: '11111111-1111-1111-1111-111111111111', name: 'factura.pdf', size: 3, type: 'application/pdf' };

async function call(route: Route, o: { url?: string; body?: unknown; req?: Partial<IncomingMessage>; chunks?: Buffer[] } = {}): Promise<{ status: number; body: unknown }> {
  let status = 0;
  let text = '';
  const res = { writeHead: (s: number) => { status = s; }, end: (b: string) => { text = b; } } as unknown as ServerResponse;
  const chunks = o.chunks ?? [Buffer.from('abc')];
  const req = {
    headers: { 'content-type': 'application/octet-stream' },
    async *[Symbol.asyncIterator]() { for (const chunk of chunks) yield chunk; },
    ...o.req,
  } as unknown as IncomingMessage;
  const ctx = {
    req, res, url: new URL(o.url ?? 'http://x/'), params: {},
    body: async (schema: { safeParse: (value: unknown) => { success: true; data: unknown } | { success: false } }) => {
      const parsed = schema.safeParse(o.body ?? {});
      if (!parsed.success) throw new HttpError(400, 'invalid');
      return parsed.data;
    },
    raw: async () => Buffer.alloc(0),
  } as unknown as Ctx;
  await route.handler(ctx);
  return { status, body: text ? JSON.parse(text) : null };
}

const uploadRoute = (mail: Partial<MailService>): Route =>
  mailRoutes(mail as MailService, { secret: 'test', person: 'p1' }).find((r) => r.method === 'POST' && r.path === '/api/mail/attachments')!;

test('the upload: the bytes go to the service and it answers the file and the cap', async () => {
  const seen: Array<{ account: string; name: string; data: Buffer }> = [];
  const route = uploadRoute({
    uploadAttachment: async (account, name, chunks) => {
      const parts: Buffer[] = [];
      for await (const chunk of chunks) parts.push(chunk);
      seen.push({ account, name, data: Buffer.concat(parts) });
      return { attachment: REF, limit: 5_000 };
    },
  });
  const answer = await call(route, { url: `http://x/?account=a1&name=${encodeURIComponent('Presupuesto Cádiz.pdf')}`, chunks: [Buffer.from('a'), Buffer.from('bc')] });
  assert.equal(answer.status, 201);
  assert.deepEqual(seen, [{ account: 'a1', name: 'Presupuesto Cádiz.pdf', data: Buffer.from('abc') }]);
  assert.deepEqual(answer.body, { attachment: REF, limit: 5_000 });
});

test('the upload: a wrong content type, a file over the cap and an account that is not here', async () => {
  const route = uploadRoute({
    uploadAttachment: async () => { throw new MailAttachmentError('too-big', 5_000, 120); },
  });
  await assert.rejects(
    call(route, { url: 'http://x/?account=a1&name=x.bin', req: { headers: { 'content-type': 'application/json' } } as Partial<IncomingMessage> }),
    (e: unknown) => e instanceof HttpError && e.status === 415,
  );
  await assert.rejects(
    call(route, { url: 'http://x/?account=a1&name=x.bin' }),
    (e: unknown) => e instanceof HttpError && e.status === 413 && e.message === 'too-big' && (e.extra as { limit?: number; over?: number }).limit === 5_000 && (e.extra as { over?: number }).over === 120,
  );
  const missing = uploadRoute({ uploadAttachment: async () => { throw new MailAttachmentError('not-found'); } });
  await assert.rejects(call(missing, { url: 'http://x/?account=otra&name=x.bin' }), (e: unknown) => e instanceof HttpError && e.status === 404);
});

test('saving a draft names the files by their uuid; a malformed one is refused before the service', async () => {
  const input: unknown[] = [];
  const draft: MailDraftView = {
    id: 'd1', account: 'a1', accountName: 'Trabajo', message: '', kind: 'new', by: 'person', byName: null,
    from: null, to: null, replyToDiffers: false, replyFrom: 'ana@example.com', accountAddress: 'ana@example.com',
    toAll: [], cc: [], bcc: [], subject: 'Hola', text: 'Hola', html: '', state: 'pending', createdAt: 1, savedAt: 1,
    saved: 'saved', files: [REF], elsewhere: false,
  };
  const route = mailRoutes({
    saveDraft: async (b: unknown) => { input.push(b); return draft; },
  } as unknown as MailService, { secret: 'test', person: 'p1' }).find((r) => r.method === 'POST' && r.path === '/api/mail/drafts')!;
  const body = { key: 'key-0123456789abcdef', account: 'a1', to: ['bea@example.com'], text: 'Hola', attachments: [REF.id] };
  const answer = await call(route, { body });
  assert.equal(answer.status, 200);
  assert.deepEqual((input[0] as { attachments?: string[] }).attachments, [REF.id]);
  await assert.rejects(call(route, { body: { ...body, attachments: ['../../etc/passwd'] } }), (e: unknown) => e instanceof HttpError && e.status === 400);
});

/** The route of a received file: what it answers, with its headers and its bytes. */
async function fetchFile(mail: Partial<MailService>, id: string, index: string): Promise<{ status: number; headers: Record<string, string | number>; body: Buffer }> {
  const route = mailRoutes(mail as MailService, { secret: 'test', person: 'p1' }).find((r) => r.method === 'GET' && r.path === '/api/mail/messages/:id/attachments/:index')!;
  assert.ok(route, 'the route of a received file exists');
  const out = { status: 0, headers: {} as Record<string, string | number>, body: Buffer.alloc(0) };
  const res = {
    writeHead: (s: number, h: Record<string, string | number> = {}) => { out.status = s; out.headers = h; },
    end: (b?: Buffer | string) => { out.body = b === undefined ? Buffer.alloc(0) : Buffer.from(b); },
  } as unknown as ServerResponse;
  const ctx = { req: {}, res, url: new URL(`http://x/api/mail/messages/${id}/attachments/${index}`), params: { id, index } } as unknown as Ctx;
  await route.handler(ctx);
  return out;
}

test('a received file: its bytes as a download that never runs in the page, named as the card says', async () => {
  const asked: Array<[string, number]> = [];
  const pdf = Buffer.from('%PDF-1.4\n');
  const answer = await fetchFile({
    receivedAttachment: async (id: string, index: number) => { asked.push([id, index]); return { name: 'Factura «marzo».pdf', type: 'application/pdf', content: pdf }; },
  } as unknown as Partial<MailService>, 'm1', '2');
  assert.deepEqual(asked, [['m1', 2]]);
  assert.equal(answer.status, 200);
  assert.deepEqual(answer.body, pdf);
  assert.equal(answer.headers['content-type'], 'application/octet-stream', 'never served as its own type: the page decides how to show it');
  assert.equal(answer.headers['content-length'], pdf.byteLength);
  assert.equal(answer.headers['x-content-type-options'], 'nosniff');
  assert.equal(answer.headers['cache-control'], 'no-store');
  assert.match(String(answer.headers['content-security-policy']), /sandbox/);
  assert.equal(answer.headers['content-disposition'], `attachment; filename*=UTF-8''${encodeURIComponent('Factura «marzo».pdf')}`);
});

test('a received file: a place that is not a number, and the service’s refusals', async () => {
  const none = { receivedAttachment: async () => { throw new Error('not called'); } } as unknown as Partial<MailService>;
  await assert.rejects(fetchFile(none, 'm1', 'x'), (e: unknown) => e instanceof HttpError && e.status === 400);
  await assert.rejects(fetchFile(none, 'm1', '-1'), (e: unknown) => e instanceof HttpError && e.status === 400);
  const missing = { receivedAttachment: async () => { throw new MailAttachmentError('not-found'); } } as unknown as Partial<MailService>;
  await assert.rejects(fetchFile(missing, 'm1', '0'), (e: unknown) => e instanceof HttpError && e.status === 404);
  const denied = { receivedAttachment: async () => { throw new MailAttachmentError('denied'); } } as unknown as Partial<MailService>;
  await assert.rejects(fetchFile(denied, 'm1', '0'), (e: unknown) => e instanceof HttpError && e.status === 403);
});
