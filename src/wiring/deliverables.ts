import { isAbsolute, join, normalize } from 'node:path';
import { namedRefreshText, refreshNamed, refreshPage, type RefreshResult } from '../core/pages/index.ts';
import type { Access } from '../core/access.ts';
import type { Connectors } from '../core/connectors.ts';
import { pageApprovals, pageConnectors, pageScripts, pageWeb } from './page-sources.ts';
import type { Secrets } from '../system/secrets.ts';
import { keptPagesOf } from './kept-pages.ts';
import { isPagePath } from '../shared/pages/types.ts';
import type { ExportedFiles } from '../core/exported-files.ts';
import { HttpError } from '../server/http.ts';
import { OUTSIDE, tray, type TrayQuery } from '../core/deliverables.ts';
import { fileInfo, readPlainBytes } from '../system/deliverable-files.ts';
import { MAX_FILE } from '../system/history.ts';
import { isFile, realPathNow } from '../system/fsinfo.ts';
import { SessionError, type SessionManager } from '../core/sessions.ts';
import { checkExamples, type Examples } from '../core/ask-examples.ts';
import { projectId } from '../core/projects.ts';
import { panelScopeOf } from './panel-scope.ts';
import { outsideSessions, type ExternalDeps } from '../server/routes/external.ts';
import { TrashStuck } from '../core/trash.ts';
import { terminate } from '../system/process.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { handOffOf } from '../shared/session-name.ts';
import type { EventHub } from '../server/events.ts';
import type { Modules } from '../core/modules.ts';
import type { Routines } from '../core/routines.ts';
import type { createProjects } from './projects.ts';
import type { createRecords } from './records.ts';
import type { createAccess } from './access.ts';
import type { createLibrary } from './library.ts';
import { heldPageCalls, type HeldNow } from '../core/session-limits/index.ts';
import type { HeldLimits } from '../shared/session-limits.ts';

export type DeliverablesDeps =
  Pick<Awaited<ReturnType<typeof createProjects>>, 'projects' | 'history' | 'historyTail' | 'transcriptOf'>
  & Pick<Awaited<ReturnType<typeof createRecords>>, 'deliverables' | 'generated' | 'tracker' | 'deliverableChecks' | 'ownWorktree' | 'restoreTrash'>
  & Pick<Awaited<ReturnType<typeof createAccess>>, 'trash'>
  & Pick<Awaited<ReturnType<typeof createLibrary>>, 'recipes'>
  & {
    sessions: SessionManager;
    routines: Routines;
    modules: Modules;
    hub: EventHub;
    forbidden: string[];
    external: ExternalDeps['external'];
    /** Whether the assistant the outside sessions belong to is on: their routes refuse while it is off. */
    outsideOn: () => boolean;
    baseFolder: (path: string) => Promise<{ id: string; path: string } | null>;
    /** Battuta's language now: read at each request. */
    getLang: () => Lang;
    /** The files Battuta's tools wrote (a page written again stays theirs), and Battuta's home. */
    exportedFiles: ExportedFiles;
    battutaHome: string;
    /** The person's approvals and connectors, for a page's connector sources: opening a page asks nobody. */
    access: Access;
    getConnectors: () => Connectors | null;
    /** The keys the person keeps for a page's web sources, and whether Battuta may reach their private network (Ajustes). */
    secrets: Secrets | null;
    allowPrivate: () => boolean;
    /** A routine script's environment: a page's program runs in it. */
    scriptEnv: () => Promise<Record<string, string | undefined>>;
    /** Hands `battuta page-refresh <panel>` to the routines, which were made before Entregables. */
    setPageRefresh: (f: (q: string) => Promise<{ ok: boolean; text: string }>) => void;
    /** The limits a project holds its pages to (null: none; throws when they cannot be told). */
    heldLimits?: (projectPath: string) => Promise<HeldLimits | null>;
  };

