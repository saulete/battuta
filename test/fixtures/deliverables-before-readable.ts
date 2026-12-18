// The register's code on main before readable version names (commit b5940d1), as it was
// there with its imports pointed at src: a previous Battuta reading what this one writes. Checked
// against the commit in test/deliverables-readable.test.ts. Never edited by hand.
import { createHash, randomUUID } from 'node:crypto';
import { basename, dirname, extname, isAbsolute, join, posix as posixPath, relative, resolve, sep, win32 } from 'node:path';
import { z } from 'zod';
import { appendLinesCapped, listNames, readJson, writeJsonAtomic } from '../../src/system/store.ts';
import { copyAside, COPY_TIMEOUT_MS, discard, DiskProbe, fileExists, moveFile, placeBlob, ProbeHung, readTextOrNull, sizeOf, type Aside, type ProbeFs, type ProbeStuck } from '../../src/system/deliverable-files.ts';
import { MAX_DAYS as MAX_HISTORY_DAYS, MAX_FILE } from '../../src/system/history.ts';
import { FALLBACK_FOLDER, folderNameOf, isFolderName, withSuffix } from '../../src/shared/folder-name.ts';
import { previewOf } from '../../src/system/file-types.ts';
import { isVersionOf, versionKey } from '../../src/shared/version-name.ts';
import { realPathNow } from '../../src/system/fsinfo.ts';
import { FilesError } from '../../src/system/files.ts';
import { forbiddenRoots, inside, underForbidden as underRoots, type ForbiddenRoots } from '../../src/system/changed-files.ts';
import type { DeliverableAction, DeliverableBefore, DeliverableRow, DeliverablesView, DeliverableState as SharedState, DeliverableTarget } from '../../src/shared/api.ts';

/**
 * Entregables (spec 6): the tray of finished work, apart from Ficheros (the whole
 * cupboard). Two sources:
 * - **Marked:** a file a session handed over with Battuta's show_file, kept here with
 *   the session's one line of what it is. A refused show_file marks nothing.
 * - **Suggested:** the documents among what the changed-files detection found: a session's «Ficheros que
 *   escribió» (the part a command made) and a routine run's «lo que dejó». Not kept:
 *   made when the tray is listed. Code is never a deliverable.
 * The tray never creates, renames or deletes a file of a project. What a session shows is copied,
 * when it is shown, into Battuta's data folder, `deliverables/<project>/` (`keep`), so it outlives
 * the original, its worktree and the project folder.
 */

/**
 * Records kept, newest first. Far above what years of heavy use make (a few hundred a month), so no
 * row is dropped in practice: each one points to a copy that Battuta never deletes on its own.
 */
export const DELIVERABLES_MAX = 20_000;
/** Suggested rows listed, newest first. */
export const SUGGESTED_MAX = 200;

const RecordSchema = z.object({
  id: z.string().min(1).max(80),
  /** Absolute, spelt from the folder show_file found it in (the session's or its project's). */
  path: z.string().min(1).max(4096),
  sessionId: z.string().min(1).max(80),
  /** The session's folder and its project when it was shown: «Pedir un cambio» opens there if the session is gone. */
  cwd: z.string().min(1).max(4096),
  projectPath: z.string().min(1).max(4096),
  /** The routine, when the session was one of its runs. */
  routineId: z.string().max(80).optional(),
  at: z.number(),
  caption: z.string().max(300),
  /**
   * The copy kept when it was shown: its path inside `deliverables/` (one project folder and one
   * name, forward slash) and its content's hash. Absent in rows from before copies and for secrets.
   */
  copy: z.object({
    file: z.string().max(400).regex(/^[^/\\.][^/\\]*\/[^/\\.][^/\\]*$/),
    sha256: z.string().regex(/^[0-9a-f]{64}$/),
  }).optional(),
  /** Why it was shown but not copied: its name looks like a secret, or it is over MAX_FILE. */
  notKept: z.enum(['secret', 'too-big']).optional(),
  /**
   * Deleted from Entregables: its copy is in Battuta's trash as that entry. Hidden while it is
   * there; «Restaurar» brings the row back, and once the entry leaves the trash the row goes.
   */
  removed: z.object({
    at: z.number(), trashId: z.string().min(1).max(120),
    /**
     * Removed with its whole document (`removeDocument`): the name of the record of that removal
     * (`.<id>.removed.json`), which went to the trash in the same entry. Its rows come back when it
     * does, whatever happened to their copies (one shared with another document never left).
     */
    doc: z.string().regex(/^\.[0-9a-f-]{36}\.removed\.json$/).optional().catch(undefined),
    /** Hidden because an automatic version expired (step 5): only «Restaurar» brings it back, never a show of the same content. */
    expired: z.literal(true).optional().catch(undefined),
  }).optional(),
  /**
   * Without a copy, its original first found gone for sure at this time (#182): seven days in a row
   * and the row leaves the register. Cleared when the file is back. A version before it drops it,
   * which only starts the wait again.
   */
  goneSince: z.number().optional(),
  /** The last time a pass found it gone. */
  goneSeen: z.number().optional(),
  /** How many passes, on different days, found it gone since `goneSince` (GONE_LOOKS_MIN). */
  goneLooks: z.number().int().min(0).optional(),
  /**
   * The original's modification time when «Actualizar» found its content unchanged (issue 182): «el
   * original ha cambiado» is not said again while it stays at that time. A version before drops it,
   * which at most says it once more.
   */
  checkedMtime: z.number().optional(),
  // Issue 182, step 3. Each of these, of a shape this version does not know, is dropped alone: one
  // odd field never sets the register aside. A version before drops them all (an automatic version
  // then looks shown there, and never expires).
  /** Kept by following its file, not shown by a session: within its budgets (AUTO_*). */
  auto: z.literal(true).optional().catch(undefined),
  /** Who changed it, for an automatic version: a session of this person, or OUTSIDE (by hand, another person). */
  by: z.string().min(1).max(80).optional().catch(undefined),
  /** Its size, for an automatic version's budget. */
  size: z.number().int().min(0).optional().catch(undefined),
  /** The worktree path it was shown at, once the document followed to the main folder (`follow`). */
  from: z.string().min(1).max(4096).optional().catch(undefined),
  /** Shown from a git worktree (its `.git` a file): a document that may follow to the main folder. */
  wt: z.literal(true).optional().catch(undefined),
});
export type DeliverableRecord = z.infer<typeof RecordSchema>;
/** `by` of a change no session of this person made for sure: by hand, a command elsewhere, another person. */
export const OUTSIDE = 'outside';
/** Where a row stands for the person, and the moves on it (#64): `DeliverableState` and the rest. */
export type DeliverableState = SharedState;
export type StateAction = DeliverableAction;
export type StateTarget = DeliverableTarget;
export type StateBefore = DeliverableBefore;
const StateSchema = z.object({ s: z.enum(['new', 'glimpsed', 'later']), at: z.number() });
export const STATE_ACTIONS = ['opened', 'glimpsed', 'later', 'done'] as const satisfies readonly StateAction[];
/**
 * `folders`: each project's folder inside `deliverables/`, by the project's path, chosen once.
 * `states`: where each content stands (#64), by the hash of its copy (one state for every row that
 * shares it) or `row:<id>` for a row without a copy. Apart from the rows, so a version before them
 * reads every row and only forgets the states (all seen).
 */
const StoreSchema = z.object({
  version: z.literal(1),
  items: z.array(RecordSchema),
  folders: z.record(z.string().min(1).max(4096), z.string().min(1).max(80)).optional(),
  // Read entry by entry (`statesOf`): one state a later version or a hand made unknown is dropped
  // alone, never the register.
  states: z.unknown().optional(),
  /**
   * What Te toca's «Descartar» took, by original path (issue 182): those contents are never kept again
   * by following the file, nor new, until it holds another one. Read entry by entry (`discardedOf`).
   */
  discarded: z.unknown().optional(),
  /**
   * Documents another one replaces (issue 182, step 4: show_file's `replaces`), by original path: out
   * of the list and of the following, in «Superados» until «Recuperar» or shown again. Read entry by
   * entry (`supersededFrom`).
   */
  superseded: z.unknown().optional(),
  /** Paths parted from their family by name with «Separar» (issue 182, step 5). Read entry by entry. */
  apart: z.unknown().optional(),
});
type Stored = z.infer<typeof StoreSchema>;
const DiscardedSchema = z.object({ sha256: z.string().regex(/^[0-9a-f]{64}$/), size: z.number().int().min(0), mtimeMs: z.number().optional() });
type Discarded = z.infer<typeof DiscardedSchema>;
/** Who replaced a document (its path) and when. */
const SupersededSchema = z.object({ by: z.string().min(1).max(4096), at: z.number() });
type Superseded = z.infer<typeof SupersededSchema>;
/** Contents remembered as discarded per path: the newest ones. */
const DISCARDED_PER_PATH = 20;

/**
 * The budgets of the automatic versions (issue 182), counted since the newest shown version of a
 * document: past either, the file is no longer kept by following it (the notice and «Actualizar»
 * stay). AUTO_MAX: all the automatic versions one person keeps; a server's administrator sets it
 * (BATTUTA_DELIVERABLES_AUTO_MAX).
 */
export const AUTO_PER_DOC = { count: 50, bytes: 200 * 1024 * 1024 };
export const AUTO_MAX = 5000;
const empty = (): Stored => ({ version: 1, items: [] });

/**
 * When copies began (the change that made them, 13 November 2026): a row without a copy, and not
 * left without one on purpose (`notKept`), from before it was marked before copies existed (#182).
 * Mistaken either way, a row only waits.
 */
export const COPIES_SINCE = Date.UTC(2026, 10, 13, 9, 15, 35);
/** How long a row made since copies stays gone before it leaves the register: as the trash. */
export const GONE_WAIT_MS = 7 * 24 * 60 * 60_000;
/**
 * Added to the seven days, never instead of them: the passes, on different days, that must have found
 * the row gone (a laptop off for the week sees one pass, not a week of them).
 */
export const GONE_LOOKS_MIN = 3;
/** Where the rows the dead-row pass removed are written first, whole, to be brought back by hand. */
export const PRUNED_FILE = 'deliverables-pruned.jsonl';
/** Its cap: past it, its oldest lines go (never those of the pass writing it). */
export const PRUNED_MAX_BYTES = 1024 * 1024;

/** The folder, inside Battuta's data folder, where what the sessions show is copied. */
export const DELIVERABLES_DIR = 'deliverables';
/**
 * What `keep` did with the file: copied now, already kept with that content, or not copied (a
 * secret, or over the file limit of Historial, MAX_FILE).
 */
export type Kept = 'saved' | 'same' | 'secret' | 'too-big';

const pad = (n: number) => String(n).padStart(2, '0');
/** The local date, as the name of a copy starts. */
const dayOf = (at: number) => { const d = new Date(at); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
/** A name that keeps no ASCII letter or digit (only symbols, or another script) is called this. */
const FALLBACK_FILE = 'file';

/**
 * The name of a copy: `AAAA-MM-DD name.ext`, and `AAAA-MM-DD name (n).ext` from the second one on.
 * The name is cleaned as a project folder is (`folderNameOf`: lower case, so two names that only
 * differ by case are one; nothing Windows refuses; no device name; at most 64 characters), and the
 * extension keeps only letters and digits: the same name on Windows, macOS and Linux.
 */
export function copyName(original: string, at: number, n = 1): string {
  const { stem, ext } = cleanName(original);
  return `${dayOf(at)} ${stem}${n > 1 ? ` (${n})` : ''}${ext ? `.${ext}` : ''}`;
}

/** A file's name cleaned as copies have it: its stem as a folder name, its extension letters and digits. */
function cleanName(original: string): { stem: string; ext: string } {
  const ext0 = extname(original);
  const stem0 = ext0 ? original.slice(0, -ext0.length) : original;
  const ext = ext0.slice(1).normalize('NFKD').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 16);
  const slug = folderNameOf(stem0);
  return { stem: !slug || (slug === FALLBACK_FOLDER && !/[a-z0-9]/i.test(stem0)) ? FALLBACK_FILE : slug, ext };
}

/**
 * The name of a version kept from issue 182 on: its content's hash and the extension cleaned as
 * `copyName` cleans it. One file per content in a project's folder; a version before this one keeps
 * the name in the register as it is (a name it does not give), and never sends it to the trash.
 */
export function blobName(original: string, sha256: string): string {
  const { ext } = cleanName(original);
  return `${sha256}${ext ? `.${ext}` : ''}`;
}

/**
 * The name a copy is seen and downloaded with (issue 182): the first day its document was shown and
 * its clean name, without that date when the name already has one.
 */
