import { z } from 'zod';
import { sendJson, type Route } from '../http.ts';
import type { EventHub } from '../events.ts';
import { type Trash, TrashRefused } from '../../core/trash.ts';
import type { SessionManager } from '../../core/sessions.ts';
import type { Builders } from '../../core/builders.ts';
import type { Drafts } from '../../core/drafts.ts';
import type { ExternalSessions } from '../../core/external.ts';
import { Files, FilesError } from '../../system/files.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';

export interface TrashRouteDeps {
  trash: Pick<Trash, 'list' | 'taken' | 'restoreCopy'>;
  /** Takes an entry out of the trash, with what its kind brings back (a project in the list, a copy's rows). */
  restoreTrash: (id: string) => ReturnType<Trash['restore']>;
  sessions: Pick<SessionManager, 'restorable' | 'restoreRecord' | 'rememberHandedOut'>;
  builders: Pick<Builders, 'releaseSession'>;
  drafts: Pick<Drafts, 'all' | 'append'>;
  external: Pick<ExternalSessions, 'invalidate'>;
  hub: Pick<EventHub, 'publish'>;
  /** The language of now, for the word a copy's name carries. */
  lang: () => Lang;
  /** The data folder, whose `trash/files` holds what was deleted, and the places nothing is written in. */
  battutaHome: string;
  forbidden: string[];
}

/** Ajustes › Papelera (spec 6): what is in Battuta's trash, and bringing it back, in its place or as a copy. */
export function trashRoutes(d: TrashRouteDeps): Route[] {
  const { trash, restoreTrash, sessions, builders, drafts, external, hub, forbidden } = d;
  return [
    {
      // `taken`: a file whose place has something now; Ajustes › Papelera offers it as a copy.
      // `outside`: a session from the IDE or the terminal, labelled so in the list.
      method: 'GET', path: '/api/trash', access: 'session',
      // `where`: a lost one (found in the trash with no entry) says where it is, to take it by hand.
      handler: async ({ res }) => sendJson(res, 200, await Promise.all(trash.list().map(async ({ record: _r, root: _root, draft: _d, moved, ...e }) => {
        const r = _r as { name?: string; outside?: boolean } | null;
        return { ...e, moved, name: r?.name ?? e.sessionId, outside: r?.outside === true, taken: await trash.taken(e.id), ...(e.lost ? { where: moved[0]?.to ?? '' } : {}) };
      }))),
    },
    {
      // `asCopy` («Restaurar como copia»): a file next to the one in its place, with a free name.
      method: 'POST', path: '/api/trash/:tid/restore', access: 'session',
      handler: async ({ res, params, body }) => {
        const b = await body(z.object({ asCopy: z.boolean().optional() }));
        if (b.asCopy) {
          const word = makeT(d.lang())('trash.copyWord');
          let r;
          try {
            r = await trash.restoreCopy(params.tid!, (root, rel, kept) => new Files(root, `${d.battutaHome}/trash/files`, forbidden).restoreCopy(rel, kept, word));
          } catch (e) {
            // Its place swapped for a link or in a forbidden place: refused, nothing moved.
            if (e instanceof TrashRefused) { sendJson(res, 409, { error: e.reason }); return; }
            if (e instanceof FilesError) { sendJson(res, e.message === 'exists' ? 409 : e.message === 'not-found' ? 404 : 403, { error: e.message }); return; }
            throw e;
          }
          if (!r) { sendJson(res, 404, { error: 'not-found' }); return; }
          sendJson(res, 200, { id: null, path: r.path });
          return;
        }
        // Its link is let go before the entry leaves the trash: if that write fails, the session is
        // still restored (and said in the log), never lost between the two steps.
        const planned = trash.list().find((x) => x.id === params.tid);
        // A record of Battuta's this version cannot read (written by another one): nothing moves and
        // the entry stays in the trash, never taken out to be lost. An outside session's record is
        // not one of Battuta's: it comes back outside, as it was.
        const outside = (planned?.record as { outside?: unknown } | null | undefined)?.outside === true;
        if (planned?.kind === 'session' && planned.record != null && !outside && !sessions.restorable(planned.record)) {
          sendJson(res, 409, { error: 'record-unreadable' });
          return;
        }
        if (planned?.kind === 'session') {
          await builders.releaseSession(planned.sessionId).catch((err: unknown) => console.error('builder link: the restored session keeps its link:', err));
        }
        let e;
        try { e = await restoreTrash(params.tid!); } catch (err) { sendJson(res, 409, { error: err instanceof TrashRefused ? err.reason : 'exists' }); return; }
        if (!e) { sendJson(res, 404, { error: 'not-found' }); return; }
        // An outside session comes back as it was, outside: its record is not one of Battuta's.
        const id = e.kind === 'session' ? await sessions.restoreRecord(e.record) : null;
        // What was in its box goes back to it. Its scheduled messages do not: deleting cancelled them.
        // Not twice: a session that never left (a move stuck midway) still has it in its box.
        if (id && e.draft && !(drafts.all()[id] ?? '').includes(e.draft)) {
          await drafts.append(id, e.draft);
          hub.publish('drafts', drafts.all());
        }
        if (e.kind === 'session' && !id) await sessions.rememberHandedOut(e.sessionId, (e.record as { handedOut?: unknown } | null)?.handedOut);
        if (e.kind === 'session') { external.invalidate(); if (!id) hub.publish('external-changed', { id: e.sessionId }); }
        sendJson(res, 200, { id });
      },
    },
  ];
}
