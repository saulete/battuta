import type { RoutineRecipeRef } from './library.ts';

/**
 * Entregables (spec 6): one file of the tray. Marked: a session handed it over with
 * show_file. Suggested: a document the changed-files detection found among what a session or a routine's run left.
 */
/**
 * Where a delivered content stands for the person: `new` waits in Te toca's «Para ver»;
 * `glimpsed` came while its chat was on screen (out of Te toca, still marked new in Entregables);
 * `later` is in «Para luego». Seen is no state.
 */
export type DeliverableState = 'new' | 'glimpsed' | 'later';
/**
 * A move on that state: `opened` (opened, downloaded or enlarged, anywhere) ends new and glimpsed
 * and leaves «Para luego» alone; `glimpsed` only moves new; `later` sets aside; `done` («Listo»,
 * «Ya está») ends any.
 */
export type DeliverableAction = 'opened' | 'glimpsed' | 'later' | 'done';
/**
 * The rows a move is for: some rows by id; the file a session showed at a path (its card in the
 * chat, which knows no row); or every row a session showed that has a state.
 */
export type DeliverableTarget = { ids: string[] } | { sessionId: string; path: string } | { sessionId: string };
/** A row's state as it was, for Deshacer; null: seen. */
export interface DeliverableBefore { id: string; state: DeliverableState | null }

export interface DeliverableRow {
  /** Marked: its record's id; suggested: made from its path. What «Pedir un cambio» names. */
  id: string;
  marked: boolean;
  /** Absolute path. */
  path: string;
  /** The path inside the folder it was made in (the session's, or the run's), for its short folder. */
  rel: string;
  /**
   * The name it is shown with: the one the session gave it, from Battuta's register, never a name
   * Battuta gave one of its copies (a copy brought back into a project). Absent from a server before it.
   */
  name?: string;
  /** What it is, by its name as the viewer decides it (`file-types.ts`): the row's icon. */
  kind: 'image' | 'pdf' | 'file';
  at: number;
  /** The session's line of what it is (marked only). */
  caption: string | null;
  origin: 'session' | 'routine';
  sessionId: string | null;
  /** The session's name now (also one Battuta let go); null when it is no longer known. */
  sessionName: string | null;
  /** The session was taken to the terminal or given back to the IDE: Battuta cannot write to it. */
  handedOut: 'terminal' | 'ide' | null;
  routineId: string | null; recipe?: RoutineRecipeRef | null;
  routineName: string | null;
  projectPath: string;
  /** The original is still a file there (checked by its metadata, nothing read). */
  exists: boolean;
  /** Battuta kept a copy when it was shown, and it is there (spec 4). */
  kept: boolean;
  /** Shown but not copied, and why: its name looks like a secret, or it is over 50 MB. */
  notKept: 'secret' | 'too-big' | null;
  /**
   * Where it stands for the person: `new` waits in Te toca's «Para ver», `glimpsed` came while
   * its chat was on screen (out of Te toca, still marked new here), `later` is in «Para luego».
   * Null: seen, and always for a suggested file.
   */
  state: DeliverableState | null;
  /**
   * Where «Ver» and «Descargar» read it: the kept copy (`deliverable`: the read-only folder of its
   * project's copies), else the Files panel of its session or of its project. Null: gone or unreachable.
   */
  open: { kind: 'session' | 'project' | 'deliverable'; id: string; path: string } | null;
  /**
   * With a kept copy: where the original is now, when it is still there and in a Files panel of its
   * session or its project (the copy viewer's «Abrir el original»).
   */
  original?: { kind: 'session' | 'project'; id: string; path: string } | null;
  /**
   * A delivered row is one document, its original path: this is its newest showing, and here
   * the earlier ones, newest first (each with its own copy). Absent for one shown once, for a
   * suggested file, and for a document asked by id whose only version is the row itself.
   */
  versions?: DeliverableRow[];
  /** In `versions`: it has the same content as the row it is under, so «Borrar» there takes it too. */
  sameContent?: boolean;
  /**
   * Its original changed since this copy, told by its size and modification time only:
   * «el original ha cambiado». Only on the newest showing of a path, in Entregables or one row asked by id.
   */
  changed?: boolean;
  /** With `changed`: the original is still a regular file, so «Actualizar» can copy it again. */
  canRefresh?: boolean;
  /** Kept by following its file, not shown by a session. */
  auto?: true;
  /**
   * An automatic version: who changed the file. A session of this person (by its name now; `same`
   * when it is the session that showed the version before it), or outside them (by hand, a command
   * elsewhere, another person): never another person's session by name.
   */
  updatedBy?: { kind: 'session'; name: string | null; same: boolean } | { kind: 'outside' };
  /**
   * The name its copy is seen and downloaded with: the first day the document was shown
   * and its clean name, without that date when the name has one.
   */
  downloadName?: string;
  /** Its copy is kept under its content's hash: «Mostrar en el Finder» offers the folder or a download instead. */
  hashed?: true;
  /** In «Superados»: the path of the document that replaces it. */
  supersededBy?: string;
  /**
   * A family by name: the other paths grouped under this row, and their names.
   * «Separar» parts them; «Borrar» takes only this row's path.
   */
  family?: { paths: string[]; names: string[] };
}
/** Delivered rows of Entregables listed at a time, newest first: «Mostrar más» asks for more. */
export const DELIVERED_PAGE = 100;
/** The projects one query of Entregables may ask for at once (`project` repeated); more is a bad query. */
export const DELIVERABLES_PROJECTS_MAX = 50;