export function shownName(original: string, firstAt: number): string {
  const { stem, ext } = cleanName(original);
  const dated = /(^|[^0-9])(\d{4}-\d{2}-\d{2}|\d{8})([^0-9]|$)/.test(stem);
  return `${dated ? '' : `${dayOf(firstAt)} `}${stem}${ext ? `.${ext}` : ''}`;
}

/** What `copyName` makes: the date, a clean name, its «(n)» and an extension of letters and digits. */
const COPY_NAME = /^\d{4}-\d{2}-\d{2} [a-z0-9-]+( \(\d+\))?(\.[a-z0-9]{1,16})?$/;
/** What `blobName` makes. */
const BLOB_NAME = /^[0-9a-f]{64}(-\d{1,6})?(\.[a-z0-9]{1,16})?$/;
/** A copy as the register keeps it: one clean project folder and a name `copyName` or `blobName` makes. */
const validCopy = (file: string) => { const [folder, name, ...more] = file.split('/'); return !more.length && !!folder && isFolderName(folder) && !!name && (COPY_NAME.test(name) || BLOB_NAME.test(name)); };
/**
 * Where the record of each version lives (`.records/<project folder>/<sha256>.json`): beside the
 * folders of copies, never inside one, so a copy's viewer and its search never list it.
 */
export const RECORDS_DIR = '.records';
const FichaSchema = z.object({
  version: z.literal(1), sha256: z.string(),
  entries: z.array(z.object({ path: z.string(), projectPath: z.string(), sessionId: z.string(), at: z.number(), shown: z.boolean() }).loose()),
}).loose();
/** Entries kept in one record: the newest. */
const FICHA_MAX = 200;
/** A record on its way to the trash with its expired copy, beside it in the copies' folder (`expireAuto`). */
const recordBeside = (sha256: string) => `.${sha256}.record.json`;
/** Automatic versions expired in one pass at most (`expireAuto`). */
export const EXPIRE_MAX = 500;

/** A temporary copy (`copyAside`): `.<uuid>.partial`. */
const PARTIAL = /^\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.partial$/;

/**
 * What a suggested file has to be, by name: what a person asks
 * for and opens in an office app or the viewer. PDF; office and data documents (Word, Excel,
 * PowerPoint, OpenDocument, RTF, CSV and TSV exports); the viewer's pictures except icons
 * (`file-types.ts`); Markdown that is not a code project's own (README, CHANGELOG…). Bundles
 * (.pages, .key) are folders and never reach here.
 */
const OFFICE = new Set(['.pdf', '.docx', '.doc', '.xlsx', '.xls', '.pptx', '.ppt', '.odt', '.ods', '.odp', '.rtf', '.csv', '.tsv']);
const MARKDOWN = new Set(['.md', '.markdown']);
const PROJECT_DOCS = /^(readme|changelog|changes|history|contributing|license|licence|notice|authors|security|code_of_conduct|claude|agents)$/i;
/**
 * Folders whose files belong to the code (sources, tests, builds, a web app's assets): what a
 * command writes there is part of the program, not a deliverable, whatever its type.
 */
const CODE_DIRS = new Set([
  'src', 'lib', 'app', 'packages', 'test', 'tests', '__tests__', 'spec', 'specs', 'fixtures', '__snapshots__', 'snapshots',
  'node_modules', 'vendor', 'dist', 'build', 'target', 'coverage', 'public', 'static', 'assets',
]);

/** Whether a file left by a session or a run is a document worth suggesting (its path inside that folder). */
export function isDocument(rel: string): boolean {
  const parts = rel.split(/[\\/]+/).filter(Boolean);
  const name = parts.pop() ?? '';
  if (!name || parts.some((p) => p.startsWith('.') || CODE_DIRS.has(p.toLowerCase()))) return false;
  const ext = extname(name).toLowerCase();
  if (OFFICE.has(ext)) return true;
  if (MARKDOWN.has(ext)) return !PROJECT_DOCS.test(name.slice(0, -ext.length));
  return ext !== '.ico' && previewOf(name)?.kind === 'image';
}

const escapes = (r: string) => r === '' || r === '..' || r.startsWith('..' + sep) || isAbsolute(r);
const posix = (r: string) => r.split(sep).join('/');

/** `abs` as a path inside `root` (forward slashes), as spelt; null outside or for an empty root. */
export function insideOf(abs: string, root: string): string | null {
  if (!root) return null;
  const r = relative(resolve(root), resolve(abs));
  return escapes(r) ? null : posix(r);
}

/** What a dead-row pass saw of a row: when it was shown (to know it is still that row) and its file. */
type Seen = { at: number; path: string; v: 'gone' | 'there' | 'unknown' };

type MarkInput = { path: string; sessionId: string; cwd: string; projectPath: string; routineId?: string; caption: string; wt?: boolean };

/** The key of a row's state: its content when it has a copy, else the row itself. */
const stateKey = (r: Pick<DeliverableRecord, 'id' | 'copy'>) => (r.copy ? r.copy.sha256 : `row:${r.id}`);

/** The states as kept, entry by entry: what is not a state of this version is left out. */
function statesOf(raw: unknown): Record<string, z.infer<typeof StateSchema>> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, z.infer<typeof StateSchema>> = {};
  for (const [k, v] of Object.entries(raw)) {
    const ok = StateSchema.safeParse(v);
    if (ok.success && k.length > 0 && k.length <= 120) out[k] = ok.data;
  }
  return out;
}

/** The discarded contents as kept, path by path: what is not of this shape is left out. */
function discardedOf(raw: unknown): Record<string, Discarded[]> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, Discarded[]> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!Array.isArray(v) || !k || k.length > 4096) continue;
    const list = v.flatMap((x) => { const ok = DiscardedSchema.safeParse(x); return ok.success ? [ok.data] : []; }).slice(-DISCARDED_PER_PATH);
    if (list.length) out[k] = list;
  }
  return out;
}

/** The superseded documents as kept, path by path: what is not of this shape is left out. */
function supersededFrom(raw: unknown): Record<string, Superseded> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const out: Record<string, Superseded> = {};
  for (const [k, v] of Object.entries(raw)) {
    const ok = SupersededSchema.safeParse(v);
    if (ok.success && k && k.length <= 4096) out[k] = ok.data;
  }
  return out;
}

/** Where a state goes with a move (#64); null: seen. */
export function moveState(was: DeliverableState | null, action: StateAction): DeliverableState | null {
  switch (action) {
    case 'opened': return was === 'later' ? 'later' : null;
    case 'glimpsed': return was === 'new' ? 'glimpsed' : was;
    // «Lo abro y lo aparto»: whatever it was, also seen already.
    case 'later': return 'later';
    case 'done': return null;
  }
}

export class Deliverables {
  private items: DeliverableRecord[] = [];
  private folders: Record<string, string> = {};
  private states: Record<string, z.infer<typeof StateSchema>> = {};
  /** What Te toca's «Descartar» took, by path (`discarded` in the register). */
  private discarded: Record<string, Discarded[]> = {};
  /** Documents another one replaced, by path (`superseded` in the register). */
  private superseded: Record<string, Superseded> = {};
  /** Paths «Separar» took out of their family (issue 182, step 5): never grouped by name again. */
  private apart = new Set<string>();
  /**
   * The copies `load()` does not use (a name Battuta never gives, a register edited by hand), by row:
   * written back as they were on each save, so a later version's copies are never lost, and their
   * rows never taken for dead.
   */
  private unusedCopies = new Map<string, NonNullable<DeliverableRecord['copy']>>();
  /** A dead-row pass going on: another waits for the next time. */
  private pruning = false;
  /** The disk looks of the dead-row passes still unanswered (`ProbeStuck`), across passes. */
  private readonly stuck: ProbeStuck = { n: 0 };
  private readonly file: string;
  /** `deliverables/` in the data folder given (from `Paths`, so each person has their own). */
  private readonly dir: string;
  /** One copy at a time: a name is looked at and taken with no other copy in between. */
  private queue: Promise<unknown> = Promise.resolve();
  /** `maxFile`: the largest file copied, MAX_FILE (Historial's) unless a test says otherwise. */
  /**
   * `toTrash`: moves a copy into Battuta's trash and says as which entry (null: nothing moved).
   * Without it (a test), the copy is removed. `fromTrash`: puts a trash entry back where it was
   * (false: it could not), for a content discarded and shown again.
   */
  private readonly d: {
    home: string; publish?: (type: string, data: unknown) => void; now?: () => number; newId?: () => string; maxFile?: number;
    copyTimeoutMs?: number; toTrash?: (abs: string, root: string) => Promise<string | null>;
    fromTrash?: (trashId: string) => Promise<boolean>;
    /**
     * Several files of one project's folder into Battuta's trash as one entry (a whole document,
     * `removeDocument`); its id, null when nothing moved. Without it (a test), they are removed.
     */
    toTrashAll?: (abs: string[], root: string) => Promise<string | null>;
    /** The budgets of automatic versions (AUTO_PER_DOC, AUTO_MAX) and the cap of shown rows (tests). */
    autoPerDoc?: { count: number; bytes: number }; autoMax?: number; maxRows?: number;
    /** The dead-row pass's look at the disk, its time limit and its system (tests). */
    probe?: ProbeFs; probeTimeoutMs?: number; platform?: NodeJS.Platform;
    /** How the removed rows are written to PRUNED_FILE (`appendLinesCapped`; tests: a slow one). */
    writeLines?: typeof appendLinesCapped;
  };

  constructor(d: Deliverables['d']) {
    this.d = d;
    this.file = join(d.home, 'deliverables.json');
    this.dir = join(d.home, DELIVERABLES_DIR);
  }

  /**
   * The register is a file of the data folder that can be edited by hand: a project folder that is
   * not a clean name (`folderNameOf`'s: no separator, no `..`, no drive) is forgotten, and a row's
   * copy that is not such a folder and a name `copyName` makes loses its copy (the row stays,
   * pointing to the original). Looked at again on every use.
   */
  async load(): Promise<void> {
    const s = await readJson<Stored>(this.file, StoreSchema, empty);
    this.unusedCopies = new Map();
    this.items = s.items.map(({ copy, ...r }) => {
      if (copy && validCopy(copy.file)) return { ...r, copy };
      if (copy) this.unusedCopies.set(r.id, copy);
      return r;
    });
    this.folders = Object.fromEntries(Object.entries(s.folders ?? {}).filter(([, f]) => isFolderName(f)));
    this.states = statesOf(s.states);
    this.discarded = discardedOf(s.discarded);
    this.superseded = supersededFrom(s.superseded);
    this.apart = new Set(Array.isArray(s.apart) ? s.apart.filter((p): p is string => typeof p === 'string' && !!p && p.length <= 4096) : []);
  }

  /** Where a row's copy is on disk; null for a row without one. */
  copyPath(r: DeliverableRecord): string | null {
    return this.copyOf(r)?.abs ?? null;
  }

  /** A row's copy as the tray opens it: its project folder (the scope), its name and where it is. */
  copyOf(r: DeliverableRecord): KeptCopy | null {
    if (!r.copy || !validCopy(r.copy.file)) return null;
    const [folder, name] = r.copy.file.split('/') as [string, string];
    return { folder, name, abs: join(this.dir, folder, name), root: join(this.dir, folder) };
  }

  /**
   * The folder of one project's copies, for Entregables to read (spec 4): only a folder Battuta
   * chose, by its name as kept; null for any other name, so nothing else of the data folder is
   * reachable through it.
   */
  folderRoot(folder: string): string | null {
    return isFolderName(folder) && Object.values(this.folders).includes(folder) ? join(this.dir, folder) : null;
  }

  /**
   * `folderRoot`, only while it really is that folder of `deliverables/`: one swapped for a link (to
   * the data folder, or with a tenancy to another person's) is null. What the panels and «Borrar»
   * open, looked at each time.
   */
  async folderRootNow(folder: string): Promise<string | null> {
    const root = this.folderRoot(folder);
    if (!root) return null;
    const [real, base] = await Promise.all([realPathNow(root), realPathNow(this.dir)]);
    return real !== null && base !== null && real === join(base, folder) ? root : null;
  }

  /** `deliverables/` itself, for what it takes on disk (Estado). */
  get root(): string { return this.dir; }

  /**
   * A project's folder inside `deliverables/`: chosen the first time from its folder's name, then
   * remembered by its path, so a project renamed in Battuta keeps it, and a second project with the
   * same name gets `name-2` (compared without case, as the Mac and Windows disks do).
   */
  private async folderOf(projectPath: string): Promise<string> {
    const key = resolve(projectPath);
    const known = this.folders[key];
    if (known && isFolderName(known)) return known;
    const slug = folderNameOf(basename(key)) ?? FALLBACK_FOLDER;
    const onDisk = await listNames(this.dir);
    const taken = new Set([...Object.values(this.folders), ...onDisk].map((x) => x.toLowerCase()));
    let folder = slug;
    for (let n = 2; taken.has(folder.toLowerCase()); n++) folder = withSuffix(slug, n);
    this.folders[key] = folder;
    return folder;
  }

