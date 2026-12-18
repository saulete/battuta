import assert from 'node:assert/strict';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mailRoutes } from '../src/server/routes/mail.ts';
import { HttpError, type Ctx, type Route } from '../src/server/http.ts';
import { MailActionRefused } from '../src/core/mail/action-list/index.ts';
import type { MailService } from '../src/core/mail/service.ts';
import type { MailFilterDraftView, MailFilterView } from '../src/shared/mail.ts';

const filter: MailFilterView = {
  id: 'f1', name: 'De Bea', enabled: true, condition: { from: 'bea' }, actions: [{ kind: 'read' }],
  createdAt: 1, lastRunAt: 2, lastRunCount: 3, warning: null,
};
const draft: MailFilterDraftView = { name: 'De Bea', condition: { from: 'bea' }, actions: [{ kind: 'read' }] };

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

function routes(mail: MailService): { list: Route; save: Route; test: Route; remove: Route; undo: Route } {
  const all = mailRoutes(mail, { secret: 'test', person: 'p1' });
  return {
    list: all.find((r) => r.method === 'GET' && r.path === '/api/mail/filters')!,
    save: all.find((r) => r.method === 'POST' && r.path === '/api/mail/filters')!,
    test: all.find((r) => r.method === 'POST' && r.path === '/api/mail/filters/test')!,
    remove: all.find((r) => r.method === 'POST' && r.path === '/api/mail/filters/:id/remove')!,
    undo: all.find((r) => r.method === 'POST' && r.path === '/api/mail/filters/undo/:message')!,
  };
}

type Stub = Partial<Record<'list' | 'save' | 'test' | 'remove' | 'undo', (...args: never[]) => Promise<unknown>>>;

function stub(o: Stub = {}): MailService {
  return {
    filtersApi: {
      list: o.list ?? (async () => [filter]),
      save: o.save ?? (async () => filter),
      test: o.test ?? (async () => ({ affected: 4, of: 50 })),
      remove: o.remove ?? (async () => true),
      undo: o.undo ?? (async () => ({ undone: 1 })),
    },
  } as unknown as MailService;
}

test('mail filters: the route reads, saves, tries, removes and undoes', async () => {
  const r = routes(stub());
  assert.deepEqual((await call(r.list)).body, { filters: [filter] });
  assert.deepEqual((await call(r.save, { body: draft })).body, { filter });
  assert.deepEqual((await call(r.test, { body: draft })).body, { affected: 4, of: 50 });
  assert.deepEqual((await call(r.remove, { params: { id: 'f1' } })).body, { removed: true });
  assert.deepEqual((await call(r.undo, { params: { message: 'm1' } })).body, { undone: 1 });
});

test('mail filters: a trash filter without its yes answers 409 with how many it would touch', async () => {
  const r = routes(stub({
    save: async () => { throw new MailActionRefused('confirm'); },
    test: async () => ({ affected: 7, of: 50 }),
  }));
  await assert.rejects(
    call(r.save, { body: { name: 'A la papelera', condition: { from: 'bea' }, actions: [{ kind: 'trash' }] } }),
    (e: unknown) => e instanceof HttpError && e.status === 409 && (e.extra as { affected: number }).affected === 7,
  );
});

test('mail filters: a no is 403, another account 404, a bad draft 400 and the module off 409', async () => {
  const denied = routes(stub({ save: async () => { throw new MailActionRefused('denied'); } }));
  await assert.rejects(call(denied.save, { body: draft }), (e: unknown) => e instanceof HttpError && e.status === 403);
  const foreign = routes(stub({ save: async () => { throw new MailActionRefused('account'); } }));
  await assert.rejects(call(foreign.save, { body: draft }), (e: unknown) => e instanceof HttpError && e.status === 404);
  const bad = routes(stub({ save: async () => { throw new MailActionRefused('inbox-folder'); } }));
  await assert.rejects(call(bad.save, { body: draft }), (e: unknown) => e instanceof HttpError && e.status === 400);
  const off = routes(stub({ list: async () => { throw new MailActionRefused('disabled'); } }));
  await assert.rejects(call(off.list), (e: unknown) => e instanceof HttpError && e.status === 409);
  const changed = routes(stub({ undo: async () => { throw new MailActionRefused('changed'); } }));
  await assert.rejects(call(changed.undo, { params: { message: 'm1' } }), (e: unknown) => e instanceof HttpError && e.status === 409);
});
