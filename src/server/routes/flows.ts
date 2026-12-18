import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import type { FlowCardView } from '../../shared/api.ts';
import { HttpError, sendJson, type Route } from '../http.ts';
import { FlowStoreError, type FlowCards } from '../../core/flows/index.ts';

/**
 * The cards flows leave in «Te toca» (spec 6, «El estado guardado de un flujo»): read them, answer
 * one, change a decision, and see the document a card was reviewed from. The page only paints them;
 * the rule is the core's (cards.ts). They live in the Rutinas module.
 */
export interface FlowRouteDeps {
  cards: FlowCards;
  /**
   * The request comes from the person whose cards these are (with a multi-user extension, its
   * sign-in says who): another one finds none and answers none (404). The store also gives back
   * only the person's rows.
   */
  owns: (req: IncomingMessage) => Promise<boolean>;
  /**
   * The routine of a card, for its name and project. Null when it is gone: the row still says what
   * the card holds, and its document cannot be read (there is no project to look in).
   */
  routineOf?: (id: string) => { name: string; projectPath: string } | null;
}

const CardId = /^k[0-9a-f]{40}$/;
const Comment = z.string().max(4_000).optional();
/** `texto`: the text the person changed, for the output that lets them change one (the core caps it). */
const Texto = z.string().max(80_000).optional();
const Answer = z.object({ salida: z.string().min(1).max(40), comment: Comment, texto: Texto }).strict();
const Change = z.object({ salida: z.string().min(1).max(40), comment: Comment, texto: Texto, replaces: z.string().min(1).max(100) }).strict();

const STATUS: Record<FlowStoreError['code'], number> = {
  'no-store': 503, 'not-found': 404, 'already-decided': 409, 'changed-elsewhere': 409, 'bad-output': 400, busy: 409, 'version-changed': 409,
};

/** A rule of the core, as an answer: `already-decided` and `changed-elsewhere` are the 409s the page puts in words. */
function told(e: unknown): unknown {
  return e instanceof FlowStoreError ? new HttpError(STATUS[e.code], e.code) : e;
}

/** The routine's name and project, when it is still there; the card keeps everything else. */
function withRoutine(card: FlowCardView, routineOf: FlowRouteDeps['routineOf']): FlowCardView {
  const routine = routineOf?.(card.routine) ?? null;
  return { ...card, routineName: routine?.name ?? null, projectPath: routine?.projectPath ?? null };
}

export function flowRoutes(d: FlowRouteDeps): Route[] {
  const mine = async (req: IncomingMessage, id?: string) => {
    if (!(await d.owns(req)) || (id !== undefined && !CardId.test(id))) throw new HttpError(404, 'not-found');
  };
  return [
    {
      method: 'GET', path: '/api/flows/cards', access: 'session',
      handler: async ({ req, res, url }) => {
        if (!(await d.owns(req))) { sendJson(res, 200, { cards: [], total: 0 }); return; }
        const routine = url.searchParams.get('routine');
        try {
          const waiting = await d.cards.waiting(routine ? { routine } : {});
          sendJson(res, 200, { ...waiting, cards: waiting.cards.map((c) => withRoutine(c, d.routineOf)) });
        } catch (e) { throw told(e); }
      },
    },
    {
      method: 'GET', path: '/api/flows/cards/:id', access: 'session',
      handler: async ({ req, res, params }) => {
        await mine(req, params.id);
        try { sendJson(res, 200, withRoutine(await d.cards.get(params.id!), d.routineOf)); } catch (e) { throw told(e); }
      },
    },
    {
      // The document as it was reviewed: only while its bytes are still the card's. `changed` is 409
      // and the page says it in words; never another file shown as the proof.
      method: 'GET', path: '/api/flows/cards/:id/file', access: 'session',
      handler: async ({ req, res, params }) => {
        await mine(req, params.id);
        try {
          const card = await d.cards.get(params.id!);
          const project = d.routineOf?.(card.routine)?.projectPath;
          if (!project) throw new HttpError(404, 'file-missing');
          const file = await d.cards.file(card.id, project);
          if (file.state !== 'same') {
            if (file.state === 'missing') throw new HttpError(404, 'file-missing');
            if (file.state === 'none') throw new HttpError(404, 'no-file');
            if (file.state === 'too-big') throw new HttpError(413, 'file-too-big');
            // Only a PDF goes out as one: a Word file or a page would show broken, or worse.
            if (file.state === 'not-pdf') throw new HttpError(415, 'file-not-pdf');
            throw new HttpError(409, 'file-changed');
          }
          res.writeHead(200, {
            'content-type': 'application/pdf', 'content-length': String(file.bytes.length),
            'x-content-type-options': 'nosniff', 'cache-control': 'no-store', 'content-disposition': 'inline',
            'cross-origin-resource-policy': 'same-origin', 'referrer-policy': 'no-referrer',
          });
          res.end(file.bytes);
        } catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/flows/cards/:id/answer', access: 'session',
      handler: async ({ req, res, params, body }) => {
        const b = await body(Answer);
        await mine(req, params.id);
        try { sendJson(res, 200, await d.cards.answer(params.id!, { salida: b.salida, ...(b.comment !== undefined ? { comment: b.comment } : {}), ...(b.texto !== undefined ? { texto: b.texto } : {}) })); } catch (e) { throw told(e); }
      },
    },
    {
      method: 'POST', path: '/api/flows/cards/:id/change', access: 'session',
      handler: async ({ req, res, params, body }) => {
        const b = await body(Change);
        await mine(req, params.id);
        try { sendJson(res, 200, await d.cards.change(params.id!, { salida: b.salida, replaces: b.replaces, ...(b.comment !== undefined ? { comment: b.comment } : {}), ...(b.texto !== undefined ? { texto: b.texto } : {}) })); } catch (e) { throw told(e); }
      },
    },
  ];
}