  /**
   * A file a session showed with show_file: copied into `deliverables/<project>/` (written aside and
   * renamed into place, before the session is answered) and marked with its copy. The same content
   * already kept under that name in the project is not copied again; another content takes the
   * first free «(n)»: nothing is ever overwritten. A secret, or a file over MAX_FILE, is marked
   * without a copy, with why (`notKept`).
   */
  keep(x: MarkInput): Promise<{ record: DeliverableRecord; kept: Kept }> {
    return this.queued(() => this.keepNow(x));
  }

  /**
   * «Actualizar» on a row whose original changed (issue 182): the original copied again as a new
   * shown version (never expires), with the row's session, routine and line, and not new for Te toca
   * (the person asked for it). Its content unchanged: nothing copied, and the row remembers until what
   * modification time it was checked (`checkedMtime`), so the notice is not given again for it. Null:
   * no such row.
   */
  refresh(id: string, check?: (row: DeliverableRecord) => Promise<void>): Promise<{ record: DeliverableRecord; kept: Kept | 'stale' } | null> {
    return this.queued(async () => {
      const row = this.items.find((r) => r.id === id && !r.removed);
      if (!row) return null;
      // Only the newest showing of its path: one shown again since the list was read is that one now.
      const newest = this.items.find((r) => r.path === row.path && !r.removed);
      if (newest !== row) return { record: row, kept: 'stale' };
      // show_file's checks, here in the queue, right before the copy (`check` throws to refuse).
      await check?.(row);
      const x: MarkInput = { path: row.path, sessionId: row.sessionId, cwd: row.cwd, projectPath: row.projectPath, caption: row.caption, ...(row.wt ? { wt: true } : {}), ...(row.routineId ? { routineId: row.routineId } : {}) };
      return this.keepNow(x, { fresh: false, against: row });
    });
  }

  private async keepNow(x: MarkInput, o: { fresh: boolean; against?: DeliverableRecord } = { fresh: true }): Promise<{ record: DeliverableRecord; kept: Kept }> {
    const path = resolve(x.path);
    const folder = await this.folderOf(x.projectPath);
    const dir = join(this.dir, folder);
    // Read from one descriptor checked first (no link, no FIFO, a regular file within the limit).
    const aside = await copyAside(path, dir, { maxFile: this.d.maxFile ?? MAX_FILE, timeoutMs: this.d.copyTimeoutMs ?? COPY_TIMEOUT_MS });
    if ('refused' in aside) return { record: await this.mark(x, undefined, aside.refused, { fresh: o.fresh }), kept: aside.refused };
    const against = o.against;
    if (against?.copy && against.copy.sha256 === aside.sha256) {
      // Up to date after all (a branch switched back, a file saved unchanged): checked until this time.
      await discard(aside.tmp);
      // Checked by the person: shown from now on, never an automatic version that could expire (issue 182).
      const { auto: _auto, by: _by, size: _size, ...plain } = against;
      const record: DeliverableRecord = { ...plain, checkedMtime: aside.mtimeMs };
      this.items = this.items.map((r) => (r.id === against.id ? record : r));
      await this.save();
      this.d.publish?.('deliverables', { id: record.id });
      return { record, kept: 'same' };
    }
    const stored = await this.storeCopy(aside, folder, { path, projectPath: x.projectPath, sessionId: x.sessionId, shown: true });
    // Shown again: it is no longer what Te toca's «Descartar» took.
    delete this.discarded[path];
    // And no longer superseded: a session shows it again, it is back in the list («Actualizar» is not that).
    if (!against) delete this.superseded[path];
    const record = await this.mark(x, stored.copy, undefined, { fresh: o.fresh, checkedMtime: aside.mtimeMs });
    // «Actualizar» back to an earlier content: that version is the row now, which is news.
    return { record, kept: against ? 'saved' : stored.kept };
  }

  /**
   * A copy read aside, kept in its project's folder (issue 182): a content already kept there by a
   * row that is not in the trash (by hash, under any name, an old dated one too) is that file. The
   * same path shown again with a content Te toca discarded brings that copy back from the trash (#64);
   * nothing else ever does: a document deleted, or a content discarded, never comes back because
   * another file holds the same content. Any other content goes under its hash (`blobName`), or
   * `<sha256>-<n>` while a row in the trash holds that name (its «Deshacer» must find its place free).
   * Then its record. In the queue of copies; the register is saved by the caller, after both.
   */
  private async storeCopy(aside: Aside, folder: string, who: { path: string; projectPath: string; sessionId: string; shown: boolean }): Promise<{ copy: NonNullable<DeliverableRecord['copy']>; kept: 'saved' | 'same' }> {
    const inFolder = (r: DeliverableRecord) => r.copy?.sha256 === aside.sha256 && r.copy.file.startsWith(`${folder}/`);
    const live = async () => {
      for (const r of this.items) if (inFolder(r) && !r.removed && (await fileExists(this.copyPath(r) ?? ''))) return r;
      return null;
    };
    let same = await live();
    // Discarded in Te toca and shown again, by that path, with that content (#64): back from the trash.
    const back = !same && who.shown ? this.items.find((r) => inFolder(r) && r.removed && !r.removed.doc && !r.removed.expired && r.path === who.path) : undefined;
    if (back?.removed) { await this.backFromTrash(back.removed.trashId); same = await live(); }
    let out: { copy: NonNullable<DeliverableRecord['copy']>; kept: 'saved' | 'same' };
    if (same?.copy) {
      await discard(aside.tmp);
      out = { copy: same.copy, kept: 'same' };
    } else {
      const base = blobName(basename(who.path), aside.sha256);
      const held = new Set(this.items.filter((r) => r.copy).map((r) => r.copy!.file));
      let name = base;
      for (let n = 2; held.has(`${folder}/${name}`); n++) name = base.replace(aside.sha256, `${aside.sha256}-${n}`);
      const kept = await placeBlob(aside, join(this.dir, folder), name);
      out = { copy: { file: `${folder}/${name}`, sha256: aside.sha256 }, kept };
    }
    await this.writeRecord(folder, aside.sha256, { ...who, at: (this.d.now ?? Date.now)() });
    return out;
  }

  /**
   * The hidden record beside a version (`.<sha256>.json`): every time it was kept, with its path, its
   * project, the session and whether it was shown, so the register can be rebuilt from the folder.
   * Written aside and renamed, as the register; one that cannot be read starts again. A failure here
   * never refuses the copy: logged.
   */
  private async writeRecord(folder: string, sha256: string, e: { path: string; projectPath: string; sessionId: string; shown: boolean; at: number }): Promise<void> {
    const file = join(this.dir, RECORDS_DIR, folder, `${sha256}.json`);
    try {
      const text = await readTextOrNull(file);
      const before = text === null ? null : (() => { try { return FichaSchema.safeParse(JSON.parse(text)); } catch { return null; } })();
      const entries = before?.success ? before.data.entries : [];
      await writeJsonAtomic(file, { version: 1, sha256, entries: [...entries, e].slice(-FICHA_MAX) });
    } catch (err) {
      console.error('deliverables: could not write the record of a version:', err);
    }
  }

  /**
   * The documents followed (issue 182): each path's newest version that has a copy, not deleted, and
   * shown or changed less than `days` ago; with `projectPath`, only that project's.
   */
  tracked(o: { days: number; projectPath?: string }): DeliverableRecord[] {
    const now = (this.d.now ?? Date.now)();
    const seen = new Set<string>();
    const out: DeliverableRecord[] = [];
    for (const r of this.items) {
      if (r.removed || seen.has(r.path)) continue;
      seen.add(r.path);
      if (!r.copy || (o.projectPath !== undefined && r.projectPath !== o.projectPath)) continue;
      if (now - r.at > o.days * 86_400_000 || this.superseded[r.path]) continue;
      out.push(r);
    }
    return out;
  }

  /** Whether a content of a path was discarded in Te toca: its metadata as copied, or its hash. */
  isDiscarded(path: string, m: { sha256?: string; size?: number; mtimeMs?: number }): boolean {
    return (this.discarded[path] ?? []).some((x) => (m.sha256 !== undefined ? x.sha256 === m.sha256 : x.size === m.size && x.mtimeMs !== undefined && x.mtimeMs === m.mtimeMs));
  }

  /** The automatic versions of a path since its newest shown one: how many, and their bytes. */
  private autoSince(path: string): { count: number; bytes: number } {
    let count = 0;
    let bytes = 0;
    for (const r of this.items) {
      if (r.path !== path || r.removed) continue;
      if (!r.auto) break;
      count++;
      bytes += r.size ?? 0;
    }
    return { count, bytes };
  }

  /**
   * A followed document whose original changed (issue 182), kept as an automatic version: in the
   * queue, still the newest version of its path, within its budgets and the person's ceiling, after
   * show_file's checks (`check` throws to refuse) and those of the copy (no link, no FIFO, a regular
   * file within the limit, no secret). Not kept, with why: what was discarded, emptied, a secret or
   * too big (no row is made for these), past a budget, or no longer the newest. The same content as
   * the newest: only the time it was checked. New for Te toca only when `by` is a session.
   */
  capture(id: string, o: { by?: string; check?: (row: DeliverableRecord) => Promise<void>; quiet?: boolean }): Promise<{ kept: Kept | 'stale' | 'budget' | 'discarded' | 'empty'; record?: DeliverableRecord }> {
    return this.queued(async () => {
      const row = this.items.find((r) => r.id === id && !r.removed);
      if (!row?.copy) return { kept: 'stale' as const };
      if (this.items.find((r) => r.path === row.path && !r.removed) !== row) return { kept: 'stale' as const };
      const per = this.d.autoPerDoc ?? AUTO_PER_DOC;
      const since = this.autoSince(row.path);
      const all = this.items.reduce((n, r) => n + (r.auto && !r.removed ? 1 : 0), 0);
      if (since.count >= per.count || since.bytes >= per.bytes || all >= (this.d.autoMax ?? AUTO_MAX)) return { kept: 'budget' as const };
      await o.check?.(row);
      const folder = await this.folderOf(row.projectPath);
      const aside = await copyAside(row.path, join(this.dir, folder), { maxFile: this.d.maxFile ?? MAX_FILE, timeoutMs: this.d.copyTimeoutMs ?? COPY_TIMEOUT_MS });
      if ('refused' in aside) return { kept: aside.refused };
      const checked = async (record: DeliverableRecord) => {
        this.items = this.items.map((r) => (r.id === record.id ? record : r));
        await this.save();
      };
      if (aside.size === 0) { await discard(aside.tmp); return { kept: 'empty' as const }; }
      if (aside.sha256 === row.copy.sha256) {
        await discard(aside.tmp);
        await checked({ ...row, checkedMtime: aside.mtimeMs });
        return { kept: 'same' as const };
      }
      if (this.isDiscarded(row.path, { sha256: aside.sha256 })) {
        await discard(aside.tmp);
        // Remembered at this time too: not read again while it stays so.
        this.discarded[row.path] = (this.discarded[row.path] ?? []).map((x) => (x.sha256 === aside.sha256 ? { ...x, size: aside.size, mtimeMs: aside.mtimeMs } : x));
        await this.save();
        return { kept: 'discarded' as const };
      }
      if (since.bytes + aside.size > per.bytes) { await discard(aside.tmp); return { kept: 'budget' as const }; }
      const session = o.by && o.by !== OUTSIDE ? o.by : null;
      const stored = await this.storeCopy(aside, folder, { path: row.path, projectPath: row.projectPath, sessionId: session ?? row.sessionId, shown: false });
      const known = this.items.some((r) => r.copy?.sha256 === aside.sha256);
      const record: DeliverableRecord = RecordSchema.parse({
        id: (this.d.newId ?? randomUUID)(), path: row.path, sessionId: session ?? row.sessionId, cwd: row.cwd, projectPath: row.projectPath,
        ...(row.routineId ? { routineId: row.routineId } : {}),
        at: (this.d.now ?? Date.now)(), caption: row.caption, copy: stored.copy, checkedMtime: aside.mtimeMs,
        auto: true, by: session ?? OUTSIDE, size: aside.size, ...(row.wt ? { wt: true } : {}), ...(row.from ? { from: row.from } : {}),
      });
      this.items = [record, ...this.items];
      // New only when a session of the person changed it (issue 182), and a content never seen.
      if (session && !known) this.states[stateKey(record)] = { s: 'new', at: record.at };
      await this.save();
      // Said once at the end of a pass by the one following (`announce`): never a reload per version.
      if (!o.quiet) this.d.publish?.('deliverables', { id: record.id, sessionId: record.sessionId });
      return { kept: stored.kept, record };
    });
  }

