import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import type { MailService } from '../../core/mail/index.ts';
import { MailTagError } from '../../core/mail/index.ts';

const Color = z.enum(['neutral', 'accent', 'green']);
const Name = z.string().min(1).max(200);
const Create = z.object({ account: z.string().min(1).max(100).optional(), name: Name, color: Color });
const Edit = z.object({ name: Name.optional(), color: Color.optional() }).refine((b) => b.name !== undefined || b.color !== undefined, { message: 'nothing to change' });
const Apply = z.object({
  ids: z.array(z.string().min(8).max(100)).min(1).max(100),
  tag: z.string().min(1).max(200),
  on: z.boolean(),
});
const Empty = z.unknown();

/** A tag's own failures as HTTP: gone, already there, a name or colour that is not one, the module off. */
function tagFailure(e: unknown): never {
  if (e instanceof MailTagError) {
    const status = e.code === 'not-found' ? 404
      : e.code === 'exists' ? 409
        : e.code === 'denied' ? 403
          : e.code === 'disabled' ? 409
            : e.code === 'no-store' ? 503 : 400;
    throw new HttpError(status, e.code);
  }
  throw e;
}

/**
 * The person's own tags: read, make, rename or recolour, remove from every message, and put on or
 * take off a thread. Reading asks `see`, everything else `change` (tags/: create, apply, edit,
 * remove); removing a tag never asks `delete`, because it never deletes a message.
 */
export function mailTagRoutes(mail: MailService): Route[] {
  return [
    {
      method: 'GET', path: '/api/mail/tags', access: 'session',
      handler: async ({ res }) => {
        try { sendJson(res, 200, { tags: await mail.mailTags() }); } catch (e) { tagFailure(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/tags', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Create);
        try { sendJson(res, 200, { tag: await mail.createTag(b.account, b.name, b.color) }); } catch (e) { tagFailure(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/tags/:id', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Edit);
        try { sendJson(res, 200, { tag: await mail.updateTag(params.id!, { ...b }) }); } catch (e) { tagFailure(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/tags/:id/remove', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        try { sendJson(res, 200, { removed: await mail.removeTag(params.id!) }); } catch (e) { tagFailure(e); }
      },
    },
    {
      method: 'POST', path: '/api/mail/tags/apply', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Apply);
        try { sendJson(res, 200, await mail.tagThreads(b.ids, b.tag, b.on)); } catch (e) { tagFailure(e); }
      },
    },
  ];
}
