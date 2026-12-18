import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import type { Catalog, CommandOption } from '../../shared/api.ts';
import { MAX_DRAFT, type Drafts } from '../../core/drafts.ts';
import { MAX_ATTACHMENT } from '../../system/attachments.ts';

export interface ComposerRouteDeps {
  catalog: () => Omit<Catalog, 'commands'>;
  commands: (sessionId: string) => Promise<CommandOption[] | null> | CommandOption[] | null;
  drafts: Drafts;
  /** The session is Battuta's and not leaving: a late save for one deleted or let go must not bring its draft back. */
  takesDrafts: (sessionId: string) => boolean;
  /** Saves an attached file for this session; null if the session is not Battuta's. */
  attach: (sessionId: string, name: string, data: Buffer) => Promise<string | null>;
  /** Saves a file attached to the box that starts a session, before the session exists. */
  attachNew: (name: string, data: Buffer) => Promise<string>;
  /** Files of the session's folder whose path contains `q` (for @ mentions). */
  find: (sessionId: string, q: string) => Promise<string[] | null>;
}

const ID = /^[A-Za-z0-9-]{1,80}$/;

/** The box to write in (spec 6): models, commands, drafts, attachments and @ mentions. */
export function composerRoutes(d: ComposerRouteDeps): Route[] {
  return [
    { method: 'GET', path: '/api/catalog', access: 'session', handler: ({ res }) => sendJson(res, 200, d.catalog()) },
    {
      method: 'GET', path: '/api/sessions/:id/commands', access: 'session',
      handler: async ({ res, params }) => { const c = await d.commands(params.id!); if (!c) throw new HttpError(404, 'not-found'); sendJson(res, 200, c); },
    },
    {
      method: 'GET', path: '/api/sessions/:id/find', access: 'session',
      handler: async ({ res, params, url }) => {
        const r = await d.find(params.id!, z.string().max(300).parse(url.searchParams.get('q') ?? ''));
        if (!r) throw new HttpError(404, 'not-found');
        sendJson(res, 200, r);
      },
    },
    { method: 'GET', path: '/api/drafts', access: 'session', handler: ({ res }) => sendJson(res, 200, d.drafts.all()) },
    {
      method: 'POST', path: '/api/drafts/:id', access: 'session',
      handler: async ({ res, params, body }) => {
        if (!ID.test(params.id!) || !d.takesDrafts(params.id!)) throw new HttpError(404, 'not-found');
        // In bytes, the worst JSON a text of MAX_DRAFT characters can take (a control character is 6).
        const { text } = await body(z.object({ text: z.string().max(MAX_DRAFT) }), MAX_DRAFT * 6 + 1024);
        // Deleted or let go while the body was arriving.
        if (!d.takesDrafts(params.id!)) throw new HttpError(404, 'not-found');
        await d.drafts.set(params.id!, text);
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/attachments', access: 'session',
      handler: async ({ res, params, url, raw }) => {
        const name = z.string().min(1).max(255).parse(url.searchParams.get('name') ?? '');
        const path = await d.attach(params.id!, name, await raw(MAX_ATTACHMENT));
        if (!path) throw new HttpError(404, 'not-found');
        sendJson(res, 201, { path });
      },
    },
    {
      method: 'POST', path: '/api/attachments', access: 'session',
      handler: async ({ res, url, raw }) => {
        const name = z.string().min(1).max(255).parse(url.searchParams.get('name') ?? '');
        sendJson(res, 201, { path: await d.attachNew(name, await raw(MAX_ATTACHMENT)) });
      },
    },
  ];
}