  /**
   * A document shown from a worktree, followed to the main folder once merged (issue 182): every row
   * of `id`'s path takes `to`, remembering where it was (`from`), so it joins whatever was shown at
   * `to`. Only while `id` is still the newest version of its path (looked at outside the queue).
   */
  follow(id: string, to: string): Promise<boolean> {
    return this.queued(async () => {
      const row = this.items.find((r) => r.id === id && !r.removed);
      if (!row || this.items.find((r) => r.path === row.path && !r.removed) !== row) return false;
      const was = row.path;
      const target = resolve(to);
      // A live document followed in: what was at the main path is it now, never hidden by an entry of before.
      if (!this.superseded[was]) delete this.superseded[target];
      // Parted from its family, it stays parted at its new path.
      if (this.apart.has(was)) this.apart.add(target);
      this.items = this.items.map((r) => (r.path === was ? { ...r, path: target, from: r.from ?? was } : r));
      if (this.discarded[was]) { this.discarded[target] = [...(this.discarded[target] ?? []), ...this.discarded[was]!].slice(-DISCARDED_PER_PATH); delete this.discarded[was]; }
      for (const [p, s] of Object.entries(this.superseded)) {
        const key = p === was ? target : p;
        const by = s.by === was ? target : s.by;
        if (key !== p) delete this.superseded[p];
        this.superseded[key] = { ...s, by };
      }
      await this.save();
      this.d.publish?.('deliverables', { id });
      return true;
    });
  }

  /** `follow` undone: the rows of `path` that came from a worktree go back to that path. How many. */
  unfollow(path: string): Promise<number> {
    return this.queued(async () => {
      const at = resolve(path);
      let n = 0;
      let back: string | null = null;
      this.items = this.items.map((r) => {
        if (r.path !== at || !r.from) return r;
        n++;
        back ??= r.from;
        const { from, ...rest } = r;
        return { ...rest, path: from };
      });
      // «Superados» goes back with it: its entry, and where another document said it replaced it.
      if (back !== null) {
        const left = this.items.some((r) => r.path === at);
        const entry = this.superseded[at];
        if (entry) { this.superseded[back] = entry; if (!left) delete this.superseded[at]; }
        if (!left) for (const [p, s] of Object.entries(this.superseded)) if (s.by === at) this.superseded[p] = { ...s, by: back };
      }
      if (n) { await this.save(); this.d.publish?.('deliverables', { path: at }); }
      return n;
    });
  }

  /**
   * show_file's `replaces` (issue 182, step 4): the first of `replaces` (the ways the path given can be
   * spelt) that is a document of this person in `projectPath`, not deleted, goes to «Superados»,
   * replaced by `by`. Never a document of another project; never `by` itself.
   */
  supersede(x: { replaces: readonly string[]; by: string; projectPath: string }): Promise<'replaced' | 'not-found' | 'same'> {
    return this.queued(async () => {
      const by = resolve(x.by);
      const wanted = x.replaces.map((p) => resolve(p));
      if (wanted.includes(by)) return 'same';
      // By its path, or by the worktree path it was shown at before it followed to the main folder.
      const ours = (r: DeliverableRecord) => !r.removed && resolve(r.projectPath) === resolve(x.projectPath);
      const hit = wanted.map((p) => this.items.find((r) => ours(r) && (r.path === p || r.from === p))).find((r) => r);
      const path = hit?.path;
      if (!path) return 'not-found';
      if (path === by) return 'same';
      this.superseded[path] = { by, at: (this.d.now ?? Date.now)() };
      await this.save();
      this.d.publish?.('deliverables', { superseded: path });
      return 'replaced';
    });
  }

  /** «Recuperar»: the document of row `id` out of «Superados», back in the list and followed. False: no such row, or not superseded. */
  recover(id: string): Promise<boolean> {
    return this.queued(async () => {
      const row = this.items.find((r) => r.id === id && !r.removed);
      if (!row || !this.superseded[row.path]) return false;
      delete this.superseded[row.path];
      await this.save();
      this.d.publish?.('deliverables', { recovered: row.path });
      return true;
    });
  }

  /** Who replaced the document at `path`, and when; null when it is not superseded. */
  supersededOf(path: string): Superseded | null {
    return this.superseded[path] ?? null;
  }

  /** Whether «Separar» took a path out of its family by name (issue 182, step 5). */
  isApart(path: string): boolean {
    return this.apart.has(path);
  }

  /** «Separar»: these paths are never grouped by name again. The ones it changed, for «Deshacer». */
  separate(paths: readonly string[]): Promise<string[]> {
    return this.queued(async () => {
      const added = [...new Set(paths.map((p) => resolve(p)))].filter((p) => !this.apart.has(p) && this.items.some((r) => r.path === p));
      if (!added.length) return [];
      for (const p of added) this.apart.add(p);
      await this.save();
      this.d.publish?.('deliverables', { apart: added.length });
      return added;
    });
  }

  /** «Deshacer» of «Separar»: those paths may be grouped by name again, exactly as before. */
  join(paths: readonly string[]): Promise<number> {
    return this.queued(async () => {
      const gone = paths.map((p) => resolve(p)).filter((p) => this.apart.delete(p));
      if (!gone.length) return 0;
      await this.save();
      this.d.publish?.('deliverables', { joined: gone.length });
      return gone.length;
    });
  }

  /**
   * Option B (issue 182, step 5): the document of this person in `projectPath`, not deleted nor
   * superseded nor parted with «Separar», shown by `sessionId`, of which `abs` looks like a version
   * by name (`isVersionOf`: never a series of dates); null if none. Only a word to the session.
   */
  versionOf(x: { abs: string; projectPath: string; sessionId: string }): string | null {
    const abs = resolve(x.abs);
    if (this.apart.has(abs)) return null;
    const live = this.items.filter((r) => !r.removed && resolve(r.projectPath) === resolve(x.projectPath));
    // The sessions that showed each document (never an automatic version's: it says who edited it).
    const sessions = new Map<string, Set<string>>();
    for (const r of live) { if (r.auto) continue; const s = sessions.get(r.path) ?? new Set<string>(); s.add(r.sessionId); sessions.set(r.path, s); }
    const mine = versionKey(abs);
    // Another dated file of the same name with other dates: a series, so no word at all.
    const series = mine.dates !== '' && [...sessions.keys()].some((p) => { const k = versionKey(p); return p !== abs && k.key === mine.key && k.dates !== '' && k.dates !== mine.dates; });
    if (series) return null;
    for (const [path, who] of sessions) {
      if (path === abs || this.superseded[path] || this.apart.has(path) || !who.has(x.sessionId)) continue;
      if (isVersionOf(abs, path)) return path;
    }
    return null;
  }

  /**
   * The automatic versions expire (issue 182, step 5), with Historial's rule: older than `days`
   * (clamped as Historial clamps them), never a shown version (one without `auto`), never the newest of
   * its path, never one in the trash, never one whose copy this version does not use; at most `max` in
   * one pass (a clock that jumps ahead expires little at a time), counted among those that can go (a
   * folder that cannot be opened now never starves the rest).
   * - A copy no other row uses (also one in the trash, a shown one, another path's) goes to Battuta's
   *   trash, with its record when no other row of that folder has that content, one entry per folder;
   *   its rows are hidden until «Restaurar» (`removed.expired`).
   * - A copy another row uses never moves, and a copy no longer on disk cannot: those rows leave the
   *   register, written first to PRUNED_FILE.
   * The state of a content in Te toca goes only when no live row uses it.
   */
  expireAuto(o: { days: number; max?: number }): Promise<{ expired: number }> {
    return this.queued(async () => {
      const now = (this.d.now ?? Date.now)();
      // Not a number: nothing expires (never the most eager rule).
      if (!Number.isFinite(o.days)) return { expired: 0 };
      const days = Math.min(MAX_HISTORY_DAYS, Math.max(1, Math.floor(o.days)));
      const newest = new Set<string>();
      const seen = new Set<string>();
      for (const r of this.items) if (!r.removed && !seen.has(r.path)) { seen.add(r.path); newest.add(r.id); }
      const due = this.items.filter((r) => r.auto && !r.removed && !newest.has(r.id) && !this.unusedCopies.has(r.id) && now - r.at > days * 86_400_000);
      if (!due.length) return { expired: 0 };
      // A folder of copies that cannot be opened now (one swapped for a link): its rows wait, apart.
      const roots = new Map<string, string | null>();
      for (const r of due) {
        const folder = r.copy && validCopy(r.copy.file) ? r.copy.file.split('/')[0]! : null;
        if (folder && !roots.has(folder)) roots.set(folder, await this.folderRootNow(folder));
      }
      const can = (r: DeliverableRecord) => !r.copy || !validCopy(r.copy.file) || roots.get(r.copy.file.split('/')[0]!) !== null;
      const old = due.filter(can).slice(0, o.max ?? EXPIRE_MAX);
      if (!old.length) return { expired: 0 };
      const ids = new Set(old.map((r) => r.id));
      const others = (file: string) => this.items.some((r) => !ids.has(r.id) && r.copy?.file === file);
      const there = new Set<string>();
      for (const r of old) if (r.copy && validCopy(r.copy.file) && (await fileExists(join(roots.get(r.copy.file.split('/')[0]!)!, r.copy.file.split('/')[1]!)))) there.add(r.id);
      // Its own copy, on disk: to the trash. Shared, or no longer there: only the row goes.
      const own = old.filter((r) => there.has(r.id) && !others(r.copy!.file));
      const shared = old.filter((r) => !own.includes(r));
      if (shared.length) await this.writePruned(shared, now);
      const removed = new Map<string, NonNullable<DeliverableRecord['removed']>>();
      const gone = new Set<string>();
      const byFolder = new Map<string, DeliverableRecord[]>();
      for (const r of own) { const folder = r.copy!.file.split('/')[0]!; byFolder.set(folder, [...(byFolder.get(folder) ?? []), r]); }
      for (const [folder, rows] of byFolder) {
        const root = roots.get(folder)!;
        const files = [...new Set(rows.map((r) => join(root, r.copy!.file.split('/')[1]!)))];
        // Each record goes with its copy, in the same entry, when no other row of the folder keeps that
        // content: first beside it (`.<sha>.record.json`), so the trash takes it from the copies' own
        // folder; «Restaurar» puts it back (`unhide`), and a stop in between is mended by `sweep`.
        const records: string[] = [];
        const moved: string[] = [];
        for (const sha of new Set(rows.map((r) => r.copy!.sha256))) {
          if (this.items.some((r) => !ids.has(r.id) && r.copy?.sha256 === sha && r.copy.file.startsWith(`${folder}/`))) continue;
          const beside = join(root, recordBeside(sha));
          if (await moveFile(join(this.dir, RECORDS_DIR, folder, `${sha}.json`), beside).then(() => true, () => false)) { records.push(beside); moved.push(sha); }
        }
        const putBack = async () => { for (const sha of moved) await this.putRecordBack(root, folder, sha); };
        let trashId: string | null = null;
        try {
          if (this.d.toTrashAll) trashId = await this.d.toTrashAll([...files, ...records], root);
          else for (const f of [...files, ...records]) await discard(f);
        } catch (e) {
          console.error('deliverables: could not move expired versions to the trash:', e);
          await putBack();
          continue;
        }
        if (this.d.toTrashAll && !trashId) { await putBack(); continue; }
        for (const r of rows) {
          if (trashId) removed.set(r.id, { at: now, trashId, expired: true });
          // No trash to restore from (tests): removed, so the rows go.
          else gone.add(r.id);
        }
      }
      const going = new Set([...shared.map((r) => r.id), ...gone]);
      let expired = 0;
      this.items = this.items.flatMap((r) => {
        if (going.has(r.id)) { expired++; return []; }
        const rm = removed.get(r.id);
        if (rm) { expired++; return [{ ...r, removed: rm }]; }
        return [r];
      });
      // Te toca: a content no live row uses no longer shows (one restored from the trash comes back seen).
      for (const r of old) if (r.copy && !this.items.some((x) => !x.removed && x.copy?.sha256 === r.copy!.sha256)) delete this.states[r.copy.sha256];
      if (!expired) return { expired: 0 };
      await this.save();
      this.d.publish?.('deliverables', { expired });
      console.log(`deliverables: ${expired} automatic version${expired === 1 ? '' : 's'} expired`);
      return { expired };
    });
  }

  /**
   * A record beside its copy (`.<sha>.record.json`) back to its place in `.records/`: merged with one
   * written there meanwhile (the same content kept again after it expired), never overwriting it.
   */
  private async putRecordBack(root: string, folder: string, sha: string): Promise<void> {
    const beside = join(root, recordBeside(sha));
    const home = join(this.dir, RECORDS_DIR, folder, `${sha}.json`);
    try {
      if (!(await fileExists(home))) { await moveFile(beside, home); return; }
      const read = async (f: string) => { const t = await readTextOrNull(f); try { const p = t === null ? null : FichaSchema.safeParse(JSON.parse(t)); return p?.success ? p.data.entries : []; } catch { return []; } };
      const entries = [...(await read(beside)), ...(await read(home))].sort((a, b) => a.at - b.at).slice(-FICHA_MAX);
      await writeJsonAtomic(home, { version: 1, sha256: sha, entries });
      await discard(beside);
    } catch (e) {
      console.error('deliverables: could not put a record back:', e);
    }
  }

