import assert from 'node:assert/strict';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mailRoutes } from '../src/server/routes/mail.ts';
import { HttpError, type Ctx, type Route } from '../src/server/http.ts';
import { MailTagError } from '../src/core/mail/tags/index.ts';
import type { MailService } from '../src/core/mail/service.ts';
import type { MailTagView } from '../src/shared/mail.ts';

const tag: MailTagView = { id: 't1', account: 'a1', name: 'Clientes', color: 'green', mode: 'keywords', createdAt: 1 };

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

function routes(mail: MailService): { list: Route; create: Route; edit: Route; remove: Route; apply: Route } {
  const all = mailRoutes(mail, { secret: 'test', person: 'p1' });
  return {
    list: all.find((r) => r.method === 'GET' && r.path === '/api/mail/tags')!,
    create: all.find((r) => r.method === 'POST' && r.path === '/api/mail/tags')!,
    edit: all.find((r) => r.method === 'POST' && r.path === '/api/mail/tags/:id')!,
    remove: all.find((r) => r.method === 'POST' && r.path === '/api/mail/tags/:id/remove')!,
    apply: all.find((r) => r.method === 'POST' && r.path === '/api/mail/tags/apply')!,
  };
}

function stub(o: Partial<Record<'mailTags' | 'createTag' | 'updateTag' | 'removeTag' | 'tagThreads', (...args: never[]) => Promise<unknown>>> = {}): MailService {
  return {
    mailTags: o.mailTags ?? (async () => [tag]),
    createTag: o.createTag ?? (async () => tag),
    updateTag: o.updateTag ?? (async () => ({ ...tag, name: 'Facturas' })),
    removeTag: o.removeTag ?? (async () => 3),
    tagThreads: o.tagThreads ?? (async () => ({ applied: 1, mode: 'keywords' })),
  } as unknown as MailService;
}

test('mail tags: the route reads, makes, renames, removes and applies', async () => {
  const r = routes(stub());
  assert.deepEqual((await call(r.list)).body, { tags: [tag] });
  const created = await call(r.create, { body: { account: 'a1', name: 'Clientes', color: 'green' } });
  assert.equal((created.body as { tag: MailTagView }).tag.id, 't1');
  const edited = await call(r.edit, { params: { id: 't1' }, body: { name: 'Facturas' } });
  assert.equal((edited.body as { tag: MailTagView }).tag.name, 'Facturas');
  assert.deepEqual((await call(r.remove, { params: { id: 't1' } })).body, { removed: 3 });
  assert.deepEqual((await call(r.apply, { body: { ids: ['m1'], tag: 't1', on: true } })).body, { applied: 1, mode: 'keywords' });
});

test('mail tags: a common tag is created without an account, and an older page with an account still works', async () => {
  const calls: unknown[][] = [];
  const r = routes(stub({ createTag: async (...args: unknown[]) => { calls.push(args); return tag; } }));
  await call(r.create, { body: { name: 'Jurídico', color: 'accent' } });
  await call(r.create, { body: { account: 'a1', name: 'Clientes', color: 'green' } });
  assert.deepEqual(calls[0], [undefined, 'Jurídico', 'accent'], 'creating a common tag writes to no account');
  assert.deepEqual(calls[1], ['a1', 'Clientes', 'green'], 'an old payload still reaches the service');
  const applied = await call(r.apply, { body: { ids: ['m1', 'm2'], tag: 'Jurídico', on: true } });
  assert.equal((applied.body as { applied: number }).applied, 1);
});

test('mail tags: gone is 404, a repeated name 409, a bad name 400, denied 403 and no store 503', async () => {
  const missing = routes(stub({ updateTag: async () => { throw new MailTagError('not-found'); } }));
  await assert.rejects(call(missing.edit, { params: { id: 't1' }, body: { color: 'accent' } }), (e: unknown) => e instanceof HttpError && e.status === 404);
  const repeated = routes(stub({ createTag: async () => { throw new MailTagError('exists'); } }));
  await assert.rejects(call(repeated.create, { body: { account: 'a1', name: 'Clientes', color: 'green' } }), (e: unknown) => e instanceof HttpError && e.status === 409);
  const bad = routes(stub({ createTag: async () => { throw new MailTagError('name', 'slash'); } }));
  await assert.rejects(call(bad.create, { body: { account: 'a1', name: 'a/b', color: 'green' } }), (e: unknown) => e instanceof HttpError && e.status === 400);
  const denied = routes(stub({ tagThreads: async () => { throw new MailTagError('denied'); } }));
  await assert.rejects(call(denied.apply, { body: { ids: ['m1'], tag: 't1', on: true } }), (e: unknown) => e instanceof HttpError && e.status === 403);
  const noStore = routes(stub({ tagThreads: async () => { throw new MailTagError('no-store'); } }));
  await assert.rejects(call(noStore.apply, { body: { ids: ['m1'], tag: 't1', on: true } }), (e: unknown) => e instanceof HttpError && e.status === 503);
});
