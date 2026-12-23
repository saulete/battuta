import { z } from 'zod';
import type { IncomingMessage } from 'node:http';
import { HttpError, sendEmpty, sendJson, type Route } from '../http.ts';
import { readPlainBytes } from '../../system/deliverable-files.ts';
import { DELIVERABLES_PROJECTS_MAX, type CopyBundle, type DeliverablesView, type LinkedAnswer, type ShownCopy } from '../../shared/api.ts';
import { DELIVERABLES_MAX, STATE_ACTIONS, type ShownQuery, type StateAction, type StateBefore, type StateTarget, type TrayQuery } from '../../core/deliverables.ts';

export interface DeliverableRouteDeps {
  /** Filtered by origin, projects and type before the newest 200 suggested are kept (spec 6). */
  view: (q: TrayQuery) => Promise<DeliverablesView>;
  /** This core's person (defence in depth behind the HTTP door): another gets 404 on a copy by id. */
  owns?: (req: IncomingMessage) => Promise<boolean>;
  /**
   * The copy kept of the version a chat card shows: only this person's, only of that session;
   * null when there is none (or Entregables is off), and the card reads the original.
   */
  shown?: (q: ShownQuery) => Promise<ShownCopy | null>;
  /**
   * A copy's pieces (spec 6), by the id of its row or of a link's copy: what it carries and what it
   * could not keep (null: no such copy, or one without pieces); and one piece by the path its document
   * writes, only one its index names.
   */
  bundle?: (id: string) => Promise<CopyBundle | null>;
  asset?: (id: string, src: string) => Promise<{ abs: string; type: 'image' | 'style'; size: number } | null>;
  /** That card's copy, deleted from Entregables, is still in Battuta's trash: the card says so, with the way there. */
  inTrash?: (q: { sessionId: string; id: string }) => boolean;
  /**
   * A file an answer named (spec 6, «Enlaces del chat»): where it was, whether it is still there and
   * the copy kept of it, only this person's, only of that session.
   */
  linked?: (q: { sessionId: string; msg: string; ref: string }) => Promise<LinkedAnswer>;
  /**
   * «Pedir un cambio» (spec 6): to the session that made it, resumed if
   * closed and «al acabar» if it works; a new session in its project when it is gone.
   */
  change: (id: string, what: string) => Promise<{ sessionId: string; queued: boolean; created: boolean }>;
  /**
   * «Mostrar en el Finder / Explorador» (spec 6): only from this machine and never in the container
   * (it throws 403), the kept copy or the original (404 when neither is there).
   */
  reveal?: (req: IncomingMessage, id: string) => Promise<void>;
  /** What the kept copies take on disk, for Estado. */
  usage?: () => Promise<{ bytes: number; complete: boolean }>;
  /**
   * «Borrar» (spec 6): a row of Entregables out of the tray, its copy to Battuta's trash (the entry,
   * for «Deshacer»); null when there is no such row (404).
   */
  remove?: (id: string, whole?: boolean) => Promise<{ trashId: string | null; trashIds: string[] } | null>;
  /**
   * «Actualizar»: the original of a row copied again, as a new shown version, after the
   * checks of show_file. What was done: a new version, «ya estaba al día», or not kept and why.
   * Null: no such row (404). Throws an HttpError when it may not be done.
   */
  refresh?: (id: string) => Promise<{ kept: 'saved' | 'same' | 'secret' | 'too-big'; id: string } | null>;
  /**
   * A move on where rows stand: some rows, a file a session showed, or every row a session
   * showed. What each was, for
   * Deshacer; null when none of the rows is there (404).
   */
  act?: (target: StateTarget, action: StateAction) => Promise<StateBefore[] | null>;
  /** Deshacer: each row back to the state it had. */
  restoreStates?: (items: StateBefore[]) => Promise<void>;
  /** «Recuperar»: a document out of «Superados»; false when there is no such superseded row (404). */
  recover?: (id: string) => Promise<boolean>;
  /** «Separar»: paths never grouped by name again; the ones it changed, for «Deshacer». */
  separate?: (paths: string[]) => Promise<string[]>;
  /** «Deshacer» of «Separar»: those paths may be grouped again. How many. */
  join?: (paths: string[]) => Promise<number>;
}

