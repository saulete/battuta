import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';
import { GeneratedFiles } from '../core/generated.ts';
import { WorktreeOwners } from '../core/worktree-owners.ts';
import { AUTO_MAX, Deliverables, type DeliverableRecord } from '../core/deliverables.ts';
import { DeliverableTracker, type TurnEnded } from '../core/deliverable-tracking.ts';
import { LinkedCopies, TurnTexts } from '../core/linked-copies.ts';
import { Files } from '../system/files.ts';
import { fileTrasher } from './trash-file.ts';
import { showFile } from '../core/show-file.ts';
import { fileInfo, cloudRoots } from '../system/deliverable-files.ts';
import { throughWorktreeDir } from '../shared/worktree-dirs.ts';
import { canonical, isDirectory, realPathNow, withinFolded } from '../system/fsinfo.ts';
import { inside } from '../system/changed-files.ts';
import { DEFAULT_DAYS } from '../system/history.ts';
import { HttpError } from '../server/http.ts';
import type { LinkedAnswer } from '../shared/api.ts';
import type { Paths } from '../system/paths.ts';
import type { Settings } from '../core/prefs.ts';
import type { Modules } from '../core/modules.ts';
import type { EventHub } from '../server/events.ts';
import type { SessionManager } from '../core/sessions.ts';
import type { Trash } from '../core/trash.ts';
import type { Projects } from '../core/projects.ts';
import type { ConnectedFolders } from '../core/connected-folders.ts';
import type { FileHistory } from '../core/history.ts';

export interface RecordsDeps {
  env: Record<string, string | undefined>;
  paths: Paths;
  settings: Settings;
  modules: Modules;
  hub: EventHub;
  forbidden: string[];
  trash: Trash;
  projects: Projects;
  connectedFolders: ConnectedFolders;
  fileHistory: FileHistory;
  multiUser: boolean;
  getSessions: () => SessionManager | null;
  baseFolder: (path: string) => Promise<{ id: string; path: string } | null>;
}

