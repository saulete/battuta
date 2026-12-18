import type { IncomingMessage } from 'node:http';
import { resolve } from 'node:path';
import { HttpError } from '../server/http.ts';
import { DashboardList, changeDashboardText, isSheetPath, newDashboardText, sheetChoices } from '../core/dashboards/index.ts';
import { routinesRefreshing, type KeptPage } from '../core/pages/index.ts';
import { showFile } from '../core/show-file.ts';
import { TrashUnsaved } from '../core/trash.ts';
import { SessionError, type SessionManager } from '../core/sessions.ts';
import type { Deliverables, TrayQuery } from '../core/deliverables.ts';
import type { ChangeDashboardInput, DeliverablesView, NewDashboardInput, ProjectView } from '../shared/api.ts';
import { makeT, type Lang } from '../shared/i18n/t.ts';
import { readPlainBytes } from '../system/deliverable-files.ts';
import { MAX_FILE } from '../system/history.ts';
import { FilesError } from '../system/files.ts';
import { inside } from '../system/changed-files.ts';

export interface DashboardsDeps {
  deliverablesView: (q: TrayQuery) => Promise<DeliverablesView>;
  deliverables: Pick<Deliverables, 'marked' | 'copyPath' | 'hideDocument' | 'removeDocument'>;
  /** One file to Battuta's trash as Ficheros sends it (`fileTrasher`): the entry's id, null when nothing moved. */
  toTrash: (abs: string, forbidden: string[], root: string) => Promise<string | null>;
  /** This person's routines, by name and command: those that bring a panel up to date by name. */
  routines: () => readonly { name: string; command?: readonly string[] }[];
  /** This person's kept pages, as `battuta page-refresh` looks for them. */
  pages: () => Promise<KeptPage[]>;
  /** Paneles listed (moment C of following): the panels shown that changed outside a session, kept as new versions. */
  panelsOpened: (ids: readonly string[]) => void;
  projects: { list(): Promise<ProjectView[]> };
  /** A project's files as Ficheros lists them (hidden and git-ignored ones left out). */
  mentionFiles: (folder: string, typed: string) => Promise<string[]>;
  sessions: () => SessionManager;
  forbidden: string[];
  /** A folder whose settings run something is not opened until the person answers (409 `folder-trust`). */
  trustGate: (cwd: string, choice?: 'without') => Promise<void>;
  langFor: (req: IncomingMessage) => Lang;
}