const QuerySchema = z.object({
  origin: z.enum(['session', 'routine']).optional(),
  /** Only what this routine delivered («Ver lo que ha entregado»), by its id. */
  routine: z.string().regex(/^[0-9A-Za-z_-]{1,80}$/).optional(),
  /** Only what this recipe delivered: its name and its layer, as its sessions keep them. */
  recipe: z.string().min(1).max(200).optional(), recipeLayer: z.string().min(1).max(4200).optional(),
  /** Only what is named so (Entregables' box, ⌘K and Buscar). */
  q: z.string().trim().min(1).max(200).optional(),
  /** One row by its id: a link to a document outside the page reads only that row (and never versions). */
  id: z.string().regex(/^[0-9A-Za-z-]{1,80}$/).optional(),
  /** Any of these projects (`project` repeated, spec 6.2); one alone as before. */
  project: z.array(z.string().min(1).max(4096)).max(DELIVERABLES_PROJECTS_MAX),
  kind: z.enum(['document', 'image']).optional(),
  limit: z.coerce.number().int().min(1).max(DELIVERABLES_MAX).optional(),
  offset: z.coerce.number().int().min(0).max(DELIVERABLES_MAX).optional(),
  pending: z.literal('1').optional(),
  /** One row per document: Entregables' own screen asks for it; the panels list every showing. */
  group: z.literal('1').optional(),
  /** With `group`: no look at the originals, what a session's right column asks on each refresh. */
  brief: z.literal('1').optional(),
  /** With `group`: the originals looked at, nothing kept, the viewer's refreshes. */
  look: z.literal('1').optional(),
  /** With `group`: only the documents in «Superados». */
  superseded: z.literal('1').optional(),
});
/** A chat card's copy: its session, the path it shows, and the record's id or the size the card said. */
const ShownSchema = z.object({
  sessionId: z.string().min(1).max(80),
  path: z.string().min(1).max(4096),
  id: z.string().regex(/^[0-9A-Za-z-]{1,80}$/).optional(),
  size: z.string().regex(/^\d{1,15}$/).transform(Number).optional(),
});
/** A copy's id (a row's or a link's copy's) and a path its document writes. */
const PieceSchema = z.object({ id: z.string().regex(/^[0-9A-Za-z-]{1,80}$/), src: z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/).optional() });
/** The types a piece is served with; an SVG as a picture only, with its own policy (as Ficheros serves one). */
const PIECE_TYPES: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', avif: 'image/avif', svg: 'image/svg+xml', css: 'text/css; charset=utf-8' };
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

/** A link of the chat: its session, its message (the item's id before `#`) and the path as written. */
const LinkedSchema = z.object({
  sessionId: z.string().min(1).max(80),
  msg: z.string().min(1).max(200).regex(/^[^\u0000-\u001f\u007f]+$/),
  ref: z.string().min(1).max(4096).regex(/^[^\u0000-\u001f\u007f]+$/),
});
const ChangeSchema = z.object({ id: z.string().min(1).max(100), what: z.string().trim().min(1).max(20_000) });
const IdSchema = z.object({ id: z.string().min(1).max(100) });
/** «Separar» and its «Deshacer»: the paths of a family by name. */
const PathsSchema = z.object({ paths: z.array(z.string().min(1).max(4096)).min(1).max(200) });
/** `whole`: Entregables' «Borrar», the document with every version; without it, Te toca's «Descartar», that content. */
const RemoveSchema = z.object({ id: z.string().min(1).max(100), whole: z.boolean().optional() });
const StateSchema = z.union([
  z.object({ ids: z.array(z.string().min(1).max(100)).min(1).max(500), action: z.enum(STATE_ACTIONS) }).strict(),
  z.object({ sessionId: z.string().min(1).max(100), path: z.string().min(1).max(4096), action: z.enum(STATE_ACTIONS) }).strict(),
  z.object({ sessionId: z.string().min(1).max(100), action: z.enum(STATE_ACTIONS) }).strict(),
]);
const RestoreSchema = z.object({
  items: z.array(z.object({ id: z.string().min(1).max(100), state: z.enum(['new', 'glimpsed', 'later']).nullable() })).max(500),
});

