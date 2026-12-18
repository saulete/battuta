import { z } from 'zod';
import { sendJson, HttpError, type Route } from '../http.ts';
import type { MailService } from '../../core/mail/index.ts';
import { MailActionRefused, MailFilterDraftSchema } from '../../core/mail/index.ts';

/**
 * The person's filters: read them, save one, remove one, try one against the newest 50 messages,
 * and take back what one did to a message. Saving asks once more when the filter sends mail to the
 * trash: the answer carries how many of the last 50 it would touch.
 */
const Save = MailFilterDraftSchema.extend({
  id: z.string().min(1).max(100).optional(),
  confirmed: z.boolean().optional(),
});
const Empty = z.unknown();

/** A filter's own failure as HTTP: a bad draft, the module off, a filter or an account not there, or a no. */
async function told(e: unknown, mail: MailService, draft?: unknown): Promise<never> {
  if (e instanceof MailActionRefused) {
    switch (e.code) {
      case 'denied': throw new HttpError(403, 'denied');
      case 'disabled': throw new HttpError(409, 'disabled');
      case 'not-found':
      case 'account': throw new HttpError(404, 'not-found');
      case 'changed': throw new HttpError(409, 'changed');
      case 'confirm': {
        const test = draft ? await mail.filtersApi.test(draft as never).catch(() => null) : null;
        throw new HttpError(409, 'confirmation', test ? { affected: test.affected, of: test.of } : undefined);
      }
      default: throw new HttpError(400, e.code);
    }
  }
  throw e;
}

export function mailFilterRoutes(mail: MailService): Route[] {
  return [
    {
      method: 'GET', path: '/api/mail/filters', access: 'session',
      handler: async ({ res }) => {
        try { sendJson(res, 200, { filters: await mail.filtersApi.list() }); } catch (e) { await told(e, mail); }
      },
    },
    {
      method: 'POST', path: '/api/mail/filters', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Save);
        try { sendJson(res, 200, { filter: await mail.filtersApi.save(b, b.confirmed === true, b.id) }); } catch (e) { await told(e, mail, b); }
      },
    },
    {
      method: 'POST', path: '/api/mail/filters/test', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(MailFilterDraftSchema);
        try { sendJson(res, 200, await mail.filtersApi.test(b)); } catch (e) { await told(e, mail); }
      },
    },
    {
      method: 'POST', path: '/api/mail/filters/:id/remove', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, { removed: await mail.filtersApi.remove(params.id!) }); } catch (e) { await told(e, mail); }
      },
    },
    {
      method: 'POST', path: '/api/mail/filters/undo/:message', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, await mail.filtersApi.undo(params.message!)); } catch (e) { await told(e, mail); }
      },
    },
  ];
}