/** Paneles (spec 6): its list, the spreadsheets of a project, «Nuevo panel» and «Borrar el panel». */
export function createDashboards(d: DashboardsDeps) {
  const recordOf = (id: string) => d.deliverables.marked().find((r) => r.id === id);
  const list = new DashboardList({
    // One row per document, its newest showing; no look at the originals (a panel is brought up to date when opened).
    rows: async () => (await d.deliverablesView({ group: true, brief: true })).delivered,
    copy: (row) => {
      const rec = recordOf(row.id);
      const at = rec?.copy ? d.deliverables.copyPath(rec) : null;
      return rec?.copy && at ? { sha256: rec.copy.sha256, read: async () => readPlainBytes(at, MAX_FILE) } : null;
    },
    sourceThere: async (row, file) => {
      const rec = recordOf(row.id);
      return (await showFile({ path: file, cwd: rec?.cwd ?? row.projectPath, projectPath: row.projectPath, forbidden: d.forbidden })).ok;
    },
  });

  /** A panel of this person by the id of its newest showing or of an earlier one. */
  const panelOf = async (id: string) => (await list.list()).find((x) => x.row.id === id || x.row.versions?.some((v) => v.id === id)) ?? null;

  /** A project of this person that is there; null for any other path. */
  const projectAt = async (path: string) => (await d.projects.list()).find((p) => p.path === path && p.exists && !p.hidden) ?? null;

  const sheets = async (path: string): Promise<string[] | null> => {
    const p = await projectAt(path);
    return p ? sheetChoices(await d.mentionFiles(p.path, '')) : null;
  };

  /**
   * «Nuevo panel»: a session in the project itself (no worktree, so the panel outlives none), named
   * by it, its first message the person's words and Battuta's instructions after them.
   */
  const create = async (b: NewDashboardInput, req: IncomingMessage): Promise<string> => {
    const p = await projectAt(b.project);
    if (!p) throw new HttpError(404, 'not-found');
    const file = b.source?.kind === 'sheet' ? b.source.file : undefined;
    if (file !== undefined) {
      const found = await showFile({ path: file, cwd: p.path, projectPath: p.path, forbidden: d.forbidden });
      if (!found.ok || !isSheetPath(found.path)) throw new HttpError(400, 'not-a-sheet');
    }
    await d.trustGate(p.path, b.folderTrust);
    const tr = makeT(d.langFor(req));
    return open(p.path, tr('dashboards.new.name', { project: p.name }), newDashboardText(tr, { ...(b.source ? { source: b.source } : {}), ...(b.want ? { want: b.want } : {}) }).text);
  };

  /**
   * «Cambiar este panel»: a session in the panel's project (no worktree), named by the panel, that
   * finds it with create_page { open } and writes it back as a new version of the same panel.
   */
  const change = async (b: ChangeDashboardInput, req: IncomingMessage): Promise<string> => {
    const item = await panelOf(b.id);
    const p = item ? await projectAt(item.row.projectPath) : null;
    if (!item || !p) throw new HttpError(404, 'not-found');
    await d.trustGate(p.path, b.folderTrust);
    const tr = makeT(d.langFor(req));
    return open(p.path, tr('dashboards.change.name', { title: item.title }), changeDashboardText(tr, { id: item.row.id, title: item.title, ...(b.want ? { want: b.want } : {}) }).text);
  };

  /**
   * «Borrar el panel»: its file to Battuta's trash as «Borrar» in Ficheros sends it, with its checks
   * (inside the folder where it was made, never .git nor a forbidden place), and every version of it
   * hidden on that entry, so restoring it («Deshacer», Ajustes › Papelera, Ficheros) brings the panel
   * back whole. Its file already gone: its copies go to the trash as «Borrar» in Entregables does.
   * What brings it up to date (its `max_age`, a routine's `battuta page-refresh`, the approvals of its
   * sources) is left as it is.
   */
  const remove = async (id: string): Promise<{ trashIds: string[] }> => {
    const item = await panelOf(id);
    if (!item) throw new HttpError(404, 'not-found');
    const row = item.row;
    // The folder that holds its file (where it was made, else its project). The file itself goes,
    // never what it points to: Files looks at a link, not through it, as «Borrar» in Ficheros does.
    const root = [recordOf(row.id)?.cwd, row.projectPath].find((f) => !!f && inside(row.path, f) && resolve(row.path) !== resolve(f)) ?? null;
    try {
      const trashId = root ? await d.toTrash(row.path, d.forbidden, root).catch((e: unknown) => {
        // Already gone: nothing of it to move.
        if (e instanceof FilesError && e.message === 'not-found') return null;
        throw e;
      }) : null;
      if (trashId) {
        // Hidden a moment after its file left: a panel shown again meanwhile stays, and its file comes back with «Deshacer».
        if (!(await d.deliverables.hideDocument(row.id, trashId))) console.error('dashboards: the panel\'s file went to the trash, but its rows were not there to hide');
        return { trashIds: [trashId] };
      }
      const r = await d.deliverables.removeDocument(row.id);
      if (!r) throw new HttpError(404, 'not-found');
      return { trashIds: r.trashIds };
    } catch (e) {
      // Files refused it (a folder on the way swapped for a link, a forbidden place), or the trash could not write its entry: nothing moved.
      if (e instanceof FilesError) throw new HttpError(e.message === 'not-found' ? 404 : 403, e.message);
      if (e instanceof TrashUnsaved) throw new HttpError(507, 'trash-unsaved');
      throw e;
    }
  };

  /** The routines that bring this panel up to date by name; null for a panel that is not this person's. */
  const routines = async (id: string): Promise<string[] | null> => {
    const item = await panelOf(id);
    return item ? routinesRefreshing(await d.pages(), d.routines(), item.row.path) : null;
  };

  /** A session whose first message is the person's words and Battuta's context: the chat paints only theirs. */
  const open = async (cwd: string, name: string, text: string): Promise<string> => {
    const fail = (e: unknown): never => {
      if (e instanceof SessionError) throw new HttpError(e.code === 'stopping' ? 503 : e.code === 'forbidden' ? 400 : 409, e.code);
      throw e;
    };
    const sessions = d.sessions();
    const sid = await sessions.createWaiting({ cwd, permissionMode: 'default', name, battutaContext: true }).catch(fail);
    // An assistant that fails to start: the session opens with the reason in its chat and the message in its box.
    await sessions.sendFirst(sid, text).catch((e: unknown) => {
      if (e instanceof SessionError) fail(e);
      console.error('dashboards: the session did not start:', e);
    });
    return sid;
  };

  /** Paneles opened: its panels, and then, without waiting, what changed on disk among them kept as Entregables does. */
  const opened = async () => {
    const items = await list.list();
    d.panelsOpened(items.map((x) => x.row.id));
    return items;
  };

  return { list: opened, sheets, create, change, remove, routines };
}
