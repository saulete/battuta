import { z } from 'zod';
import { sendJson, HttpError, type Route } from '../http.ts';
import type { MailService } from '../../core/mail/index.ts';
import { MailRoutineSendError, MailAccessError } from '../../core/mail/index.ts';
import { MAIL_ROUTINE_SEND_CAP } from '../../shared/mail-routine-send.ts';

/**
 * «Puede enviar correo sin preguntarme» on a routine's card, and the sends left as drafts in «Te
 * toca». Only the person's own page reaches these (a session's tool never does): the permission is
 * given here or in Ajustes › Permisos, never by an assistant. Sending or discarding one of those
 * drafts is the drafts' own door (`/api/mail/drafts/:id/send|discard`): the person's click.
 */
const Change = z.object({
  /** On: the permission for the steps it runs now («Volver a permitir» too). Off: taken away. */
  allowed: z.boolean().optional(),
  cap: z.number().int().min(MAIL_ROUTINE_SEND_CAP.min).max(MAIL_ROUTINE_SEND_CAP.max).optional(),
}).refine((b) => b.allowed !== undefined || b.cap !== undefined, { message: 'nothing to change' });

function told(e: unknown): never {
  if (e instanceof MailRoutineSendError) {
    if (e.code === 'not-flow' || e.code === 'not-found') throw new HttpError(404, e.code);
    if (e.code === 'no-store') throw new HttpError(409, 'disabled');
    if (e.code === 'bad-cap') throw new HttpError(400, 'bad-cap');
    throw new HttpError(403, e.code);
  }
  if (e instanceof MailAccessError) throw new HttpError(403, 'denied');
  throw e;
}

export function mailRoutineSendRoutes(mail: MailService): Route[] {
  return [
    {
      method: 'GET', path: '/api/routines/:id/mail-send', access: 'session',
      handler: async ({ res, params }) => {
        try { sendJson(res, 200, await mail.routineSend.view(params.id!)); } catch (e) { told(e); }
      },
    },
    {
      method: 'POST', path: '/api/routines/:id/mail-send', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(Change);
        const id = params.id!;
        try {
          const view = b.allowed === true ? await mail.routineSend.allow(id, b.cap)
            : b.allowed === false ? await mail.routineSend.revoke(id).then((v) => (b.cap !== undefined ? mail.routineSend.setCap(id, b.cap) : v))
              : await mail.routineSend.setCap(id, b.cap!);
          sendJson(res, 200, view);
        } catch (e) { told(e); }
      },
    },
    {
      method: 'GET', path: '/api/mail/routine-asks', access: 'session',
      handler: async ({ res }) => {
        try { sendJson(res, 200, { asks: await mail.routineSend.asks() }); } catch (e) { told(e); }
      },
    },
  ];
}