export interface DeliverablesView {
  /** After the filters: the page asked for (Entregables, DELIVERED_PAGE at a time), else all. */
  delivered: DeliverableRow[];
  /** How many delivered rows there are after the filters: «Mostrar más» while more are left. */
  deliveredTotal: number;
  /** Filtered by what was asked, then the newest 200. */
  suggested: DeliverableRow[];
  /** The projects of every row before filtering, newest first: the project filter's choices. */
  projects: string[];
  /** Entregables' own screen (`group`): the documents in «Superados» after the filters. */
  supersededTotal?: number;
}

/** Where a kept copy opens: the read-only folder of its project's copies, and its name there (never shown). */
export interface CopyOpen { kind: 'deliverable'; id: string; path: string }
/**
 * A file an answer named (a link, a path), as the chat opens it: where it was when the answer named
 * it (`at`, null when not known), whether it is still there (`exists`), and the copy Battuta kept of it
 * at the end of that turn, else one Entregables keeps of that path for that session (null when none).
 * `why`: why no copy was kept, when it is known. `reason`: whether it is there could not be told,
 * because it is outside the session's folder and its project, or in a place never shown: the page
 * then opens it as it always did (Ficheros' own rules), never «it no longer exists»; or
 * `not-found`: Battuta never saw it and it is nowhere it looked (the session's folders, the project
 * of the person's whose name the path starts with), so it is «not found», never «no longer there»;
 * or `ambiguous`: found in more than one project of the person's with that name, never guessed
 * between them: `places` says where.
 */
/**
 * What a document's copy carries (spec 6): the pieces kept with it (its pictures, a page's style
 * sheets), by the path the document writes, and those that could not be kept, with why.
 */
export interface CopyBundle {
  items: string[];
  missing: { ref: string; type: 'image' | 'style' | null; why: 'outside' | 'forbidden' | 'not-found' | 'type' | 'secret' | 'too-big' | 'too-many' | 'total' | 'space' | 'not-followed' | 'too-long' | 'failed' }[];
  /** The limits the pieces were kept within (as configured), for what the viewer says. */
  limits: { items: number; item: number; total: number };
  /** The copy has an index of pieces that could not be read (not a copy from before pieces). */
  unreadable?: true;
}

export interface LinkedAnswer {
  at: string | null;
  exists: boolean;
  copy: { id: string; open: CopyOpen; downloadName: string; projectPath: string } | null;
  /**
   * The file had a card in the same turn, with its copy: `copy` is that card's copy, and the link
   * opens it as the card does, also while the original is there.
   */
  card?: true;
  /** The card's copy (with `card` before) is in Battuta's trash and the original is gone: said as the card says it. */
  inTrash?: true;
  why?: 'too-big' | 'secret' | 'limit' | 'budget';
  reason?: 'outside' | 'forbidden' | 'not-found' | 'ambiguous';
  places?: string[];
}

/**
 * The copy Battuta kept of the version a chat card shows (GET /api/deliverables/shown): what
 * the card reads, opens and downloads instead of the original.
 */
export interface ShownCopy {
  /** Its record: «Abrir» marks it seen and the viewer finds its document by it. */
  id: string;
  projectPath: string;
  open: CopyOpen;
  /** The name it downloads as: the one the session gave it, with the day it was first shown. */
  downloadName: string;
  /** The copy's size now. */
  size: number;
  /** The original is no longer a file where it was shown (a temporary folder cleaned). */
  originalGone: boolean;
  /**
   * There is something newer: a later version Battuta kept (`copy`, with it in `latest`), or the
   * original changed after this copy (`original`, by its size and modification time only).
   */
  newer: 'copy' | 'original' | null;
  latest?: { id: string; open: CopyOpen; downloadName: string };
}