  /**
   * A trash entry put back (`fromTrash`) and, once its copy is there again, the rows it hid shown.
   * Decided by the copy being there, not by the answer: a «Restaurar» that got there first (its word
   * to the register still on its way) leaves the copy in place, and that copy is used, never a «(2)».
   */
  private async backFromTrash(trashId: string): Promise<void> {
    await this.d.fromTrash?.(trashId).catch(() => false);
    const row = this.items.find((r) => r.removed?.trashId === trashId);
    const copy = row ? this.copyPath(row) : null;
    if (!copy || !(await fileExists(copy))) return;
    await this.unhide(trashId);
  }

  /** Newest first, without the deleted ones (their copy is in the trash). */
  marked(): readonly DeliverableRecord[] {
    return this.items.filter((r) => !r.removed);
  }

  /** Where a row stands (#64); null: seen. */
  stateOf(r: Pick<DeliverableRecord, 'id' | 'copy'>): DeliverableState | null {
    return this.states[stateKey(r)]?.s ?? null;
  }

  /**
   * What Te toca shows (#64): what is new and what was set aside, newest first, once per content
   * (the row of the session that showed it last).
   */
  pending(): DeliverableRecord[] {
    const taken = new Set<string>();
    return this.marked().filter((r) => {
      const k = stateKey(r);
      const s = this.states[k]?.s;
      // A superseded document waits in «Superados», not in Te toca.
      if ((s !== 'new' && s !== 'later') || taken.has(k) || this.superseded[r.path]) return false;
      taken.add(k);
      return true;
    });
  }

  /**
   * A move on the state of some rows (`StateTarget`): by id; a file a session showed, by its path;
   * or a whole session, which is its card in «Para ver» (its «Listo» or «Para luego»), so only what
   * is new, never what was set aside or seen in the chat. One state per content, so it is for every
   * row that shares it. Returns what each was, for Deshacer; null when none of the rows asked for is
   * there (a whole session with nothing new is an empty list).
   */
  act(target: StateTarget, action: StateAction): Promise<StateBefore[] | null> {
    return this.queued(async () => {
      const path = 'path' in target ? resolve(target.path) : null;
      const rows = this.marked().filter('ids' in target ? (r) => target.ids.includes(r.id)
        : path !== null ? (r) => r.sessionId === target.sessionId && r.path === path
          : (r) => r.sessionId === target.sessionId && this.states[stateKey(r)]?.s === 'new');
      if (('ids' in target || path !== null) && !rows.length) return null;
      const before: StateBefore[] = [];
      const keys = new Set<string>();
      let changed = false;
      for (const r of rows) {
        const k = stateKey(r);
        if (keys.has(k)) continue;
        keys.add(k);
        const was = this.states[k]?.s ?? null;
        before.push({ id: r.id, state: was });
        const next = moveState(was, action);
        if (next === was) continue;
        changed = true;
        if (next) this.states[k] = { s: next, at: (this.d.now ?? Date.now)() };
        else delete this.states[k];
      }
      if (changed) {
        await this.save();
        this.d.publish?.('deliverables', { state: action });
      }
      return before;
    });
  }

  /** Deshacer: each row's content back to the state it had. */
  restoreStates(items: StateBefore[]): Promise<void> {
    return this.queued(async () => {
      const byId = new Map(this.marked().map((r) => [r.id, r]));
      let changed = false;
      for (const { id, state } of items) {
        const r = byId.get(id);
        if (!r) continue;
        const k = stateKey(r);
        if ((this.states[k]?.s ?? null) === state) continue;
        changed = true;
        if (state) this.states[k] = { s: state, at: (this.d.now ?? Date.now)() };
        else delete this.states[k];
      }
      if (!changed) return;
      await this.save();
      this.d.publish?.('deliverables', { state: 'restored' });
    });
  }

  /** One at a time with the copies: a name is never taken and deleted at once. */
  private queued<T>(f: () => Promise<T>): Promise<T> {
    const run = this.queue.then(f);
    this.queue = run.catch(() => undefined);
    return run;
  }

  /** Saved with the states of the contents some row still has: the rest are not kept. */
  private save(): Promise<void> {
    // A copy kept unused keeps its content's state too: a later version still knows it.
    const used = new Set(this.items.flatMap((r) => { const u = r.copy ? undefined : this.unusedCopies.get(r.id); return u ? [stateKey(r), u.sha256] : [stateKey(r)]; }));
    this.states = Object.fromEntries(Object.entries(this.states).filter(([k]) => used.has(k)));
    const items = this.items.map((r) => { const unused = r.copy ? undefined : this.unusedCopies.get(r.id); return unused ? { ...r, copy: unused } : r; });
    // What was discarded is remembered only for a path still in the register.
    const paths = new Set(this.items.map((r) => r.path));
    this.discarded = Object.fromEntries(Object.entries(this.discarded).filter(([p, l]) => paths.has(p) && l.length));
    this.superseded = Object.fromEntries(Object.entries(this.superseded).filter(([p]) => paths.has(p)));
    for (const p of this.apart) if (!paths.has(p)) this.apart.delete(p);
    return writeJsonAtomic(this.file, {
      version: 1, items, folders: this.folders, states: this.states,
      ...(Object.keys(this.discarded).length ? { discarded: this.discarded } : {}),
      ...(Object.keys(this.superseded).length ? { superseded: this.superseded } : {}),
      ...(this.apart.size ? { apart: [...this.apart] } : {}),
    } satisfies Stored);
  }

  /**
   * A copy into Battuta's trash (`toTrash`), or removed when there is none; the entry's id. Only
   * from its folder as it really is: one swapped for a link is refused ('forbidden').
   */
  private async trashCopy(file: string): Promise<string | null> {
    const [folder, name] = file.split('/') as [string, string];
    const root = await this.folderRootNow(folder);
    if (!root) throw new FilesError('forbidden');
    const abs = join(root, name);
    if (this.d.toTrash) return this.d.toTrash(abs, root);
    await discard(abs);
    return null;
  }

  /**
   * «Borrar» in Entregables (spec 6): a row with a copy sends the copy to Battuta's trash, and every
   * row that uses that copy is hidden until it is restored; a row without a copy (a secret, one from
   * before copies) only leaves the tray. The original is never touched. Null: no such row.
   */
  remove(id: string): Promise<{ trashId: string | null; trashIds: string[] } | null> {
    return this.queued(async () => {
      const row = this.items.find((r) => r.id === id && !r.removed);
      if (!row) return null;
      // One content, one decision (#64): every copy of it goes, also under another name or in
      // another project, the row's own first (a refusal there refuses it all).
      const sha = row.copy?.sha256;
      const files = sha ? [...new Set([row, ...this.items].filter((r) => !r.removed && r.copy?.sha256 === sha).map((r) => r.copy!.file))] : [];
      // Te toca's «Descartar» (issue 182): that content is not kept again by following its file.
      const size = row.copy ? await sizeOf(this.copyPath(row) ?? '') : null;
      const trashed = new Map<string, string>();
      const failed = new Set<string>();
      for (const file of files) {
        if (!(await fileExists(join(this.dir, ...file.split('/'))))) continue;
        try {
          const trashId = await this.trashCopy(file);
          if (trashId) trashed.set(file, trashId);
        } catch (e) {
          if (file === row.copy?.file) throw e;
          // Another copy refused (a link put in its place): its rows stay as they are.
          failed.add(file);
        }
      }
      // Discarded is decided: restored, or shown again, it comes back seen.
      delete this.states[stateKey(row)];
      const at = (this.d.now ?? Date.now)();
      this.items = this.items.flatMap((r) => {
        if (r.removed) return [r];
        if (r === row && !row.copy) return [];
        if (!sha || r.copy?.sha256 !== sha || failed.has(r.copy.file)) return [r];
        const trashId = trashed.get(r.copy.file);
        // In the trash: hidden until it is restored. No copy, or no trash to restore it from: the row goes.
        return trashId ? [{ ...r, removed: { at, trashId } }] : [];
      });
      if (sha && size !== null) {
        for (const p of new Set(this.items.filter((r) => r.copy?.sha256 === sha).map((r) => r.path).concat(row.path))) {
          const mtimeMs = this.items.find((r) => r.path === p && r.copy?.sha256 === sha)?.checkedMtime;
          this.discarded[p] = [...(this.discarded[p] ?? []).filter((x) => x.sha256 !== sha), { sha256: sha, size, ...(mtimeMs !== undefined ? { mtimeMs } : {}) }].slice(-DISCARDED_PER_PATH);
        }
      }
      await this.save();
      this.d.publish?.('deliverables', { id });
      const trashIds = [...trashed.values()];
      return { trashId: trashed.get(row.copy?.file ?? '') ?? trashIds[0] ?? null, trashIds };
    });
  }

  /**
   * «Borrar» in Entregables takes the whole document (issue 182): every version of `id`'s path. Its
   * copies that no other row uses go to Battuta's trash in one entry per project folder, with a record
   * of the removal (`.<id>.removed.json`, the rows as they were), so there is always an entry and a
   * «Deshacer», even when another document still uses every copy; those copies stay. Its rows are
   * hidden until it is restored, and the states of its contents go. Not followed any more. Null: no
   * such row.
   */
  removeDocument(id: string): Promise<{ trashId: string | null; trashIds: string[] } | null> {
    return this.queued(async () => {
      const row = this.items.find((r) => r.id === id && !r.removed);
      if (!row) return null;
      const doc = this.items.filter((r) => r.path === row.path && !r.removed);
      const ids = new Set(doc.map((r) => r.id));
      // Also by a row in the trash: its «Deshacer» needs the copy where it was.
      const usedElsewhere = new Set(this.items.filter((r) => !ids.has(r.id) && r.copy).map((r) => r.copy!.file));
      const at = (this.d.now ?? Date.now)();
      // By project folder: one entry each (a document is one project's in practice).
      const byFolder = new Map<string, DeliverableRecord[]>();
      for (const r of doc) {
        const folder = r.copy && validCopy(r.copy.file) ? r.copy.file.split('/')[0]! : (this.folders[resolve(r.projectPath)] ?? null);
        const key = folder ?? '';
        byFolder.set(key, [...(byFolder.get(key) ?? []), r]);
      }
      const removed = new Map<string, NonNullable<DeliverableRecord['removed']>>();
      const trashIds: string[] = [];
      for (const [folder, rows] of byFolder) {
        const root = folder ? await this.folderRootNow(folder) : null;
        if (!root) continue;
        const files = [...new Set(rows.flatMap((r) => (r.copy && !usedElsewhere.has(r.copy.file) ? [r.copy.file.split('/')[1]!] : [])))];
        const there: string[] = [];
        for (const f of files) if (await fileExists(join(root, f))) there.push(join(root, f));
        const doc = `.${randomUUID()}.removed.json`;
        await writeJsonAtomic(join(root, doc), { version: 1, at, path: row.path, rows });
        const all = [...there, join(root, doc)];
        let trashId: string | null = null;
        try {
          if (this.d.toTrashAll) trashId = await this.d.toTrashAll(all, root);
          else for (const f of all) await discard(f);
        } catch (e) {
          // Refused (a link put in a copy's place): nothing moved, and no record left behind.
          await discard(join(root, doc)).catch(() => undefined);
          throw e;
        }
        if (!trashId) { await discard(join(root, doc)).catch(() => undefined); continue; }
        trashIds.push(trashId);
        for (const r of rows) removed.set(r.id, { at, trashId, doc });
      }
      for (const r of doc) if (r.copy && !usedElsewhere.has(r.copy.file)) delete this.states[stateKey(r)];
      delete this.states[stateKey(row)];
      // In the trash: hidden until restored. Without an entry (no trash, a folder that is not Battuta's): gone.
      this.items = this.items.flatMap((r) => {
        if (!ids.has(r.id)) return [r];
        const rm = removed.get(r.id);
        return rm ? [{ ...r, removed: rm }] : [];
      });
      delete this.discarded[row.path];
      // What it replaced comes back to the list: nothing replaces it any more.
      for (const [p, s] of Object.entries(this.superseded)) if (s.by === row.path) delete this.superseded[p];
      await this.save();
      this.d.publish?.('deliverables', { id });
      return { trashId: trashIds[0] ?? null, trashIds };
    });
  }

