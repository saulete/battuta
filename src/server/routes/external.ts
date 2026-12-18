import { z } from 'zod';
import { HttpError, sendJson, type Route } from '../http.ts';
import type { ExternalSessions } from '../../core/external.ts';
import { SessionError, type SessionManager } from '../../core/sessions.ts';
import { deletableState, stoppedState } from '../../core/adopt.ts';
import type { EventHub } from '../events.ts';
import type { ExternalView } from '../../shared/api.ts';
import type { RegistryEntry } from '../../core/conversation-reader.ts';
import type { ChatItem } from '../../shared/chat.ts';
import { applyChat } from '../../shared/chat.ts';
import { chatTail, tailIds } from '../../shared/chat-tail.ts';
import { resumeCommand } from '../../shared/session-name.ts';
import type { EngineEvent } from '../../shared/events.ts';

/** At most this many outside tiles get their lines; each from the last bytes of its transcript only. */
const MAX_OUTSIDE_TAILS = 10;
const OUTSIDE_TAIL_BYTES = 64 * 1024;

const Empty = z.object({}).passthrough();
const AdoptSchema = z.object({ request: z.string().max(80).optional() }).passthrough();
/** How long after the outside process goes Battuta still adopts on its own (else the user asks again). */
const WAIT_MS = 30 * 60_000;

export interface ExternalDeps {
  /** Claude Code turned on for this person: off, an outside session is not taken in. */
  claudeOn?: () => boolean;
  external: ExternalSessions;
  sessions: SessionManager;
  hub: EventHub;
  history: (id: string) => Promise<EngineEvent[]>;
  /** The end of an outside session's transcript, `bytes` at most: what Sesiones' tiles read (issue 189). */
  historyTail?: (id: string, bytes: number) => Promise<EngineEvent[]>;
  transcriptMtime: (id: string) => Promise<number>;
  terminate: (pid: number) => Promise<void>;
  /** The wait between two readings of the registry (the tests make it instant). */
  sleep?: (ms: number) => Promise<void>;
  /** «Borrar…»: an outside session to Battuta's trash, and back; the trash entry's id. */
  trash: { move: (id: string, name: string) => Promise<string>; restore: (tid: string) => Promise<unknown> };
  /** An outside session became Battuta's in this folder: its worktree, if it is one, is Battuta's too. */
  onAdopted?: (cwd: string) => Promise<void>;
}

/**
 * Why one of a batch was not deleted as asked: a process, written a moment ago, being
 * adopted or deleted, the registry not readable, gone already, the trash could not note it down,
 * taken up while it moved or moved only in part (those two are in the Papelera), or another failure.
 */
export type SkipReason = 'live' | 'writing' | 'busy' | 'unknown' | 'gone' | 'unsaved' | 'retaken' | 'stuck' | 'failed';
export interface BatchRemoved { trashed: string[]; skipped: Partial<Record<SkipReason, number>> }

/**
 * Outside sessions (spec 5): list, read-only chat, «Seguir en Battuta», «Borrar…», «Devolver al IDE»
 * and «Llevar a la terminal»; and the delete in bulk of «Automáticas» (`removeMany`), which shares
 * their checks and the sets of what is being adopted or deleted.
 */
