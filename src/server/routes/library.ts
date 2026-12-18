import { z } from 'zod';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import { ExamplesSchema, ExampleError, type Examples } from '../../core/ask-examples.ts';
import type { LibraryView, LibraryImportResult, LibraryPieceKind, SkillProposalView } from '../../shared/api.ts';
import type { PageEditView, PageSave } from '../../core/library.ts';

export interface LibraryRouteDeps {
  view: () => Promise<LibraryView>;
  pieceText: (layer: string, kind: LibraryPieceKind, name: string) => Promise<string | null>;
  /** A piece's fingerprint and whether «Editar» opens for it (a skill or recipe of «Tuya», not a link). */
  pieceEdit: (layer: string, kind: LibraryPieceKind, name: string) => Promise<{ etag: string | null; editable: boolean }>;
  /** «Editar» (spec 6): a piece of «Tuya» as the editor shows it; null when it cannot be edited. */
  editView: (name: string) => Promise<PageEditView | null>;
  /** «Nueva receta» and «Editar» save: the result, or why not. */
  save: (x: PageSave) => Promise<{ name: string } | string>;
  setEnabled: (kind: LibraryPieceKind, name: string, on: boolean) => Promise<void>;
  remove: (kind: LibraryPieceKind, name: string) => Promise<void>;
  /** «Nueva skill» and «Pedir un cambio»: a session in that project, told to use propose_skill. */
  /** «Nueva skill» and «Pedir un cambio»; `examples`, files to imitate (spec 6). */
  ask: (a: { what: string; projectPath: string; examples?: Examples }) => Promise<{ sessionId: string }>;
  accept: (id: string) => Promise<SkillProposalView>;
  /** The skill and recipe proposals waiting, without reading the layers (Te toca and its number). */
  proposals: () => SkillProposalView[];
  discard: (id: string) => Promise<void>;
  exportZip: () => Promise<Buffer>;
  importZip: (zip: Buffer) => Promise<LibraryImportResult>;
  /** The request comes from the person whose proposals these are: another one sees none and acts on none (404). */
  owns?: (req: import('node:http').IncomingMessage) => Promise<boolean>;
}

const Kind = z.enum(['skill', 'agent', 'command']);
const Name = z.string().min(1).max(200);
const Piece = z.object({ kind: Kind, name: Name });
const Empty = z.object({}).strict();
/** What the page saves: the size limits of a proposal's own schemas, checked again by the library. */
const SaveSchema = z.object({
  mode: z.enum(['new', 'change']), kind: z.enum(['skill', 'recipe']), name: Name,
  description: z.string().max(4000), instructions: z.string().max(200_000), etag: z.string().max(80).optional(),
  title: z.string().max(400).optional(), needsFiles: z.boolean().optional(), modelMayUse: z.boolean().optional(),
  fields: z.array(z.object({
    id: z.string().max(80), title: z.string().max(400), description: z.string().max(2000).optional(), required: z.boolean().optional(),
    options: z.array(z.union([z.string().max(400), z.object({ value: z.string().max(400), label: z.string().max(400) }).strict()])).max(60).optional(),
  }).strict()).max(40).optional(),
}).strict();
const MAX_ZIP = 50 * 1024 * 1024;
const notFound = (e: unknown): never => {
  if (e instanceof Error && e.message === 'not-found') throw new HttpError(404, 'not-found');
  throw e;
};