  /**
   * The rows `trashId` hid shown again; a whole document's record of its removal, back in its folder
   * with them, goes; what was discarded of those contents is no longer.
   */
  private async unhide(trashId: string): Promise<boolean> {
    const rows = this.items.filter((r) => r.removed?.trashId === trashId);
    if (!rows.length) return false;
    for (const r of rows) {
      const folder = r.copy && validCopy(r.copy.file) ? r.copy.file.split('/')[0]! : this.folders[resolve(r.projectPath)];
      const root = folder ? await this.folderRootNow(folder) : null;
      if (r.removed?.doc && root) await discard(join(root, r.removed.doc)).catch(() => undefined);
      // An expired version's record, back with its copy: to its place beside the folders of copies.
      if (r.copy && root && folder && (await fileExists(join(root, recordBeside(r.copy.sha256))))) await this.putRecordBack(root, folder, r.copy.sha256);
      if (r.copy && this.discarded[r.path]) this.discarded[r.path] = this.discarded[r.path]!.filter((x) => x.sha256 !== r.copy!.sha256);
    }
    // Back from the trash; an expired automatic version brought back by the person is kept for good:
    // shown from now on, so the next pass does not expire it again.
    this.items = this.items.map(({ removed, ...r }) => {
      if (!removed || removed.trashId !== trashId) return removed ? { ...r, removed } : r;
      if (!removed.expired) return r;
      const { auto: _auto, by: _by, size: _size, ...shown } = r;
      return shown;
    });
    return true;
  }

  /** The trash entry `trashId` was restored: the rows it hid come back. */
  restored(trashId: string): Promise<void> {
    return this.queued(async () => {
      if (!(await this.unhide(trashId))) return;
      await this.save();
      this.d.publish?.('deliverables', { id: trashId });
    });
  }

  /**
   * At start: a deleted row whose trash entry is gone comes back if its copy is in its folder again
   * (restored some way that did not say so), and goes for good if not (purged after its days).
   */
  settle(inTrash: (trashId: string) => boolean): Promise<void> {
    return this.queued(async () => {
      let changed = false;
      const next: DeliverableRecord[] = [];
      // The records of whole documents back in their folders: removed once every row was looked at.
      const records = new Set<string>();
      for (const r of this.items) {
        // A copy this version does not use cannot be looked for: the row stays as it is.
        if (!r.removed || inTrash(r.removed.trashId) || this.unusedCopies.has(r.id)) { next.push(r); continue; }
        changed = true;
        const copy = this.copyOf(r);
        // A whole document: back only with the record of its removal (its copies may never have left).
        const folder = copy?.folder ?? this.folders[resolve(r.projectPath)];
        const root = folder ? await this.folderRootNow(folder) : null;
        const back = r.removed.doc
          ? !!root && (await fileExists(join(root, r.removed.doc)))
          : copy && (await this.folderRootNow(copy.folder)) && (await fileExists(copy.abs));
        if (back && r.removed.doc && root) records.add(join(root, r.removed.doc));
        // Back without a word to the register: an expired version restored is kept for good, as in `unhide`.
        if (back) { const { removed: was, ...row } = r; if (was.expired) { const { auto: _a, by: _b, size: _s, ...shown } = row; next.push(shown); } else next.push(row); }
      }
      if (!changed) return;
      this.items = next;
      await this.save();
      for (const f of records) await discard(f).catch(() => undefined);
    });
  }

  /**
   * At start: the temporaries of copies cut short by a stop (`.<uuid>.partial`, spec 4) are
   * removed; nothing else in the folders of copies is touched.
   */
  sweep(): Promise<void> {
    return this.queued(async () => {
      for (const folder of await listNames(this.dir)) {
        if (!isFolderName(folder)) continue;
        for (const name of await listNames(join(this.dir, folder))) {
          if (PARTIAL.test(name)) await discard(join(this.dir, folder, name)).catch(() => undefined);
          // A record that came back from the trash beside its copy without a word to the register: to its place.
          const rec = /^\.([0-9a-f]{64})\.record\.json$/.exec(name);
          if (rec) await this.putRecordBack(join(this.dir, folder), folder, rec[1]!);
        }
      }
    });
  }

  /** A row the dead-row rule may look at: no copy (also none kept unused) and not in the trash. */
  private mayBeDead(r: DeliverableRecord): boolean {
    return !r.copy && !r.removed && !this.unusedCopies.has(r.id);
  }

  /**
   * Dead rows leave the register (#182), only records, never a file. A row goes when it has no copy
   * and is not in the trash, its project's folder is there, can be read and is not empty, and its
   * file is gone for sure (`DiskProbe.gone`); a row from before copies at once, any other after
   * seven days gone in a row (`goneSince`). The disk is looked at outside the queue of copies (a
   * look that hangs never holds a show_file); inside it, a row changes only if it is still the one
   * looked at (same `at`, still without a copy). The rows removed are written first to
   * `PRUNED_FILE`; if that fails, none goes. In the background after start and every 24 hours.
   */
  async pruneDead(): Promise<{ removed: number; waiting: number; abandoned: boolean }> {
    if (this.pruning) return { removed: 0, waiting: 0, abandoned: false };
    this.pruning = true;
    try {
      const probe = new DiskProbe({ fs: this.d.probe, timeoutMs: this.d.probeTimeoutMs, platform: this.d.platform, stuck: this.stuck });
      const absolute = (this.d.platform ?? process.platform) === 'win32' ? win32.isAbsolute : posixPath.isAbsolute;
      const byProject = new Map<string, DeliverableRecord[]>();
      for (const r of this.items) {
        // A register edited by hand could hold relative paths: judged against nothing, never removed.
        if (!this.mayBeDead(r) || !absolute(r.path) || !absolute(r.projectPath)) continue;
        byProject.set(r.projectPath, [...(byProject.get(r.projectPath) ?? []), r]);
      }
      const seen = new Map<string, Seen>();
      for (const [project, rows] of byProject) {
        if (probe.abandoned) break;
        // A project's answers count only if all of them came, with the project there before and after.
        const mine = new Map<string, Seen>();
        try {
          if (!(await probe.usable(project))) continue;
          for (const r of rows) mine.set(r.id, { at: r.at, path: r.path, v: await probe.gone(r.path, insideOf(r.path, project) === null) });
          // Its disk may have gone in between: every ENOENT after that is not news about the files.
          if ([...mine.values()].some((s) => s.v === 'gone') && !(await probe.usable(project))) continue;
        } catch (e) {
          // A look that hung: nothing of that project today (nothing at all with two left unanswered).
          if (!(e instanceof ProbeHung)) throw e;
          continue;
        }
        for (const [id, s] of mine) seen.set(id, s);
      }
      return await this.queued(() => this.applyPrune(seen, probe.abandoned));
    } finally { this.pruning = false; }
  }

  /**
   * What a pass saw, put in the register. Decided on the rows as they are now; the rows to remove
   * written to PRUNED_FILE; then, with no wait in between, put on the rows as they are then, each
   * still the one looked at (same `at`, still without a copy): a row shown again meanwhile is left
   * alone.
   */
  private async applyPrune(seen: Map<string, Seen>, abandoned: boolean): Promise<{ removed: number; waiting: number; abandoned: boolean }> {
    const now = (this.d.now ?? Date.now)();
    // Also the same path: a document followed from its worktree meanwhile (`follow`) is another file.
    const still = (r: DeliverableRecord) => { const s = seen.get(r.id); return s && s.at === r.at && s.path === r.path && this.mayBeDead(r) ? s : null; };
    const changes = new Map<string, DeliverableRecord>();
    let going: DeliverableRecord[] = [];
    for (const r of this.items) {
      const s = still(r);
      if (!s || s.v === 'unknown') continue;
      const { goneSince: _since, goneSeen: _seen, goneLooks: _looks, ...plain } = r;
      if (s.v === 'there') { if (r.goneSince !== undefined || r.goneSeen !== undefined || r.goneLooks !== undefined) changes.set(r.id, plain); continue; }
      if (r.at < COPIES_SINCE && !r.notKept) { going.push(r); continue; }
      if (r.goneSince === undefined) { changes.set(r.id, { ...plain, goneSince: now, goneSeen: now, goneLooks: 1 }); continue; }
      // Seven days since it was first found gone, and also found gone by passes of GONE_LOOKS_MIN days.
      const looks = (r.goneLooks ?? 1) + (r.goneSeen !== undefined && dayOf(r.goneSeen) === dayOf(now) ? 0 : 1);
      if (now - r.goneSince >= GONE_WAIT_MS && looks >= GONE_LOOKS_MIN) { going.push(r); continue; }
      if (looks !== r.goneLooks) changes.set(r.id, { ...r, goneSeen: now, goneLooks: looks });
    }
    if (going.length) {
      try { await this.writePruned(going, now); } catch (e) {
        console.error('deliverables: could not write the rows to remove, none removed:', e);
        going = [];
      }
    }
    const goingIds = new Set(going.map((r) => r.id));
    let removed = 0;
    let changed = false;
    this.items = this.items.flatMap((r) => {
      if (!still(r)) return [r];
      if (goingIds.has(r.id)) { removed++; return []; }
      const c = changes.get(r.id);
      if (!c) return [r];
      changed = true;
      return [c];
    });
    if (changed || removed) await this.save();
    if (removed) this.d.publish?.('deliverables', { pruned: removed });
    const waiting = this.items.filter((r) => r.goneSince !== undefined).length;
    console.log(`deliverables: ${removed} dead row${removed === 1 ? '' : 's'} removed, ${waiting} waiting${abandoned ? ', pass cut short by a disk that does not answer' : ''}`);
    return { removed, waiting, abandoned };
  }

  /** A pass following files kept versions (`capture` with `quiet`): the pages hear of it once. */
  announce(data: { followed: number; sessionId?: string }): void {
    this.d.publish?.('deliverables', data);
  }

  /** `mark` in the queue of copies, for a file shown with Entregables off (no copy to make). */
  markQueued(x: MarkInput): Promise<DeliverableRecord> {
    return this.queued(() => this.mark(x));
  }

  /**
   * The rows about to be removed, each whole on a line with the time, after what earlier passes left
   * there: the oldest lines go past PRUNED_MAX_BYTES, never those of this pass. Written as the register
   * is (aside, then renamed), next to it in the person's data folder.
   */
  private writePruned(rows: DeliverableRecord[], at: number): Promise<void> {
    return (this.d.writeLines ?? appendLinesCapped)(join(this.d.home, PRUNED_FILE), rows.map((row) => JSON.stringify({ at, row })), PRUNED_MAX_BYTES);
  }

  /**
   * A file a session showed with show_file (after the tool accepted it). The same file shown again
   * by the same session is one row: it moves up, with the new line of what it is.
   */
  async mark(x: MarkInput, copy?: DeliverableRecord['copy'], notKept?: DeliverableRecord['notKept'], o: { fresh?: boolean; checkedMtime?: number } = {}): Promise<DeliverableRecord> {
    const path = resolve(x.path);
    // Shown again with another content: a row of its own, so the earlier copy keeps its row.
    const before = this.items.find((r) => r.sessionId === x.sessionId && r.path === path && r.copy?.file === copy?.file);
    // New only the first time a content is shown (#64, `fresh`): one known already (shown again, by
    // another session, or discarded) keeps where it stands, none being seen. Marked without being
    // kept (Entregables off), never new.
    // Without a copy there is no content to compare: shown again, it is new again.
    const known = copy ? this.items.some((r) => r.copy?.sha256 === copy.sha256) : false;
    const rec: DeliverableRecord = RecordSchema.parse({
      id: before?.id ?? (this.d.newId ?? randomUUID)(),
      path, sessionId: x.sessionId, cwd: x.cwd, projectPath: x.projectPath, ...(x.wt ? { wt: true } : {}),
      ...(x.routineId ? { routineId: x.routineId } : {}),
      at: (this.d.now ?? Date.now)(), caption: x.caption.trim().slice(0, 300),
      ...(copy ? { copy } : {}),
      ...(notKept ? { notKept } : {}),
      // The original's modification time as it was copied: «el original ha cambiado» compares with it.
      ...(copy && o.checkedMtime !== undefined ? { checkedMtime: o.checkedMtime } : {}),
    });
    // Replaced: a copy it kept unused goes with the row it was.
    if (before) this.unusedCopies.delete(before.id);
    const all = [rec, ...this.items.filter((r) => r !== before)];
    // The cap counts shown rows only (issue 182): automatic versions have budgets of their own and
    // never push a shown row out.
    const cap = this.d.maxRows ?? DELIVERABLES_MAX;
    let shown = 0;
    const out: DeliverableRecord[] = [];
    this.items = all.filter((r) => { if (r.auto || shown < cap) { if (!r.auto) shown++; return true; } out.push(r); return false; });
    if (o.fresh && !known) this.states[stateKey(rec)] = { s: 'new', at: rec.at };
    await this.save();
    // Past the cap, the oldest rows go with their copies (to the trash), unless a row kept uses one.
    const used = new Set(this.items.flatMap((r) => (r.copy ? [r.copy.file] : [])));
    const orphans = new Set(out.flatMap((r) => (r.copy && !used.has(r.copy.file) ? [r.copy.file] : [])));
    for (const file of orphans) {
      if (await fileExists(join(this.dir, ...file.split('/')))) await this.trashCopy(file).catch((e: unknown) => console.error('deliverables: past the cap:', e));
    }
    // With its session: a chat on screen as it comes counts it as seen (#64).
    this.d.publish?.('deliverables', { id: rec.id, sessionId: rec.sessionId });
    return rec;
  }
}