export function outsideSessions(d: ExternalDeps): { routes: Route[]; removeMany: (views: ExternalView[]) => Promise<BatchRemoved> } {
  const find = async (id: string): Promise<ExternalView> => {
    const v = await d.external.one(id);
    if (!v) throw new HttpError(404, 'not-found');
    return v;
  };
  /** One whose folder is in a forbidden place is never taken up: nothing of Battuta's runs there. */
  const adoptable = async (id: string): Promise<ExternalView> => {
    const v = await find(id);
    if (v.forbidden) throw new HttpError(400, 'forbidden');
    return v;
  };
  const regOf = async (id: string) => (await d.external.live(true)).find((r) => r.sessionId === id || r.sessionId === '*');
  const stopped = (id: string) => stoppedState({ read: () => regOf(id), transcriptMtime: () => d.transcriptMtime(id), ...(d.sleep ? { sleep: d.sleep } : {}) });
  /** Waits in progress, cancelable from the page; the request id tells which tab asked. */
  const waiting = new Map<string, { cancel: () => void; request: string | undefined }>();
  /** Outside sessions being checked to delete: never adopted meanwhile, never deleted twice. */
  const deleting = new Set<string>();

  const adoptNow = async (v: ExternalView, request: string | undefined) => {
    // Claude Code turned off meanwhile (a wait that began before): never taken in to sleep forever.
    if (d.claudeOn && !d.claudeOn()) throw new HttpError(409, 'assistant-unavailable');
    await d.sessions.adopt({ id: v.id, cwd: v.cwd, name: v.name, entrypoint: v.entrypoint });
    await d.onAdopted?.(v.cwd).catch((e: unknown) => console.error('worktree owners:', e));
    d.external.invalidate();
    d.hub.publish('adopted', { id: v.id, request });
  };

  /** Waits for the outside process to go (and its transcript to be quiet), then adopts. */
  const adoptWhenGone = (v: ExternalView, request: string | undefined) => {
    if (waiting.has(v.id)) return;
    let cancelled = false;
    waiting.set(v.id, { cancel: () => { cancelled = true; }, request });
    const end = Date.now() + WAIT_MS;
    const tick = async () => {
      try {
        if (cancelled) return;
        // Claude Code turned off while it waited: the wait ends, as one that timed out.
        if (d.claudeOn && !d.claudeOn()) { waiting.delete(v.id); d.hub.publish('adopt-timeout', { id: v.id, request }); return; }
        const state = await stopped(v.id);
        // 0: no transcript (deleted meanwhile): nothing to adopt, ever.
        const mtime = await d.transcriptMtime(v.id);
        if (!mtime) { waiting.delete(v.id); return; }
        if (state === 'gone' && !deleting.has(v.id) && Date.now() - mtime >= 5000) {
          waiting.delete(v.id);
          await adoptNow(v, request);
          return;
        }
        if (Date.now() > end) { waiting.delete(v.id); d.hub.publish('adopt-timeout', { id: v.id, request }); return; }
      } catch {
        // a reading failed: try again on the next tick
      }
      setTimeout(() => void tick(), 2000).unref();
    };
    void tick();
  };

  /** Either reading of the registry has a process for `id` (or one it cannot tell, `*`). */
  const regIn = (reg: RegistryEntry[], id: string) => reg.find((r) => r.sessionId === id || r.sessionId === '*');

  /**
   * To the trash, then checked again: a process or «Seguir en Battuta» that took it up
   * meanwhile gets it back (`back`); if it cannot go back, it is in the trash all the same and the
   * answer says so (`retaken`). A move that failed midway with a part kept: `stuck`. The other
   * failures throw, with nothing moved.
   */
  const moveRechecked = async (v: ExternalView): Promise<{ trashId: string; retaken?: 'live' | 'adopting'; stuck?: true } | { back: 'live' | 'adopting' }> => {
    let tid: string;
    try {
      tid = await d.trash.move(v.id, v.name);
    } catch (e) {
      const code = e instanceof Error ? e.message : '';
      if (code === 'forbidden') throw new HttpError(403, 'forbidden');
      if (code === 'not-found') throw new HttpError(404, 'not-found');
      // Its trash entry could not be written down first: nothing moved.
      if (code === 'trash-unsaved') throw new HttpError(507, 'trash-unsaved');
      // Failed midway and part of it could not go back: that part is in the Papelera.
      const kept = (e as { entryId?: unknown }).entryId;
      if (code === 'stuck' && typeof kept === 'string') return { trashId: kept, stuck: true };
      throw e;
    }
    const live = (await regOf(v.id).catch(() => ({ alive: true })))?.alive;
    if (live || d.sessions.owns(v.id) || waiting.has(v.id)) {
      const why = live ? 'live' : 'adopting';
      const back = await d.trash.restore(tid).catch(() => null);
      if (back) return { back: why };
      // In the trash after all: a wait to adopt it would wait for nothing.
      waiting.get(v.id)?.cancel();
      waiting.delete(v.id);
      return { trashId: tid, retaken: why };
    }
    return { trashId: tid };
  };

  /**
   * «Borrar las automáticas» (spec 6): the rules of «Borrar…» for each one, with one
   * pair of registry readings 3 s apart for the whole batch. One that is being adopted or deleted,
   * has a process in either reading, was written in the last 5 s, or whose check fails is left as
   * it is and counted by why; the rest go to the trash, checked again after each move.
   */
  const removeMany = async (views: ExternalView[]): Promise<BatchRemoved> => {
    const out: BatchRemoved = { trashed: [], skipped: {} };
    const skip = (why: SkipReason) => { out.skipped[why] = (out.skipped[why] ?? 0) + 1; };
    const mine: ExternalView[] = [];
    for (const v of views) {
      if (deleting.has(v.id) || waiting.has(v.id) || d.sessions.owns(v.id)) { skip('busy'); continue; }
      deleting.add(v.id);
      mine.push(v);
    }
    const moved: string[] = [];
    try {
      if (!mine.length) return out;
      // One pair of readings for all: the first taken now, the second after the one wait.
      const present = d.external.registryPresent().catch(() => false);
      const readings: Promise<RegistryEntry[]>[] = [];
      const reading = (i: number) => (readings[i] ??= present.then((ok) => { if (!ok) throw new Error('no registry'); return d.external.live(true); }));
      let waited: Promise<void> | null = null;
      const sleep = d.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
      for (const v of mine) {
        let state;
        try {
          let i = 0;
          state = await deletableState({ read: async () => regIn(await reading(i++), v.id), transcriptMtime: () => d.transcriptMtime(v.id), sleep: (ms) => (waited ??= sleep(ms)) });
        } catch {
          skip('unknown');
          continue;
        }
        if (state !== 'ok') { skip(state); continue; }
        if (d.sessions.owns(v.id) || waiting.has(v.id)) { skip('busy'); continue; }
        try {
          const r = await moveRechecked(v);
          if ('back' in r) { skip(r.back === 'live' ? 'live' : 'busy'); continue; }
          moved.push(v.id);
          // In the Papelera, but not as asked: taken up while it moved, or moved only
          // in part. Counted apart, and left out of the batch's Deshacer: the Papelera has them.
          if (r.retaken) { skip('retaken'); continue; }
          if (r.stuck) { skip('stuck'); continue; }
          out.trashed.push(r.trashId);
        } catch (e) {
          skip(e instanceof HttpError && e.message === 'not-found' ? 'gone' : e instanceof HttpError && e.message === 'trash-unsaved' ? 'unsaved' : 'failed');
        }
      }
      return out;
    } finally {
      for (const v of mine) deleting.delete(v.id);
      d.external.invalidate();
      for (const id of moved) d.hub.publish('external-changed', { id });
    }
  };

  const routes: Route[] = [
    {
      method: 'GET', path: '/api/external', access: 'session',
      handler: async ({ res, url }) => {
        const project = url.searchParams.get('project') ?? undefined;
        sendJson(res, 200, await d.external.scan(project ? { projectPath: project } : {}));
      },
    },
    {
      // The last lines of a few live outside sessions, for Sesiones' tiles (issue 189): read from the
      // end of each transcript only, never the whole file, and only for sessions Battuta lists alive.
      method: 'GET', path: '/api/external-tails', access: 'session',
      handler: async ({ res, url }) => {
        const ids = tailIds(url.searchParams.get('ids'), MAX_OUTSIDE_TAILS);
        const alive = new Set((await d.external.live(false)).map((r) => r.sessionId));
        const tails: Record<string, ChatItem[]> = {};
        for (const id of ids) {
          if (!alive.has(id) || !d.historyTail) continue;
          const events = await d.historyTail(id, OUTSIDE_TAIL_BYTES).catch(() => []);
          tails[id] = chatTail(events.reduce<ChatItem[]>((acc, e) => applyChat(acc, e), []));
        }
        sendJson(res, 200, { tails });
      },
    },
    {
      method: 'GET', path: '/api/external/:id', access: 'session',
      handler: async ({ res, params }) => {
        const v = await find(params.id!);
        const items = (await d.history(v.id)).reduce<ChatItem[]>((acc, e) => applyChat(acc, e), []);
        const pending = v.status === 'waiting' ? await d.external.pendingTool(v.id) : null;
        sendJson(res, 200, { view: v, items, waitingToAdopt: waiting.has(v.id), pending });
      },
    },
    {
      method: 'POST', path: '/api/external/:id/adopt', access: 'session',
      handler: async ({ res, params, body }) => {
        const { request } = await body(AdoptSchema);
        // A session taken in while Claude Code is off would sleep and never wake.
        if (d.claudeOn && !d.claudeOn()) throw new HttpError(409, 'assistant-unavailable');
        const v = await adoptable(params.id!);
        if (deleting.has(v.id)) throw new HttpError(409, 'deleting');
        const state = await stopped(v.id);
        // A delete check may have started while this one read the registry: never both.
        if (deleting.has(v.id)) throw new HttpError(409, 'deleting');
        if (state === 'busy') throw new HttpError(409, 'busy');
        // «gone» also needs a quiet transcript: a process that writes without registering still counts.
        if (state === 'gone' && Date.now() - (await d.transcriptMtime(v.id)) >= 5000) {
          await adoptNow(v, request);
          sendJson(res, 200, { result: 'adopted' });
          return;
        }
        adoptWhenGone(v, request);
        sendJson(res, 200, { result: 'close-outside' });
      },
    },
    {
      method: 'POST', path: '/api/external/:id/adopt/cancel', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        waiting.get(params.id!)?.cancel();
        waiting.delete(params.id!);
        sendJson(res, 200, { ok: true });
      },
    },
    {
      // «Pararla desde aquí» (after the page confirms): only a stopped one, and only the very process
      // read a moment ago (same pid, same registration, still idle); then it is adopted.
      method: 'POST', path: '/api/external/:id/stop-and-adopt', access: 'session',
      handler: async ({ res, params, body }) => {
        const { request } = await body(AdoptSchema);
        // As «Seguir en Battuta»: with Claude Code off, nothing stopped nor taken in.
        if (d.claudeOn && !d.claudeOn()) throw new HttpError(409, 'assistant-unavailable');
        const v = await adoptable(params.id!);
        if (deleting.has(v.id)) throw new HttpError(409, 'deleting');
        const before = await regOf(v.id);
        if (!before || before.sessionId !== v.id) { adoptWhenGone(v, request); sendJson(res, 200, { result: 'close-outside' }); return; }
        if ((await stopped(v.id)) !== 'stopped') throw new HttpError(409, 'busy');
        if (deleting.has(v.id)) throw new HttpError(409, 'deleting');
        const now = await regOf(v.id);
        if (!now || now.pid !== before.pid || now.startedAt !== before.startedAt || now.status !== 'idle') throw new HttpError(409, 'busy');
        await d.terminate(now.pid);
        adoptWhenGone(v, request);
        sendJson(res, 200, { result: 'stopping' });
      },
    },
    {
      // «Archivar» (spec 5 and 6.5): an outside one is never closed from here (its
      // process is not Battuta's), so archiving only hides it, as sessions.json notes; new activity
      // in its transcript brings it back.
      method: 'POST', path: '/api/external/:id/archive', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        const v = await find(params.id!);
        const archivedAt = await d.sessions.archiveOutside(v.id, v.projectPath);
        d.external.invalidate();
        d.hub.publish('external-changed', { id: v.id });
        sendJson(res, 200, { archivedAt });
      },
    },
    {
      // Deshacer of «Archivar»: back in the lists at once.
      method: 'POST', path: '/api/external/:id/unarchive', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        const v = await find(params.id!);
        await d.sessions.unarchiveOutside(v.id);
        d.external.invalidate();
        d.hub.publish('external-changed', { id: v.id });
        sendJson(res, 200, { ok: true });
      },
    },
    {
      // «Borrar…» (spec 5): only a stopped one, checked here and now (the page may be
      // stale): no process in two readings of the registry and the transcript quiet. Then it goes
      // to Battuta's trash with its folder. If a process (or an adoption) shows up while it moves,
      // it goes back; if it cannot, the answer says it is in the trash (`retaken`), with Deshacer.
      method: 'POST', path: '/api/external/:id/remove', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        const v = await find(params.id!);
        if (deleting.has(v.id)) throw new HttpError(409, 'busy');
        if (waiting.has(v.id)) throw new HttpError(409, 'adopting');
        deleting.add(v.id);
        let moved = false;
        try {
          let state;
          try {
            // No registry folder is «cannot tell», not «no process» (readRegistry reads it as none).
            if (!(await d.external.registryPresent())) throw new Error('no registry');
            state = await deletableState({ read: () => regOf(v.id), transcriptMtime: () => d.transcriptMtime(v.id), ...(d.sleep ? { sleep: d.sleep } : {}) });
          } catch {
            throw new HttpError(409, 'unknown');
          }
          if (state !== 'ok') throw new HttpError(409, state);
          if (d.sessions.owns(v.id) || waiting.has(v.id)) throw new HttpError(409, 'adopting');
          const r = await moveRechecked(v);
          if ('back' in r) throw new HttpError(409, r.back);
          moved = true;
          sendJson(res, 200, r);
        } finally {
          deleting.delete(v.id);
          d.external.invalidate();
          // Other tabs drop it from their lists (and show it again after Deshacer).
          if (moved) d.hub.publish('external-changed', { id: v.id });
        }
      },
    },
    {
      method: 'POST', path: '/api/sessions/:id/release', access: 'session',
      handler: async ({ res, params, body }) => {
        await body(Empty);
        if (!d.sessions.owns(params.id!)) throw new HttpError(404, 'not-found');
        // Working (a turn, an ask, a background task): nothing is cut, the page says «cuando acabe».
        // Closed, archived or a routine's run: refused too (409 closed).
        await d.sessions.release(params.id!).catch((e: unknown) => { throw e instanceof SessionError && (e.code === 'busy' || e.code === 'closed') ? new HttpError(409, e.code) : e; });
        d.external.invalidate();
        sendJson(res, 200, { command: resumeCommand(params.id!) });
      },
    },
  ];
  return { routes, removeMany };
}

/** The routes alone (the tests and anyone who does not delete in bulk). */
export function externalRoutes(d: ExternalDeps): Route[] {
  return outsideSessions(d).routes;
}