/** Entregables (spec 6): what was handed over, and the documents the changed-files detection found. */
export function createDeliverables(d: DeliverablesDeps) {
  const { projects, history, historyTail, transcriptOf, deliverables, generated, tracker, deliverableChecks, ownWorktree, restoreTrash, trash, recipes } = d;
  const { sessions, routines, modules, hub, forbidden, external, outsideOn, baseFolder, getLang, exportedFiles, battutaHome } = d;
  // Opening a page or a routine asks nobody: no card.
  const pageSources = { connectors: pageConnectors({ connectors: d.getConnectors, caller: 'page' }), web: pageWeb({ secrets: d.secrets, allowPrivate: d.allowPrivate }), scripts: pageScripts({ secrets: d.secrets, env: d.scriptEnv }), approvals: pageApprovals({ access: d.access }) };
  /** When each page's connector sources were last asked, and the refresh of each page under way: one at a time. */
  const asked = new Map<string, number>();
  const refreshing = new Map<string, Promise<RefreshResult | null>>();
  /** The sessions Battuta let go and remembers, for Entregables: their files stay, named so (spec 6). */
  const handedOutSessions = async () => (await Promise.all(sessions.handedOutIds().map(async (id) => {
    const h = sessions.handedOutEntry(id);
    if (!h) return null;
    const projectPath = await projects.projectOf(h.cwd).catch(() => h.cwd);
    return { id, name: h.name, cwd: h.cwd, projectPath, routineId: null, createdAt: h.settings.createdAt ?? h.at, to: handOffOf(h.settings.origin, h.settings.entrypoint) };
  }))).filter((x) => x !== null);
  // Te toca's (`pending`): what is new or set aside, nothing with Entregables off.
  const deliverablesView = async (q: TrayQuery = {}) => tray({
    marked: !q.pending ? deliverables.marked() : modules.on('deliverables') ? deliverables.pending() : [],
    // Te toca's rows are named by the whole register: an original already seen still names its copy.
    ...(q.pending ? { names: deliverables.marked() } : {}),
    sessions: sessions.list().map((s) => ({ id: s.id, name: s.name, cwd: s.cwd, projectPath: s.projectPath, routineId: s.routineId, recipe: s.recipe ?? null, createdAt: s.createdAt })),
    // Taken to the terminal or given back to the IDE: still known by name, where it went as Battuta tells it (spec 5).
    handedOut: await handedOutSessions(),
    generated: (id) => generated.stored(id),
    routines: routines.view().routines,
    // By id from the path, through `find`'s cache: no full scan of the projects on each read.
    projectOf: (path) => baseFolder(path),
    realPath: realPathNow,
    isFile,
    forbidden,
    copyOf: (r) => deliverables.copyOf(r),
    stateOf: (r) => deliverables.stateOf(r),
    // «El original ha cambiado»: metadata only, no link followed, with a time limit.
    fileInfo: (abs) => fileInfo(abs),
    // And of a document's pieces: a picture changed under the same name, its text the same (spec 6).
    piecesChanged: (id) => deliverables.piecesChanged(id),
    discarded: (path, m) => deliverables.isDiscarded(path, m),
    superseded: (path) => deliverables.supersededOf(path),
    apart: (path) => deliverables.isApart(path),
  }, q);
  /**
   * What Entregables' screen and one deliverable opened ask for: the rows, and then, without waiting
   * (moment C), what changed among them kept as automatic versions; the page hears of it.
   */
  const deliverablesOpened = async (q: TrayQuery = {}) => {
    const v = await deliverablesView(q);
    // A brief look (a session's right column) never looks at the originals, so it keeps nothing.
    // A look only (the viewer's refreshes): the changed originals are said, none kept.
    if ((q.group && !q.brief && !q.look) || q.id) void tracker.opened(v.delivered).catch((e: unknown) => console.error('deliverables: on opening:', e));
    return v;
  };
  /** Paneles listed its panels (moment C): what changed among them kept, without waiting; the page hears of it. */
  const panelsOpened = (ids: readonly string[]): void => {
    void tracker.panelsOpened(ids).catch((e: unknown) => console.error('deliverables: on opening Paneles:', e));
  };
  /**
   * «Actualizar» on a row whose original changed: the checks of show_file once more (inside
   * the row's folder or project, links resolved, never .git, Claude's folder or a credential store),
   * and only if they find the very path the row has; then copied as a new shown version.
   */
  const refreshDeliverable = async (id: string) => {
    if (!modules.on('deliverables')) throw new HttpError(409, 'off');
    const rec = deliverables.marked().find((r) => r.id === id);
    if (!rec) return null;
    // Its project still one of this person's in Battuta: a row kept from a project no longer
    // reachable gives its old copy, never what the file holds today.
    if (!(await baseFolder(rec.projectPath))) throw new HttpError(409, 'gone');
    let r: Awaited<ReturnType<typeof deliverables.refresh>>;
    try {
      r = await deliverables.refresh(id, deliverableChecks);
    } catch (e) {
      if (e instanceof HttpError) throw e;
      // The copy itself failed: said by what, never as a crash, and left in Battuta's log.
      console.error('deliverables: refresh:', e);
      const code = (e as NodeJS.ErrnoException).code;
      throw new HttpError(409, code === 'ENOSPC' ? 'disk-full' : (e as Error).message === 'timeout' ? 'timeout' : 'unreadable');
    }
    if (!r) return null;
    if (r.kept === 'stale') throw new HttpError(409, 'stale');
    return { kept: r.kept, id: r.record.id };
  };
  /**
   * A page opened (spec 6, «Páginas»): when its spreadsheet changed since, it is read again and kept
   * as a new version of the same row, through «Actualizar»'s own checks. Only the newest showing of
   * a page of this person's register; null when there is no such row. Kept as an automatic version
   * (changed from outside, not new in Te toca): within Entregables' budgets per document and per
   * person, and expiring with Historial's rule; past a budget, as a shown version, which starts the
   * count again, so the page on screen is never behind its file.
   */
  const refreshPageRow = async (id: string, o: { force?: boolean } = {}): Promise<RefreshResult | null> => {
    if (!modules.on('deliverables')) throw new HttpError(409, 'off');
    const rec = deliverables.marked().find((r) => r.id === id);
    if (!rec || !isPagePath(rec.path)) return null;
    if (deliverables.marked().find((r) => r.path === rec.path) !== rec) return { state: 'fresh' };
    // One refresh of a page at a time: a second tab, or a routine at the same moment, waits for the first.
    const running = refreshing.get(rec.path);
    if (running) return running;
    const p = refreshRec(rec, o).finally(() => refreshing.delete(rec.path));
    refreshing.set(rec.path, p);
    return p;
  };
  /** What is now at a row's path kept as its newest version (refused, the same or past a budget: as «Actualizar» would). */
  const keepNow = async (rowId: string) => {
    const r = await deliverables.capture(rowId, { by: OUTSIDE, check: deliverableChecks });
    if (r.kept === 'budget') await refreshDeliverable(rowId);
  };
  const refreshRec = async (rec0: ReturnType<typeof deliverables.marked>[number], o: { force?: boolean }): Promise<RefreshResult | null> => {
    if (!(await baseFolder(rec0.projectPath))) return { state: 'page-gone' };
    // A page changed outside a session (written by hand, by another program) is kept first, with its
    // checks, so it is brought up to date from what its file holds, never from an older copy.
    await keepNow(rec0.id).catch((e: unknown) => console.error('deliverables: a page changed outside, before its refresh:', e));
    const rec = deliverables.marked().find((r) => r.path === rec0.path) ?? rec0;
    const picked = rec.id !== rec0.id;
    const at = deliverables.copyPath(rec);
    const copy = at ? await readPlainBytes(at, MAX_FILE).catch(() => null) : null;
    if (!copy) return { state: 'page-gone' };
    // Its sources held to its project's limits (spec 6, «Los límites de un proyecto»): a page a held session
    // wrote reads nothing beyond them when it is opened, whoever opens it.
    const limits = async (): Promise<HeldNow> => { try { return (await d.heldLimits?.(rec.projectPath)) ?? null; } catch { return 'unknown'; } };
    const r = await refreshPage({
      forbidden, trashDir: join(battutaHome, 'trash', 'files'), now: Date.now, registry: exportedFiles, ...pageSources, ...heldPageCalls(limits, pageSources), asked, keep: keepNow, lang: getLang,
    }, { id: rec.id, path: rec.path, cwd: rec.cwd, projectPath: rec.projectPath, copy }, o);
    // Its file kept anew: the page on screen is behind it even when no source changed.
    return picked && r.state === 'fresh' ? { ...r, state: 'refreshed' } : r;
  };
  /**
   * `battuta page-refresh <panel>` (a routine of kind script, or the terminal): a page of this person's
   * named by its title, file or id, every source asked now; what to print, in Battuta's language.
   */
  const keptPages = keptPagesOf(deliverables);
  const refreshPageNamed = async (q: string): Promise<{ ok: boolean; text: string }> => {
    const r = modules.on('deliverables')
      ? await refreshNamed({ pages: keptPages, refresh: refreshPageRow }, q)
      : { ok: false as const, error: 'off' as const, q, pages: [] };
    return { ok: r.ok && r.failed.length === 0, text: namedRefreshText(makeT(getLang()), r) };
  };
  d.setPageRefresh(refreshPageNamed);
  /**
   * «Pedir un cambio»: to the session that made it, resumed if it is
   * closed and «al acabar» if it works (a pending question or permission is never answered by it);
   * a new session in its project, with the file and what is asked, when that session is gone.
   */
  const changeDeliverable = async (id: string, what: string) => {
    // Only that row is looked at on disk (the lists themselves are in memory).
    const v = await deliverablesView({ id });
    const row = [...v.delivered, ...v.suggested].find((r) => r.id === id);
    if (!row) throw new HttpError(404, 'not-found');
    const tr = makeT(getLang());
    const asSession = (e: unknown): never => {
      if (e instanceof SessionError) throw new HttpError(e.code === 'not-found' ? 404 : e.code === 'stopping' ? 503 : e.code === 'forbidden' ? 400 : 409, e.code);
      throw e;
    };
    const s = row.sessionId ? sessions.view(row.sessionId)?.summary : undefined;
    if (s) {
      const busy = s.state === 'running' || s.state === 'starting' || s.state === 'requires_action' || s.asks.length > 0;
      // «Al acabar» always: decided before an await, «now» could cut a turn that starts meanwhile; with the session quiet it goes at once.
      await sessions.send(s.id, tr('deliverables.changePrompt', { path: row.path, what }), 'after').catch(asSession);
      return { sessionId: s.id, queued: busy, created: false };
    }
    const by = row.routineName ? tr('deliverables.byRoutine', { name: row.routineName }) : tr('deliverables.bySession');
    const name = tr('deliverables.changeName', { name: row.rel.split('/').pop() ?? row.rel });
    const sessionId = await sessions.create({ cwd: row.projectPath, permissionMode: 'default', name, text: tr('deliverables.changeNewPrompt', { path: row.path, what, by }) }).catch(asSession);
    return { sessionId, queued: false, created: true };
  };

  /**
   * The name each file uploaded to the new-session box had: the Library's examples
   * are checked by it. In memory, the last 1000: one older, or from before a restart, is refused and
   * uploaded again by the page.
   */
  const uploadNames = new Map<string, string>();
  const rememberUpload = (stored: string, name: string) => {
    uploadNames.set(normalize(stored), name.normalize('NFC'));
    for (const k of uploadNames.keys()) { if (uploadNames.size <= 1000) break; uploadNames.delete(k); }
  };
  const originalUpload = (stored: string) => uploadNames.get(normalize(stored));
  /** The uploaded examples of a request (absolute paths in attachments/new), for read_document. */
  const uploadsOf = (paths: string[]) => paths.filter((x) => isAbsolute(x)).map((path) => ({ path, folder: false }));
  /** The examples to imitate (spec 6), as the last paragraph of the request; none, nothing. */
  const examplesText = (tr: ReturnType<typeof makeT>, paths: string[]) => (paths.length ? `\n\n${tr('library.examplesLine')}\n${paths.map((x) => `- ${x}`).join('\n')}` : '');
  /**
   * «Nueva skill» in the Library: like everything that is created, by talking to a session (rule 6),
   * in a project Battuta knows; it answers with propose_skill. A change is asked for in the session's
   * «Automatizar» tab («Pedir un cambio», `/api/library/pieces/:name/change`).
   */
  const askLibrary = async (a: { what: string; projectPath: string; examples?: Examples }) => {
    const p = await projects.find(projectId(a.projectPath));
    if (!p?.exists) throw new HttpError(404, 'not-found');
    const tr = makeT(getLang());
    const checked = await checkExamples(recipes, a.examples, p.path, originalUpload);
    const examples = examplesText(tr, checked);
    const text = tr('library.newPrompt', { what: a.what }) + examples;
    const name = tr('library.newName');
    const sessionId = await sessions.create({ cwd: p.path, permissionMode: 'default', name, text, readable: uploadsOf(checked) }).catch((e: unknown) => {
      if (e instanceof SessionError) throw new HttpError(e.code === 'stopping' ? 503 : e.code === 'forbidden' ? 400 : 409, e.code);
      throw e;
    });
    return { sessionId };
  };

  /** A session error of a recipe's launch, as HTTP (the same codes as POST /api/sessions). */
  const asSessionError = (e: unknown): never => {
    if (e instanceof SessionError) throw new HttpError(e.code === 'stopping' ? 503 : e.code === 'not-found' ? 404 : e.code === 'not-a-repo' || e.code === 'bad-folder' || e.code === 'forbidden' ? 400 : 409, e.code, e.extra);
    throw e;
  };

  /** The folder a panel or a terminal works in, and whether it may change it. */
  const resolveScope = panelScopeOf({
    project: (id) => projects.find(id),
    session: (id) => sessions.view(id)?.summary ?? null,
    outside: (id) => external.one(id),
  });
  // Outside sessions' routes, and the same checks for «Borrar las automáticas».
  const outside = outsideSessions({
    claudeOn: () => outsideOn(),
    external, sessions, hub, history, historyTail, terminate,
    // «Seguir en Battuta»: the worktree it worked in becomes Battuta's.
    onAdopted: async (cwd) => { ownWorktree(cwd, await projects.projectOf(cwd)); },
    transcriptMtime: async (id) => (await transcriptOf(id))?.mtimeMs ?? 0,
    // One Battuta let go is forgotten while in the trash, and remembered again on restore.
    // Its archive goes with it too: restored, it is back in the lists.
    trash: {
      move: async (id, name) => {
        try {
          const e = await trash.moveOutsideSession(id, name, Date.now(), sessions.handedOutEntry(id));
          await sessions.forgetHandedOut(id);
          await sessions.unarchiveOutside(id);
          return e.id;
        } catch (err) {
          if (err instanceof TrashStuck) { await sessions.forgetHandedOut(id); await sessions.unarchiveOutside(id); }
          throw err;
        }
      },
      restore: async (tid) => {
        const e = await restoreTrash(tid);
        if (e) await sessions.rememberHandedOut(e.sessionId, (e.record as { handedOut?: unknown } | null)?.handedOut);
        return e;
      },
    },
  });
  return { deliverablesView, deliverablesOpened, panelsOpened, refreshDeliverable, refreshPageRow, refreshPageNamed, changeDeliverable, rememberUpload, askLibrary, asSessionError, resolveScope, outside };
}