/** A session whose files the tray lists: one of Battuta's, or one it let go (`handedOut`). */
export interface TraySession { id: string; name: string; cwd: string; projectPath: string; routineId: string | null; createdAt: number }

/** What the tray is made from; each piece read by the caller (wiring), so this stays testable. */
export interface TrayInput {
  marked: readonly DeliverableRecord[];
  /** Battuta's sessions now. */
  sessions: TraySession[];
  /**
   * The sessions Battuta let go («Llevar a la terminal», «Devolver al IDE») and still
   * remembers, with where they went: their files stay in the tray, named so. A deleted one is gone.
   */
  handedOut: (TraySession & { to: 'terminal' | 'ide' })[];
  /** A session's «Ficheros que escribió» made by commands, relative to its folder. */
  generated: (sessionId: string, cwd: string) => Promise<{ path: string; at: number }[]>;
  /** Local routines with their runs' «lo que dejó» (relative to the folder each ran in). */
  routines: {
    id: string; name: string; projectPath: string;
    runs: { sessionId?: string; worktree?: string; files?: { path: string; at: number }[] }[];
  }[];
  /** The Battuta project at that path, for «Ver» from its Files when the session is gone; null if none. */
  projectOf: (projectPath: string) => Promise<{ id: string; path: string } | null>;
  /** The path with its links resolved now (never cached: a file can become a link); null if not there. */
  realPath: (abs: string) => Promise<string | null>;
  isFile: (abs: string) => Promise<boolean>;
  /** Claude Code's folder, Battuta's, the credential stores (spec 2): never listed. */
  forbidden: string[];
  /** A marked row's kept copy (`Deliverables.copyOf`): what «Ver» and «Descargar» open first. */
  copyOf?: (r: DeliverableRecord) => KeptCopy | null;
  /** Where a marked row stands for the person (`Deliverables.stateOf`, #64). */
  stateOf?: (r: DeliverableRecord) => DeliverableState | null;
  /**
   * A file's size, modification time and whether it is regular, without following a link and with a
   * time limit (`fileInfo`); null when not known. For «el original ha cambiado» (issue 182): nothing is read.
   */
  fileInfo?: (abs: string) => Promise<{ size: number; mtimeMs: number; regular: boolean } | null>;
  /** Whether the original as it is now was discarded in Te toca (`Deliverables.isDiscarded`): no notice then. */
  discarded?: (path: string, m: { size: number; mtimeMs: number }) => boolean;
  /** Who replaced a document (`Deliverables.supersededOf`): it goes to «Superados». */
  superseded?: (path: string) => { by: string; at: number } | null;
  /** Parted from its family with «Separar» (`Deliverables.isApart`, step 5): never grouped by name. */
  apart?: (path: string) => boolean;
}

/** A kept copy: its project folder inside `deliverables/` (`root`), its name, and its path. */
export interface KeptCopy { folder: string; name: string; abs: string; root: string }

/** By type: «solo documentos» is everything that is not a picture. */
export type KindFilter = 'document' | 'image';
/**
 * What the tray is asked for: one origin, one project and one type (filtered before the cap), or
 * one row by id.
 */
export interface TrayQuery {
  origin?: 'session' | 'routine'; projectPath?: string; kind?: KindFilter; id?: string;
  /**
   * Only what Te toca shows (#64): the rows given are already `Deliverables.pending()`; no
   * suggested file is looked for.
   */
  pending?: boolean;
  /**
   * One row per document (issue 182), by original path, with its earlier showings under it: what
   * Entregables' screen asks for. Without it (the panels, which list by session) every showing is a row.
   */
  group?: boolean;
  /** With `group`: only the documents in «Superados» (issue 182, step 4); without it they are left out. */
  superseded?: boolean;
  /**
   * The page of delivered rows, after the filters; without a limit, all of them (a project's panel).
   * Entregables asks for DELIVERED_PAGE more with each «Mostrar más».
   */
  limit?: number; offset?: number;
}

/** `root`: the folder it has to stay inside (the session's, its project's or the run's). */
interface Candidate {
  id: string; marked: boolean; path: string; root: string; rel: string; at: number; caption: string | null;
  sessionId: string | null; routineId: string | null; projectPath: string;
  copy?: KeptCopy | null; notKept?: DeliverableRecord['notKept']; state?: DeliverableState | null;
  /** The content of its kept copy, to tell the versions of one document that share it. */
  sha?: string;
  /** Its original checked unchanged at this modification time (`checkedMtime`). */
  checkedMtime?: number;
  /** The newest showing of its path: the only one «el original ha cambiado» is said of. */
  newest?: boolean;
  /** An automatic version, and who changed the file (`DeliverableRecord.by`). */
  auto?: boolean; by?: string;
  /** When its document was first shown, for the name it is downloaded with. */
  firstAt?: number;
  /** The session that showed its document last (not an automatic version): «actualizado por la sesión X» says whether it is another. */
  shownBy?: string;
}
type Found = Omit<Candidate, 'id' | 'marked' | 'caption'>;

const suggestedId = (abs: string) => `s-${createHash('sha256').update(abs).digest('hex').slice(0, 20)}`;
const hasGit = (rel: string) => rel.split(/[\\/]+/).includes('.git');
/**
 * Inside a forbidden root, or that root itself: some are files (`~/.claude.json`, `~/.netrc`), so a
 * path equal to the root counts, unlike `insideOf` (which is for folders a file is under).
 */
const underForbidden = (abs: string, forbidden: ForbiddenRoots) => underRoots(resolve(abs), forbidden);
const kindOf = (name: string): DeliverableRow['kind'] => {
  const k = previewOf(name)?.kind;
  return k === 'image' ? 'image' : k === 'pdf' ? 'pdf' : 'file';
};

/**
 * The folder a path's code folders count from: the project when `root` (a session's or a run's
 * folder) is inside it (a session in `proj/src` writing `out/y.pdf` is still under `src/`), not
 * through a hidden folder (a run's worktree under `.claude/worktrees`); else `root` itself.
 * Returns the prefix to put before a path relative to `root` ('' for none).
 */
function projectPrefix(root: string, projectPath: string): string {
  const prefix = insideOf(root, projectPath);
  return prefix && !prefix.split('/').some((x) => x.startsWith('.')) ? `${prefix}/` : '';
}

/**
 * Every file the tray could list, before any look at the disk: the marked ones inside their folder,
 * and the documents found (runs first, then sessions), checked as spelt (inside their folder, no
 * .git, nothing forbidden). A file shown and also found is only marked; found twice, listed once.
 */
function gatherCandidates(
  i: TrayInput, lists: { path: string; at: number }[][], forbidden: ForbiddenRoots,
): { delivered: Candidate[]; suggested: Candidate[] } {
  const live = new Map(i.sessions.map((s) => [s.id, s]));
  const spelt = (abs: string, root: string) => {
    const rel = insideOf(abs, root);
    return rel !== null && !hasGit(rel) && !underForbidden(abs, forbidden) ? rel : null;
  };

  const delivered: Candidate[] = [];
  for (const r of i.marked) {
    const s = live.get(r.sessionId);
    // Only inside the folder it was shown from or its project: a record that points anywhere else is dropped.
    const root = [s?.cwd, r.cwd, r.projectPath].find((x): x is string => !!x && spelt(r.path, x) !== null);
    if (!root) continue;
    delivered.push({
      id: r.id, marked: true, path: r.path, root, rel: spelt(r.path, root)!, at: r.at, caption: r.caption || null,
      sessionId: r.sessionId, routineId: r.routineId ?? s?.routineId ?? null, projectPath: r.projectPath,
      copy: i.copyOf?.(r) ?? null, notKept: r.notKept, state: i.stateOf?.(r) ?? null,
      ...(r.copy ? { sha: r.copy.sha256 } : {}),
      ...(r.checkedMtime !== undefined ? { checkedMtime: r.checkedMtime } : {}),
      ...(r.auto ? { auto: true, by: r.by ?? OUTSIDE } : {}),
    });
  }

  const seen = new Set(delivered.map((c) => c.path));
  const suggested: Candidate[] = [];
  // Already known to be a document (by its path from the project): only the rest of the checks here.
  const add = (c: Found) => {
    if (seen.has(c.path) || spelt(c.path, c.root) === null) return;
    seen.add(c.path);
    suggested.push({ ...c, id: suggestedId(c.path), marked: false, caption: null });
  };
  // A routine's runs first: they know the routine and, for a script, there is no session.
  for (const r of i.routines) {
    for (const run of r.runs) {
      const folder = run.worktree ?? r.projectPath;
      const prefix = projectPrefix(folder, r.projectPath);
      for (const f of run.files ?? []) {
        if (!isDocument(prefix + f.path)) continue;
        add({
          path: resolve(folder, f.path), root: folder, rel: f.path, at: f.at,
          sessionId: run.sessionId ?? null, routineId: r.id, projectPath: r.projectPath,
        });
      }
    }
  }
  // One file in the lists of two sessions of one folder (the changed-files detection's slack): it is the one
  // that already existed when it was made and started last; a session never made a file older than itself.
  const bySession = new Map<string, { c: Found; createdAt: number }>();
  for (const [n, s] of [...i.sessions, ...i.handedOut].entries()) {
    const prefix = projectPrefix(s.cwd, s.projectPath);
    for (const f of lists[n]!) {
      // Code and the like out first: a session's list holds every file its commands wrote.
      if (!isDocument(prefix + f.path)) continue;
      const abs = resolve(s.cwd, f.path);
      const before = bySession.get(abs);
      const fits = (createdAt: number) => createdAt <= f.at;
      if (before && !(fits(s.createdAt) && (!fits(before.createdAt) || s.createdAt > before.createdAt))) continue;
      const c: Found = { path: abs, root: s.cwd, rel: f.path, at: f.at, sessionId: s.id, routineId: s.routineId, projectPath: s.projectPath };
      bySession.set(abs, { c, createdAt: s.createdAt });
    }
  }
  for (const { c } of bySession.values()) add(c);
  delivered.sort((a, b) => b.at - a.at);
  const newest = new Set<string>();
  for (const c of delivered) if (!newest.has(c.path)) { newest.add(c.path); c.newest = true; }
  const firstAt = new Map<string, number>();
  const shownBy = new Map<string, string>();
  for (const c of delivered) {
    firstAt.set(c.path, Math.min(firstAt.get(c.path) ?? c.at, c.at));
    if (!c.auto && c.sessionId && !shownBy.has(c.path)) shownBy.set(c.path, c.sessionId);
  }
  for (const c of delivered) { c.firstAt = firstAt.get(c.path); const s = shownBy.get(c.path); if (s) c.shownBy = s; }
  return { delivered, suggested: suggested.sort((a, b) => b.at - a.at) };
}

/**
 * The rows of the candidates asked for, each looked at once more as it really is now (links
 * resolved without any cache: a file that became a link out of its folder, into .git or into a
 * forbidden folder is not listed), with whether it is still there and where «Ver» opens it.
 */
