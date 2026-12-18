import { z } from 'zod';
import { sendJson, HttpError, type Route } from '../http.ts';
import type { MailService } from '../../core/mail/index.ts';
import { MailActionError } from '../../core/mail/index.ts';
import { Empty } from './mail-write.ts';

/**
 * «Archivar», «Papelera» and «Mover a» in the account, their «Deshacer», and the answer about the
 * marks earlier versions kept only in Battuta. The person's own click: a session never reaches
 * these routes' writes without the mailbox's permission, which the service asks.
 */

/** The chosen threads (their root rows), which copies of them, and where they go. */
const Relocate = z.object({
  ids: z.array(z.string().min(8).max(100)).min(1).max(500),
  from: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('folder'), folder: z.string().min(1).max(1_000) }),
    z.object({ kind: z.literal('inbox') }),
    z.object({ kind: z.literal('copies') }),
  ]),
  to: z.discriminatedUnion('kind', [
    z.object({ kind: z.literal('archive') }),
    z.object({ kind: z.literal('trash') }),
    z.object({ kind: z.literal('folder'), folder: z.string().min(1).max(1_000) }),
  ]),
});
const LegacyAnswer = z.object({ answer: z.enum(['move', 'keep']) });

/** A move the mailbox's permissions refuse is 403; the module off is 409; a thread not there 404. */
function told(e: unknown): never {
  if (e instanceof MailActionError && e.code === 'denied') throw new HttpError(403, 'denied');
  if (e instanceof MailActionError && e.code === 'disabled') throw new HttpError(409, 'disabled');
  if (e instanceof MailActionError && e.code === 'not-found') throw new HttpError(404, 'not-found');
  throw e;
}

export function mailRelocateRoutes(mail: MailService): Route[] {
  return [
    {
      method: 'POST', path: '/api/mail/relocate', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(Relocate);
        sendJson(res, 200, await mail.relocate(b.ids, b.from, b.to).catch(told));
      },
    },
    {
      method: 'POST', path: '/api/mail/relocate/:id/undo', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        const done = await mail.undoRelocate(params.id!).catch(told);
        if (!done) throw new HttpError(404, 'not-found');
        sendJson(res, 200, done);
      },
    },
    {
      method: 'GET', path: '/api/mail/legacy', access: 'session',
      handler: async ({ res }) => { sendJson(res, 200, await mail.legacyMarks().catch(told)); },
    },
    {
      method: 'POST', path: '/api/mail/legacy', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(LegacyAnswer);
        sendJson(res, 200, await mail.answerLegacy(b.answer).catch(told));
      },
    },
  ];
}
