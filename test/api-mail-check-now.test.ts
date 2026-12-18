import assert from 'node:assert/strict';
import test from 'node:test';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { mailRoutes } from '../src/server/routes/mail.ts';
import type { Ctx, Route } from '../src/server/http.ts';
import type { MailService } from '../src/core/mail/service.ts';
import type { MailCheckNowView } from '../src/shared/mail.ts';

/**
 * «Comprobar ahora» and «gente a la que he escrito», as the routes answer them. The check is one
 * immediate read per account and says what it fetched or why it failed; the written list is only
 * addresses, and its switch goes with the other mail settings.
 */
async function call(route: Route, o: { params?: Record<string, string>; body?: unknown } = {}): Promise<{ status: number; body: unknown }> {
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

test('mail check now: one account, all accounts, and the written addresses', async () => {
  const one: MailCheckNowView = { account: 'a1', state: 'ok', fetched: 2 };
  const all: MailCheckNowView[] = [one, { account: 'a2', state: 'failed', fetched: 0, reason: 'unreachable' }];
  const calls: { rules?: { written?: boolean } }[] = [];
  const mail = {
    checkNowAccount: async (id: string) => ({ ...one, account: id }),
    checkAllNow: async () => all,
    writtenAddresses: async (id: string) => id === 'a1' ? ['bea@example.com'] : [],
    saveMailSettings: async (patch: { rules?: { written?: boolean } }) => { calls.push(patch); },
    mailSettings: async () => ({}),
  } as unknown as MailService;
  const allRoutes = mailRoutes(mail, { secret: 'test', person: 'p1' });
  const find = (method: string, path: string) => allRoutes.find((r) => r.method === method && r.path === path)!;
  const oneAnswer = await call(find('POST', '/api/mail/accounts/:id/check-now'), { params: { id: 'a1' } });
  assert.equal(oneAnswer.status, 200);
  assert.deepEqual(oneAnswer.body, one);
  const allAnswer = await call(find('POST', '/api/mail/check-now'));
  assert.deepEqual(allAnswer.body, { checks: all });
  const written = await call(find('GET', '/api/mail/accounts/:id/written'), { params: { id: 'a1' } });
  assert.deepEqual(written.body, { account: 'a1', addresses: ['bea@example.com'] });
  await call(find('POST', '/api/mail/settings'), { body: { rules: { written: false } } });
  assert.deepEqual(calls, [{ rules: { written: false } }]);
});