async function buildRows(i: TrayInput, list: Candidate[], forbidden: ForbiddenRoots, keepGone: boolean): Promise<DeliverableRow[]> {
  const live = new Map(i.sessions.map((s) => [s.id, s]));
  const out = new Map(i.handedOut.map((s) => [s.id, s]));
  const routineNames = new Map(i.routines.map((r) => [r.id, r.name]));
  const projectsByPath = new Map<string, Promise<{ id: string; path: string } | null>>();
  const projectOf = (p: string) => {
    let x = projectsByPath.get(p);
    if (!x) { x = i.projectOf(p).catch(() => null); projectsByPath.set(p, x); }
    return x;
  };
  // A folder's real path once per listing; a file's, every time (it is what can become a link).
  const realRoots = new Map<string, Promise<string>>();
  // A folder that is gone (the project deleted) is spelt as its file would be: through its nearest
  // existing folder's real path, so a file kept in a copy still lists under a linked parent (/var).
  const realRoot = (root: string) => {
    let x = realRoots.get(root);
    if (!x) { x = realNow(root).then((r) => r.real); realRoots.set(root, x); }
    return x;
  };
  /**
   * Where a path really is now: its own real path or, when it is not there, its nearest existing
   * folder's real path with the rest as spelt. So a missing file behind a link (`out/vault` → a
   * forbidden folder) is judged where the link leads, and «Ya no está» never tells whether a name
   * exists somewhere it may not be looked at.
   */
  const realNow = async (abs: string): Promise<{ real: string; exists: boolean }> => {
    const own = await i.realPath(abs);
    if (own !== null) return { real: own, exists: true };
    const rest: string[] = [];
    let probe = resolve(abs);
    for (;;) {
      const parent = dirname(probe);
      rest.unshift(basename(probe));
      if (parent === probe) return { real: resolve(abs), exists: false };
      const real = await i.realPath(parent);
      if (real !== null) return { real: join(real, ...rest), exists: false };
      probe = parent;
    }
  };
  /** As it really is now: still inside its folder, no .git, nothing forbidden. Null: not listed. */
  const really = async (c: Candidate): Promise<{ exists: boolean } | null> => {
    const now = await realNow(c.path);
    const rel = insideOf(now.real, await realRoot(c.root));
    if (rel === null || hasGit(rel) || underForbidden(now.real, forbidden)) return null;
    return { exists: now.exists && (await i.isFile(now.real)) };
  };
  const toRow = async (c: Candidate): Promise<DeliverableRow | null> => {
    const now = await really(c);
    // A suggested file that is gone was never handed over: no row (a delivered one says «Ya no está»).
    if (!now || (!now.exists && !keepGone)) return null;
    const s = c.sessionId ? live.get(c.sessionId) : undefined;
    const gone = !s && c.sessionId ? out.get(c.sessionId) : undefined;
    let open: DeliverableRow['open'] = null;
    // The kept copy first, wherever the original is now: a file still inside its project's folder
    // of copies, looked at as it really is (Battuta's data folder is forbidden to the rest).
    const kept = !!c.copy && await copyThere(c.copy);
    if (kept) open = { kind: 'deliverable', id: c.copy!.folder, path: c.copy!.name };
    else if (now.exists) {
      const inSession = s ? insideOf(c.path, s.cwd) : null;
      const project = inSession === null ? await projectOf(c.projectPath) : null;
      const inProject = project ? insideOf(c.path, project.path) : null;
      if (s && inSession !== null) open = { kind: 'session', id: s.id, path: inSession };
      else if (project && inProject !== null) open = { kind: 'project', id: project.id, path: inProject };
    }
    const fresh = kept && now.exists && c.newest ? await originalChanged(c) : null;
    return {
      ...(fresh ? { changed: true, ...(fresh.regular ? { canRefresh: true } : {}) } : {}),
      id: c.id, marked: c.marked, path: c.path, rel: c.rel, kind: kindOf(c.rel), at: c.at, caption: c.caption,
      origin: c.routineId ? 'routine' : 'session', sessionId: c.sessionId,
      sessionName: s?.name ?? gone?.name ?? null, handedOut: gone?.to ?? null,
      routineId: c.routineId, routineName: c.routineId ? routineNames.get(c.routineId) ?? null : null,
      projectPath: c.projectPath, exists: now.exists, kept, notKept: c.notKept ?? null, state: c.state ?? null, open,
      ...(c.auto ? { auto: true as const, updatedBy: updatedBy(c) } : {}),
      ...(c.marked && c.firstAt !== undefined ? { downloadName: shownName(basename(c.path), c.firstAt) } : {}),
      ...(kept && BLOB_NAME.test(c.copy!.name) ? { hashed: true as const } : {}),
      ...(c.marked && i.superseded?.(c.path) ? { supersededBy: i.superseded(c.path)!.by } : {}),
    };
  };
  /** Who changed an automatic version: a session of the person by its name now, or outside them. */
  const updatedBy = (c: Candidate): NonNullable<DeliverableRow['updatedBy']> => {
    if (!c.by || c.by === OUTSIDE) return { kind: 'outside' };
    return { kind: 'session', name: live.get(c.by)?.name ?? out.get(c.by)?.name ?? null, same: c.by === c.shownBy };
  };
  /**
   * «El original ha cambiado» (issue 182), from metadata only, so a file only in the cloud is never
   * downloaded: another size than its copy, or modified after it was shown; not while its modification
   * time is the one «Actualizar» found unchanged. Null: not changed, or not known in time.
   */
  const originalChanged = async (c: Candidate): Promise<{ regular: boolean } | null> => {
    if (!i.fileInfo || !c.copy) return null;
    const [orig, copy] = await Promise.all([i.fileInfo(c.path), i.fileInfo(c.copy.abs)]);
    // Not a regular file now (a link), or emptied: not a version to keep, so nothing is said.
    if (!orig || !copy || !orig.regular || orig.size === 0) return null;
    // What Te toca's «Descartar» took, still there as it was: nothing to say.
    if (i.discarded?.(c.path, { size: orig.size, mtimeMs: orig.mtimeMs })) return null;
    if (orig.size !== copy.size) return { regular: true };
    // Its time as copied, or as last checked, against the file's own clock; rows from before that
    // field, against when it was shown.
    return (c.checkedMtime !== undefined ? orig.mtimeMs !== c.checkedMtime : orig.mtimeMs > c.at) ? { regular: true } : null;
  };
  const copyThere = async (k: KeptCopy): Promise<boolean> => {
    const real = await i.realPath(k.abs);
    const root = await i.realPath(k.root);
    return real !== null && root !== null && insideOf(real, root) === k.name && (await i.isFile(real));
  };
  return (await Promise.all(list.map(toRow))).filter((r): r is DeliverableRow => r !== null);
}

/** The delivered candidates by original path, newest first within each and between them. */
function byPath(list: Candidate[]): Candidate[][] {
  const groups = new Map<string, Candidate[]>();
  for (const c of list) groups.set(c.path, [...(groups.get(c.path) ?? []), c]);
  return [...groups.values()];
}

/**
 * Option C (issue 182, step 5): documents (groups of one path, newest first) that are versions of one
 * another by name (`isVersionOf`: one folder, one stem, never a series of dates), shown by one session
 * at least, and not parted with «Separar» (`apart`), are one family: one group, newest first, at the
 * place of its newest. Only the view: every path stays its own document.
 */
function byFamily(groups: Candidate[][], apart: (path: string) => boolean): Candidate[][] {
  const parent = groups.map((_, n) => n);
  const top = (n: number): number => (parent[n] === n ? n : (parent[n] = top(parent[n]!)));
  // The sessions that showed each document (never an automatic version's: it says who edited it).
  const sessions = groups.map((g) => new Set(g.flatMap((c) => (c.sessionId && !c.auto ? [c.sessionId] : []))));
  // Paired only inside one bucket of folder, extension and stem, each computed once: never every pair.
  const buckets = new Map<string, number[]>();
  const keys = groups.map((g) => versionKey(g[0]!.path));
  groups.forEach((g, n) => { if (apart(g[0]!.path)) return; buckets.set(keys[n]!.key, [...(buckets.get(keys[n]!.key) ?? []), n]); });
  // The dates a family holds: a family never takes a member with other dates (a series through its undated base).
  const dates = keys.map((k) => k.dates);
  for (const members of buckets.values()) {
    if (members.length < 2) continue;
    for (let a = 0; a < members.length; a++) {
      for (let b = a + 1; b < members.length; b++) {
        const [x, y] = [members[a]!, members[b]!];
        const [tx, ty] = [top(x), top(y)];
        if (tx === ty || (!keys[x]!.tagged && !keys[y]!.tagged)) continue;
        if (![...sessions[x]!].some((s) => sessions[y]!.has(s))) continue;
        if (dates[tx] && dates[ty] && dates[tx] !== dates[ty]) continue;
        parent[ty] = tx;
        dates[tx] ||= dates[ty]!;
      }
    }
  }
  const out = new Map<number, Candidate[]>();
  groups.forEach((g, n) => { const k = top(n); out.set(k, [...(out.get(k) ?? []), ...g]); });
  return [...out.values()].map((g) => g.sort((p, q) => q.at - p.at))
    .sort((p, q) => q[0]!.at - p[0]!.at);
}

/**
 * Each document's row: its newest version that can still be listed, with the earlier ones under it
 * (`versions`, each saying whether it shares the row's content).
 */
async function buildDocuments(i: TrayInput, groups: Candidate[][], forbidden: ForbiddenRoots): Promise<DeliverableRow[]> {
  const shaOf = new Map(groups.flat().map((c) => [c.id, c.sha]));
  // One look at the disk for the whole page (its folders' real paths found once), then regrouped.
  const built = new Map((await buildRows(i, groups.flat(), forbidden, true)).map((r) => [r.id, r]));
  const out: DeliverableRow[] = [];
  for (const g of groups) {
    const [head, ...earlier] = g.flatMap((c) => built.get(c.id) ?? []);
    if (!head) continue;
    const sha = shaOf.get(head.id);
    // A family by name (step 5): the other paths, named on the row (a search in the page finds them).
    const others = [...new Set(earlier.filter((v) => v.path !== head.path).map((v) => v.path))];
    const family = others.length ? { family: { paths: others, names: others.map((p) => basename(p)) } } : {};
    out.push(earlier.length ? { ...head, ...family, versions: earlier.map((v) => ({ ...v, sameContent: !!sha && shaOf.get(v.id) === sha })) } : head);
  }
  return out;
}

/**
 * The tray: «Entregados» (marked, newest first, a page at a time) and below «Sugeridos»
 * (documents found, newest first, without what is already marked), filtered as asked before the
 * page of delivered rows and the newest 200 suggested are kept. Only the rows returned (and, grouped, the earlier
 * versions of their documents) are looked at on disk.
 */
export async function tray(i: TrayInput, q: TrayQuery = {}): Promise<DeliverablesView> {
  const forbidden = await forbiddenRoots(i.forbidden);
  const sessions = [...i.sessions, ...i.handedOut];
  // Te toca's rows only (#64): no session's list is read and no run's files looked at.
  const found = q.pending ? { ...i, routines: [] } : i;
  const lists = await Promise.all(sessions.map((s) => (q.pending ? [] : i.generated(s.id, s.cwd).catch(() => [] as { path: string; at: number }[]))));
  const { delivered, suggested } = gatherCandidates(found, lists, forbidden);
  // The project filter's choices, from everything before filtering; then the filters, then the cap.
  const projects = [...new Set([...delivered, ...suggested].sort((a, b) => b.at - a.at).map((c) => c.projectPath))];
  const wanted = (c: Candidate) => (!q.id || c.id === q.id)
    && (!q.origin || (c.routineId ? 'routine' : 'session') === q.origin)
    && (!q.projectPath || c.projectPath === q.projectPath)
    && (!q.kind || (kindOf(c.rel) === 'image') === (q.kind === 'image'));
  // One row per document (#182), by its original path as spelt, only when asked (`group`, Entregables'
  // screen): never for one row asked by id (an earlier version is still found) nor in Te toca's (one
  // per content already), whatever is asked. Before the filters and the
  // page: a document passes a filter when any of its versions does, and a page never splits one.
  const groups = q.group && !q.id && !q.pending ? byPath(delivered) : delivered.map((c) => [c]);
  // «Superados» (step 4): out of the list, or the only ones when asked; one row by id is always found.
  const gone = (g: Candidate[]) => !!i.superseded?.(g[0]!.path);
  const docs = q.group && !q.id && !q.pending ? groups.filter((g) => gone(g) === !!q.superseded) : groups;
  // Families by name (step 5), only in the list itself: never in «Superados», one row by id or Te toca.
  const listed = q.group && !q.id && !q.pending && !q.superseded ? byFamily(docs, (p) => !!i.apart?.(p)) : docs;
  const shown = listed.filter((g) => g.some(wanted));
  const from = q.offset ?? 0;
  // «El original ha cambiado» only where a row is looked at closely (Entregables, one row opened): the
  // panels list every showing and need no look at each original.
  const closely = q.group || q.id ? i : { ...i, fileInfo: undefined };
  return {
    delivered: await buildDocuments(closely, q.limit === undefined ? shown.slice(from) : shown.slice(from, from + q.limit), forbidden),
    deliveredTotal: shown.length,
    ...(q.group && !q.id && !q.pending ? { supersededTotal: groups.filter((g) => g.some(wanted) && gone(g)).length } : {}),
    suggested: await buildRows(i, suggested.filter(wanted).slice(0, SUGGESTED_MAX), forbidden, false),
    projects,
  };
}

/** BATTUTA_DELIVERABLES_AUTO_MAX: whole automatic versions, from 1 to a million; anything else is AUTO_MAX. */
export function autoMaxOf(v: string | undefined): number {
  const n = Number(v ?? '');
  return v !== undefined && v.trim() !== '' && Number.isInteger(n) && n >= 1 && n <= 1_000_000 ? n : AUTO_MAX;
}