/**
 * Entregables (spec 6): the tray, «Pedir un cambio», «Mostrar en el Finder», «Borrar», and where each
 * row stands for the person.
 */
export function deliverableRoutes(d: DeliverableRouteDeps): Route[] {
  return [
    {
      method: 'GET', path: '/api/deliverables', access: 'session',
      handler: async ({ res, url }) => {
        const q = QuerySchema.safeParse({
          origin: url.searchParams.get('origin') ?? undefined,
          routine: url.searchParams.get('routine') ?? undefined,
          recipe: url.searchParams.get('recipe') ?? undefined,
          recipeLayer: url.searchParams.get('recipeLayer') ?? undefined,
          q: url.searchParams.get('q') ?? undefined,
          id: url.searchParams.get('id') ?? undefined,
          project: url.searchParams.getAll('project'),
          kind: url.searchParams.get('kind') ?? undefined,
          limit: url.searchParams.get('limit') ?? undefined,
          offset: url.searchParams.get('offset') ?? undefined,
          pending: url.searchParams.get('pending') ?? undefined,
          group: url.searchParams.get('group') ?? undefined,
          superseded: url.searchParams.get('superseded') ?? undefined,
          brief: url.searchParams.get('brief') ?? undefined,
          look: url.searchParams.get('look') ?? undefined,
        });
        if (!q.success) throw new HttpError(400, 'bad-query');
        const { origin, routine, recipe, recipeLayer, q: name, id, project, kind, limit, offset, pending, group, superseded, brief, look } = q.data;
        sendJson(res, 200, await d.view({
          ...(origin ? { origin } : {}), ...(routine ? { routine } : {}), ...(recipe && recipeLayer ? { recipe: { name: recipe, layer: recipeLayer } } : {}), ...(name ? { q: name } : {}), ...(id ? { id } : {}), ...(project.length ? { projectPaths: project } : {}), ...(kind ? { kind } : {}),
          ...(limit !== undefined ? { limit } : {}), ...(offset !== undefined ? { offset } : {}), ...(pending ? { pending: true } : {}),
          ...(group ? { group: true } : {}), ...(superseded ? { superseded: true } : {}), ...(brief ? { brief: true } : {}),
          ...(look ? { look: true } : {}),
        }));
      },
    },
    {
      method: 'GET', path: '/api/deliverables/shown', access: 'session',
      handler: async ({ res, url }) => {
        const q = ShownSchema.safeParse({
          sessionId: url.searchParams.get('sessionId') ?? undefined,
          path: url.searchParams.get('path') ?? undefined,
          id: url.searchParams.get('id') ?? undefined,
          size: url.searchParams.get('size') ?? undefined,
        });
        if (!q.success) throw new HttpError(400, 'bad-query');
        const { sessionId, path, id, size } = q.data;
        // Deleted and still in the trash: that, never another showing found by its path in its place.
        if (id && d.inTrash?.({ sessionId, id })) { sendJson(res, 200, { copy: null, inTrash: true }); return; }
        sendJson(res, 200, { copy: d.shown ? await d.shown({ sessionId, path, ...(id ? { id } : {}), ...(size !== undefined ? { size } : {}) }) : null });
      },
    },
    {
      method: 'GET', path: '/api/deliverables/bundle', access: 'session',
      handler: async ({ req, res, url }) => {
        if (d.owns && !(await d.owns(req))) throw new HttpError(404, 'not-found');
        const q = PieceSchema.safeParse({ id: url.searchParams.get('id') ?? undefined });
        if (!q.success) throw new HttpError(400, 'bad-query');
        sendJson(res, 200, { bundle: d.bundle ? await d.bundle(q.data.id) : null });
      },
    },
    {
      method: 'GET', path: '/api/deliverables/asset', access: 'session',
      handler: async ({ req, res, url }) => {
        if (d.owns && !(await d.owns(req))) throw new HttpError(404, 'not-found');
        const q = PieceSchema.safeParse({ id: url.searchParams.get('id') ?? undefined, src: url.searchParams.get('src') ?? undefined });
        if (!q.success || !q.data.src) throw new HttpError(400, 'bad-query');
        const a = d.asset ? await d.asset(q.data.id, q.data.src) : null;
        const type = a ? PIECE_TYPES[a.abs.split('.').pop() ?? ''] : undefined;
        if (!a || !type) throw new HttpError(404, 'not-found');
        // Never through a link, and never more than the piece's own limit.
        const body = await readPlainBytes(a.abs, a.size);
        if (!body) throw new HttpError(404, 'not-found');
        res.writeHead(200, {
          'content-type': type, 'content-length': body.length, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
          'content-disposition': 'inline', 'cross-origin-resource-policy': 'same-origin', 'referrer-policy': 'no-referrer',
          ...(type === 'image/svg+xml' ? { 'content-security-policy': SVG_CSP } : {}),
        });
        res.end(body);
      },
    },
    {
      method: 'GET', path: '/api/deliverables/linked', access: 'session',
      handler: async ({ res, url }) => {
        const q = LinkedSchema.safeParse({
          sessionId: url.searchParams.get('sessionId') ?? undefined,
          msg: url.searchParams.get('msg') ?? undefined,
          ref: url.searchParams.get('ref') ?? undefined,
        });
        if (!q.success) throw new HttpError(400, 'bad-query');
        sendJson(res, 200, d.linked ? await d.linked(q.data) : { at: null, exists: false, copy: null } satisfies LinkedAnswer);
      },
    },
    {
      method: 'POST', path: '/api/deliverables/change', access: 'session',
      handler: async ({ res, body }) => { const b = await body(ChangeSchema); sendJson(res, 200, await d.change(b.id, b.what)); },
    },
    {
      method: 'POST', path: '/api/deliverables/reveal', access: 'session',
      handler: async ({ req, res, body }) => {
        if (!d.reveal) throw new HttpError(404, 'not-found');
        const b = await body(IdSchema);
        await d.reveal(req, b.id);
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/deliverables/refresh', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(IdSchema);
        const r = d.refresh ? await d.refresh(b.id) : null;
        if (!r) throw new HttpError(404, 'not-found');
        sendJson(res, 200, r);
      },
    },
    {
      method: 'POST', path: '/api/deliverables/separate', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(PathsSchema);
        sendJson(res, 200, { paths: d.separate ? await d.separate(b.paths) : [] });
      },
    },
    {
      method: 'POST', path: '/api/deliverables/join', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(PathsSchema);
        sendJson(res, 200, { joined: d.join ? await d.join(b.paths) : 0 });
      },
    },
    {
      method: 'POST', path: '/api/deliverables/recover', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(IdSchema);
        if (!(d.recover && (await d.recover(b.id)))) throw new HttpError(404, 'not-found');
        sendEmpty(res, 204);
      },
    },
    {
      method: 'POST', path: '/api/deliverables/remove', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(RemoveSchema);
        const r = d.remove ? await d.remove(b.id, b.whole) : null;
        if (!r) throw new HttpError(404, 'not-found');
        sendJson(res, 200, r);
      },
    },
    {
      method: 'POST', path: '/api/deliverables/state', access: 'session',
      handler: async ({ res, body }) => {
        const { action, ...target } = await body(StateSchema);
        const before = d.act ? await d.act(target, action) : null;
        if (!before) throw new HttpError(404, 'not-found');
        sendJson(res, 200, { before });
      },
    },
    {
      method: 'POST', path: '/api/deliverables/state/restore', access: 'session',
      handler: async ({ res, body }) => {
        const b = await body(RestoreSchema);
        if (!d.restoreStates) throw new HttpError(404, 'not-found');
        await d.restoreStates(b.items);
        sendEmpty(res, 204);
      },
    },
    {
      method: 'GET', path: '/api/deliverables/usage', access: 'session',
      handler: async ({ res }) => {
        if (!d.usage) throw new HttpError(404, 'not-found');
        sendJson(res, 200, await d.usage());
      },
    },
  ];
}