export async function createRecords(d: RecordsDeps) {
  const { env, paths, settings, modules, hub, forbidden, trash, projects, connectedFolders, fileHistory } = d;
  // What each turn changed also goes to Historial, at the end of the same look (no change to the sessions).
  // And to Entregables (moment B): the documents of that session's project that changed.
  let followTurn: ((id: string, files: string[], span: TurnEnded['span']) => void) | null = null;
  const generated = new GeneratedFiles({
    home: paths.battutaHome, publish: (type, data) => hub.publish(type, data), forbidden,
    changed: (id, cwd, files, span) => { void fileHistory.afterTurn(id, cwd, files); followTurn?.(id, files, span); },
  });
  // Whose each worktree is: Battuta's own list, seeded once the sessions are loaded.
  const owners = new WorktreeOwners({ file: join(paths.battutaHome, 'worktree-owners.json') });
  await owners.load();
  // A folder is recorded only when it is not its project's own folder (the main checkout): a worktree
  // holding a Battuta project (a home folder that is a dotfiles worktree) never becomes Battuta's.
  const sameFolder = (a: string, b: string) => canonical(a) === canonical(b);
  const ownWorktree = (cwd: string, projectPath: string) => { if (!sameFolder(cwd, projectPath)) void owners.record(cwd); };
  /** The files of the calls that change files, waiting for their result, by session and call (at most 500). */
  const changing = new Map<string, string[]>();
  /**
   * What is still forbidden inside one folder of Entregables' copies (spec 4): Battuta's data
   * folder is forbidden to the rest; every forbidden root that holds the folder is lifted here (the
   * data folder and, with a tenancy extension, the people's and the server's home), and the folder
   * itself keeps Files inside it.
   */
  const copiesForbidden = (root: string) => forbidden.filter((f) => !(inside(root, f) || withinFolded(root, f)));
  // Entregables (spec 6): what the sessions handed over with show_file. A copy deleted, or past the
  // cap, goes to Battuta's trash with Files' own checks, as «Borrar» in Ficheros.
  let linkedRef: LinkedCopies | null = null;
  const toTrash = fileTrasher({ battutaHome: paths.battutaHome, trash });
  const deliverables = new Deliverables({
    home: paths.battutaHome, publish: (type, data) => hub.publish(type, data),
    toTrash: (abs, root) => toTrash(abs, copiesForbidden(root), root),
    // A whole document: its copies and the record of the removal, one entry, one «Deshacer».
    toTrashAll: async (all, root) => {
      if (!all.length) return null;
      const f = new Files(root, join(paths.battutaHome, 'trash', 'files'), copiesForbidden(root));
      const plans = await Promise.all(all.map((abs) => f.trashPlan(basename(abs), 'remove')));
      const { id } = await trash.keepFile(all[0]!, plans.map((p) => ({ from: join(root, p.path), to: p.trashPath })), async () => {
        for (const p of plans) await f.remove(p.path, p.trashPath);
      }, Date.now(), root);
      return id;
    },
    // Discarded and shown again with the same content: back from the trash. Straight from the
    // trash, not `restoreTrash`: the register itself brings its rows back.
    fromTrash: async (id) => (await trash.restore(id).catch(() => null)) !== null,
    // The ceiling of automatic versions of one person: a server's administrator sets it.
    autoMax: autoMaxOf(env.BATTUTA_DELIVERABLES_AUTO_MAX),
    // A copy a link of the chat uses (`linked`, made right after) never goes to the trash with a row.
    alsoUses: (file) => linkedRef?.uses(file) ?? false,
    // The pieces of a Markdown or HTML copy (spec 6), with show_file's checks; and those a link's copy names.
    assets: { forbidden },
    alsoUsesBundle: (bundle) => linkedRef?.usesBundle(bundle) ?? false,
  });
  await deliverables.load();
  // The files the answers name (spec 6, «Enlaces del chat»): a copy at the end of each turn, apart
  // from Entregables' register; one past its days goes to Battuta's trash, as Entregables' copies.
  const linked = new LinkedCopies({
    home: paths.battutaHome, deliverables, forbidden,
    remove: async (abs) => { await toTrash(abs, copiesForbidden(dirname(abs))); },
  });
  await linked.load();
  linkedRef = linked;
  /** The texts of each session's turn going on, by message: read at its end (`linked.keepTurn`). */
  const turnTexts = new TurnTexts();
  /**
   * A file an answer named, as the chat opens it: where it was when named (else from the session's
   * folders of now, for a chat from before the copies), whether it is there now by show_file's checks,
   * and the copy of the end of that turn, else Entregables' newest copy of that path for that session.
   * Only this person's register and copies; never anything of another session.
   */
  const linkedAnswer = async (q: { sessionId: string; msg: string; ref: string }): Promise<LinkedAnswer> => {
    const s = d.getSessions()?.view(q.sessionId)?.summary;
    const e = linked.find(q);
    const at = e?.path ?? (s ? (isAbsolute(q.ref) ? resolve(q.ref) : resolve(s.cwd, q.ref)) : null);
    const roots = s ? { cwd: s.cwd, projectPath: s.projectPath } : e ? { cwd: e.projectPath, projectPath: e.projectPath } : null;
    const looked = at && roots ? await showFile({ path: at, ...roots, forbidden }) : null;
    const exists = !!looked?.ok;
    // Outside the session's folders, or a place never shown: not «gone», only not this answer's to tell.
    const reason = looked && !looked.ok && (looked.error === 'outside' || looked.error === 'forbidden') ? looked.error : null;
    const copyOf = (file: string, id: string, original: string, projectPath: string): LinkedAnswer['copy'] => {
      const [folder, name] = file.split('/') as [string, string];
      return { id, open: { kind: 'deliverable', id: folder, path: name }, downloadName: basename(original), projectPath };
    };
    let copy: LinkedAnswer['copy'] = null;
    // Shown with a card in the same turn: that card's copy, of this same session, as the card opens it.
    const card = e?.card ? deliverables.marked().find((x) => x.id === e.card && x.sessionId === q.sessionId && x.copy) : undefined;
    const cardAbs = card ? deliverables.copyPath(card) : null;
    if (card?.copy && cardAbs && (await fileInfo(cardAbs))?.regular) {
      return { at, exists, copy: copyOf(card.copy.file, card.id, card.path, card.projectPath), card: true, ...(reason ? { reason } : {}) };
    }
    // The card's copy deleted from Entregables, still in Battuta's trash, and the original gone: what
    // the card says, never «no longer exists».
    if (e?.card && !card && !exists && deliverables.inTrash(e.card, q.sessionId)) return { at, exists: false, copy: null, inTrash: true };
    const mine = e?.copy ? linked.copyPath(e) : null;
    if (e?.copy && mine && (await fileInfo(mine))?.regular) copy = copyOf(e.copy.file, e.id, e.path, e.projectPath);
    if (!copy && at) {
      const r = deliverables.marked().find((x) => x.sessionId === q.sessionId && (x.path === at || x.from === at) && x.copy);
      const abs = r ? deliverables.copyPath(r) : null;
      if (r?.copy && abs && (await fileInfo(abs))?.regular) copy = copyOf(r.copy.file, r.id, r.path, r.projectPath);
    }
    // Nothing known of it and not where the session is: a path written from another project of the
    // person's (`research/notes/x.md` from a session of another project) is that project's file. Only
    // the projects of the person's list; never when the session's own folders have a folder of that
    // name (that one is meant); never a guess between two: found in several, it says where.
    if (!e && !copy && !exists && looked && !looked.ok && looked.error === 'not-found' && !isAbsolute(q.ref) && roots) {
      const [first, ...rest] = q.ref.split('/');
      const ownFolder = !!first && ((await isDirectory(join(roots.cwd, first))) || (await isDirectory(join(roots.projectPath, first))));
      if (first && first !== '.' && first !== '..' && rest.length && !ownFolder) {
        const places: string[] = [];
        for (const p of (await projects.scan()).filter((x) => x.exists && !x.hidden && basename(x.path) === first)) {
          const there = join(p.path, ...rest);
          if ((await showFile({ path: there, cwd: p.path, projectPath: p.path, forbidden })).ok) places.push(there);
        }
        if (places.length === 1) return { at: places[0]!, exists: true, copy: null };
        if (places.length > 1) return { at: null, exists: false, copy: null, reason: 'ambiguous', places };
      }
      // Never seen and found nowhere: «not found», never «no longer there».
      return { at, exists: false, copy: null, reason: 'not-found' };
    }
    return { at, exists, copy, ...(e?.why && !copy ? { why: e.why } : {}), ...(reason ? { reason } : {}) };
  };
  // A register lost or set aside, with the records of its versions on disk: rebuilt from them.
  // Battuta starts meanwhile; it goes first in the deliverables' queue, so no copy kept in the
  // meantime gives its project a second folder.
  void deliverables.recoverIfLost().catch((e: unknown) => console.error('deliverables: could not rebuild the register:', e instanceof Error ? e.message : e));
  // Rows whose index of pieces an earlier version dropped take it back from their records (spec 6).
  void deliverables.recoverBundles().catch((e: unknown) => console.error('deliverables: could not take back the pieces of rows:', e instanceof Error ? e.message : e));
  // A row deleted whose copy left the trash for good goes; half-written copies of a stop go too.
  // A failure here never keeps Battuta from starting: the rows stay as they were, hidden.
  await deliverables.settle((id) => trash.list().some((e) => e.id === id)).catch((e: unknown) => console.error('deliverables settle:', e));
  /**
   * Every «Restaurar» of Battuta's trash (Ajustes › Papelera, «Deshacer», Ficheros): a copy deleted
   * from Entregables brings its rows back with it, whichever way it came back.
   */
  const restoreTrash = async (id: string) => {
    const e = await trash.restore(id);
    // A project's folder back from the trash: the list says it is there again.
    projects.invalidate();
    if (e?.kind === 'file') await deliverables.restored(e.id).catch((err: unknown) => console.error('deliverables restored:', err));
    return e;
  };
  await deliverables.sweep().catch((e: unknown) => console.error('deliverables sweep:', e));
  /**
   * What a copy made without a session asking for it passes first («Actualizar» and every
   * automatic version), right before it, in the queue of copies: its project still one of this
   * person's in Battuta (where the multi-user layer filters), then show_file's checks once more
   * (inside the row's folder or project, links resolved, never .git, Claude's folder or a credential
   * store), only on the very path the row has, and not empty. Throws an HttpError with why.
   */
  const deliverableChecks = async (row: DeliverableRecord) => {
    // A project of the list, or the folder outside every project its session worked in.
    if (!(await d.baseFolder(row.projectPath))) throw new HttpError(409, 'gone');
    const shown = await showFile({ path: row.path, cwd: row.cwd, projectPath: row.projectPath, forbidden });
    if (!shown.ok) throw new HttpError(409, shown.error);
    if (resolve(join(shown.scope === 'session' ? row.cwd : row.projectPath, shown.path)) !== resolve(row.path)) throw new HttpError(409, 'moved');
    // Emptied is not a version.
    if (shown.size === 0) throw new HttpError(409, 'empty');
  };
  // Entregables follows what it keeps: at the end of each turn and when it is opened.
  const tracker = new DeliverableTracker({
    deliverables, on: () => modules.on('deliverables'), days: () => settings.historyDays ?? DEFAULT_DAYS,
    // Never read from a cloud: the usual synced folders, Battuta's connected folders and their cache.
    cloudRoots: () => [
      ...cloudRoots({ platform: process.platform, home: paths.userHome, env }),
      join(paths.battutaHome, 'connected'),
      ...connectedFolders.all().map((c) => c.remote).filter((r) => isAbsolute(r)),
    ],
    multiUser: d.multiUser,
    check: deliverableChecks,
    realPath: realPathNow,
    // A folder a document was shown from that was a git worktree: marked so when shown, or by where it
    // is (under a folder of worktrees: Battuta's, Claude Code's or a plain `.worktrees`).
    isWorktree: (cwd, row) => !!row.wt || throughWorktreeDir(relative(row.projectPath, cwd)),
  });
  followTurn = (id, files, span) => {
    const s = d.getSessions()?.view(id)?.summary;
    if (!s) return;
    // Over the turn's span, not only now: another session of the project at work then (still working,
    // or a turn that ended after this one began) means the change cannot be told by its time.
    const alone = !(d.getSessions()?.list() ?? []).some((o) => o.id !== id && o.projectPath === s.projectPath
      // Busy now at all (its start is known late), or a turn that ended after this one began.
      && (o.busySince !== null || (o.lastTurnAt !== null && o.lastTurnAt >= span[0] - 2000)));
    void tracker.afterTurn({ sessionId: id, projectPath: s.projectPath, changed: files, span, alone }).catch((e: unknown) => console.error('deliverables: after a turn:', e));
  };
  return { generated, owners, sameFolder, ownWorktree, changing, copiesForbidden, deliverables, linked, turnTexts, linkedAnswer, restoreTrash, deliverableChecks, tracker };
}

/** BATTUTA_DELIVERABLES_AUTO_MAX: whole automatic versions, from 1 to a million; anything else is AUTO_MAX. */
function autoMaxOf(v: string | undefined): number {
  const n = Number(v ?? '');
  return v !== undefined && v.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 1_000_000 ? n : AUTO_MAX;
}