/** Biblioteca: the view, one piece's text, on/off, remove, ask a session, proposals, zip. */
export function libraryRoutes(d: LibraryRouteDeps): Route[] {
  const owns = async (req: import('node:http').IncomingMessage) => (d.owns ? d.owns(req) : true);
  return [
    {
      // «Editar» (spec 6): what the editor starts from, with the fingerprint a change is saved over.
      method: 'GET', path: '/api/library/edit', access: 'session',
      handler: async ({ res, url }) => {
        const name = Name.safeParse(url.searchParams.get('name'));
        if (!name.success) throw new HttpError(400, 'bad-query');
        const v = await d.editView(name.data);
        if (!v) throw new HttpError(404, 'not-found');
        sendJson(res, 200, v);
      },
    },
    {
      // «Nueva receta» and «Editar» (spec 6): «Tuya» written from the page, as accepting a proposal writes it.
      method: 'POST', path: '/api/library/save', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(SaveSchema);
        if (b.mode === 'change' && !b.etag) throw new HttpError(400, 'no-etag');
        const r = await d.save(b);
        if (typeof r !== 'string') { sendJson(res, 200, r); return; }
        throw new HttpError(r === 'exists' || r === 'changed' || r === 'linked' ? 409 : r === 'not-found' ? 404 : 400, r);
      },
    },
    { method: 'GET', path: '/api/library/proposals', access: 'session', handler: async ({ req, res }) => sendJson(res, 200, { proposals: (await owns(req)) ? d.proposals() : [] }) },
    { method: 'GET', path: '/api/library', access: 'session', handler: async ({ req, res }) => {
      const v = await d.view();
      if (await owns(req)) { sendJson(res, 200, v); return; }
      // Another person's draft is not theirs to see: no session, no «Descartar el borrador» (as proposals).
      sendJson(res, 200, { ...v, proposals: [], layers: v.layers.map((l) => ({ ...l, pieces: l.pieces.map((p) => ({ ...p, editing: null })) })) });
    } },
    {
      method: 'GET', path: '/api/library/piece', access: 'session',
      handler: async ({ res, url }) => {
        const q = z.object({ layer: z.string().min(1).max(4200), kind: Kind, name: Name }).safeParse({ layer: url.searchParams.get('layer'), kind: url.searchParams.get('kind'), name: url.searchParams.get('name') });
        if (!q.success) throw new HttpError(400, 'bad-query');
        const text = await d.pieceText(q.data.layer, q.data.kind, q.data.name);
        if (text === null) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { text, ...(await d.pieceEdit(q.data.layer, q.data.kind, q.data.name)) });
      },
    },
    {
      method: 'POST', path: '/api/library/enabled', access: 'session',
      handler: async ({ res, body }) => { const b = await body(Piece.extend({ on: z.boolean() })); await d.setEnabled(b.kind, b.name, b.on).catch(notFound); sendEmpty(res, 204); },
    },
    {
      method: 'POST', path: '/api/library/remove', access: 'session',
      handler: async ({ res, body }) => { const b = await body(Piece); await d.remove(b.kind, b.name).catch(notFound); sendEmpty(res, 204); },
    },
    {
      method: 'POST', path: '/api/library/ask', access: 'session',
      handler: async ({ res, body }) => {
        // «Nueva skill» only: a change is asked for in a session's «Automatizar» tab.
        const b = await body(z.object({ what: z.string().trim().min(1).max(20_000), projectPath: z.string().min(1).max(4096), examples: ExamplesSchema.optional() }).strict());
        sendJson(res, 200, await d.ask(b).catch((e: unknown) => { if (e instanceof ExampleError) throw new HttpError(400, `bad-example: ${e.path}`); throw e; }));
      },
    },
    {
      method: 'POST', path: '/api/library/proposals/:pid/accept', access: 'session',
      handler: async ({ req, res, params, body }) => {
        await body(Empty);
        if (!(await owns(req))) throw new HttpError(404, 'not-found');
        sendJson(res, 200, await d.accept(params.pid!).catch((e: unknown) => { if (e instanceof Error && e.message === 'linked') throw new HttpError(409, 'linked'); return notFound(e); }));
      },
    },
    {
      method: 'POST', path: '/api/library/proposals/:pid/discard', access: 'session',
      handler: async ({ req, res, params, body }) => { await body(Empty); if (!(await owns(req))) throw new HttpError(404, 'not-found'); await d.discard(params.pid!).catch(notFound); sendEmpty(res, 204); },
    },
    {
      // A download: it changes nothing (spec 4, nothing changes by GET).
      method: 'GET', path: '/api/library/export', access: 'session',
      handler: async ({ res }) => {
        const zip = await d.exportZip().catch((e: unknown) => { if (e instanceof Error && e.message === 'too-big') throw new HttpError(413, 'too-big'); throw e; });
        res.writeHead(200, { 'content-type': 'application/zip', 'content-disposition': 'attachment; filename="battuta-library.zip"', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });
        res.end(zip);
      },
    },
    {
      method: 'POST', path: '/api/library/import', access: 'session',
      handler: async ({ res, raw }) => {
        const zip = await raw(MAX_ZIP);
        try { sendJson(res, 200, await d.importZip(zip)); } catch (e) {
          const code = e instanceof Error ? e.message : '';
          throw new HttpError(code === 'too-big' ? 413 : 422, code === 'too-big' || code === 'nothing-to-import' ? code : 'bad-zip');
        }
      },
    },
  ];
}
