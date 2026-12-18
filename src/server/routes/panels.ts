import { z } from 'zod';
import { isAbsolute, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { HttpError, sendEmpty, sendJson, type Route, type Ctx } from '../http.ts';
import { Files, FilesError, MAX_READ, homeProject, type OpenFile } from '../../system/files.ts';
import { TrashRefused } from '../../core/trash.ts';
import { isDenied } from '../../system/fsinfo.ts';
import { pipeline } from 'node:stream/promises';
import * as git from '../../system/git-ops.ts';
import { repoRunners, repoTrusted, type RepoTrustSource } from '../../system/repo-runners.ts';
import { clone, ghRepos } from '../../system/clone.ts';
import { forbiddenPlace } from '../../system/changed-files.ts';
import { initRepo, planInit, type Identity } from '../../system/git-init.ts';
import { NO_IDENTITY } from '../../system/git-author.ts';
import { entriesOf } from '../../system/git-head.ts';
import { syncFailure } from '../../system/git-errors.ts';
import { PushJobs } from '../../core/push-jobs.ts';
import { BusyError, MAX_REPLACE_FILES, QueryError, isLinkIn, projectFiles, replaceInFiles, searchProject, type SearchLimits } from '../../system/project-search.ts';
import { MAX_QUERY, MAX_REPLACEMENT } from '../../system/text-search.ts';
import type { EventHub } from '../events.ts';
import { ExportError } from '../../system/export/convert.ts';
import { notesHeader } from '../../shared/export-formats.ts';
import type { Exporter } from '../../system/export/exporter.ts';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { INSTRUCTIONS_NAMES, fileOf, linkCopiable } from '../../shared/instructions.ts';
import { readInstructions } from '../../system/instructions-files.ts';
import { writeInstructions } from '../../core/instructions.ts';

/**
 * Where a panel works and whether it may write (spec 6: read only for outside, closed, orphans).
 * `viewOnly`: only the viewer's reads (list, view, download, open with the system's app), with
 * its own forbidden list: Entregables' kept copies, inside Battuta's data folder (spec 4).
 */
export interface PanelScope { root: string; writable: boolean; viewOnly?: { forbidden: string[] } }
/** What a view-only scope answers: the viewer's reads, and «Abrir» with the system's app. */
const VIEW_ONLY = new Set(['GET /fs/list', 'GET /fs/raw', 'HEAD /fs/raw', 'GET /fs/export', 'GET /fs/view', 'HEAD /fs/view', 'GET /fs/archive', 'GET /fs/archive-entry', 'GET /fs/meta', 'POST /fs/meta', 'GET /fs/file', 'GET /fs/search', 'POST /fs/open']);
export type ResolveScope = (kind: string, id: string) => Promise<PanelScope | null>;

const PathQ = z.string().max(4096);
/**
 * «Guardar» sends the whole text of a file up to MAX_READ as JSON: in the
 * worst case each byte on disk is a character that takes 6 bytes escaped.
 */
const WRITE_BODY = MAX_READ * 6 + 64 * 1024;
const WriteSchema = z.object({ path: PathQ.min(1), text: z.string().max(5 * 1024 * 1024), etag: z.string().max(200).nullable() });
const InstructionsName = z.enum(INSTRUCTIONS_NAMES);
/** One or two of the project's instruction files at once («Pasar a AGENTS.md», Office's save of both). */
const InstructionsWriteSchema = z.object({
  writes: z.array(z.object({ name: InstructionsName, text: z.string().max(5 * 1024 * 1024), etag: z.string().max(200).nullable() })).min(1).max(2)
    .refine((w) => new Set(w.map((x) => x.name)).size === w.length, 'twice'),
});
const InstructionsCopySchema = z.object({ name: InstructionsName, etag: z.string().max(200).nullable() });
const EntryAs = z.enum(['view', 'raw', 'text']);
const ExportTo = z.enum(['docx', 'xlsx']);
/** Why «Descargar como…» was refused, as an HTTP status: a cap (413), not that kind of file (415), too busy or slow (503). */
const EXPORT_STATUS: Record<string, number> = { unsupported: 415, 'not-text': 415, 'too-big': 413, 'too-many-rows': 413, 'too-many-columns': 413, 'too-many-cells': 413, 'too-many-blocks': 413, busy: 503, timeout: 503 };

const SpotSchema = z.object({ line: z.number().int().min(1).max(10_000_000), col: z.number().int().min(0).max(10_000_000), len: z.number().int().min(1).max(10_000_000) });
/** «Reemplazar» in the project: the search as it was, and each file with the tag and the matches the page showed. */
const ReplaceTextSchema = z.object({
  query: z.string().min(1).max(MAX_QUERY),
  options: z.object({ matchCase: z.boolean(), wholeWord: z.boolean(), regex: z.boolean() }),
  replacement: z.string().max(MAX_REPLACEMENT),
  files: z.array(z.object({ path: PathQ.min(1), etag: z.string().min(1).max(200), count: z.number().int().min(1).max(10_000_000), only: SpotSchema.optional() })).min(1).max(MAX_REPLACE_FILES),
});
const PathSchema = z.object({ path: PathQ.min(1) });
const RenameSchema = z.object({ from: PathQ.min(1), to: PathQ.min(1) });
const RestoreSchema = z.object({ id: z.string().max(100) });
const PathsSchema = z.object({ paths: z.array(PathQ.min(1)).min(1).max(500) });
const CommitSchema = z.object({ message: z.string().min(1).max(20_000) });
const SwitchSchema = z.object({ name: z.string().min(1).max(200), create: z.boolean() });
const DeleteBranchSchema = z.object({ name: z.string().min(1).max(200) });
const TrustSchema = z.object({ fingerprint: z.string().regex(/^[0-9a-f]{64}$/), trust: z.boolean() });
const CloneSchema = z.object({ url: z.string().min(1).max(2000), dest: z.string().min(1).max(4096) });
/** The folder a clone's source names when it is one of this computer (`/…`, `C:\…`, `file://…`), else null. */
export function localSource(url: string): string | null {
  if (/^file:\/\//i.test(url)) { try { return fileURLToPath(url); } catch { return null; } }
  return url.startsWith('/') || /^[A-Za-z]:[\\/]/.test(url) ? url : null;
}
const Empty = z.object({}).passthrough();

/**
 * Battuta's trash for the panel: `keep` writes the entry down first, then runs the move
 * (or the copy) and keeps the entry only if something reached the trash; its id, or null.
 */
export interface FileTrash {
  keep<T>(label: string, moved: { from: string; to: string }[], root: string, run: () => Promise<T>): Promise<{ id: string | null; result: T }>;
  restore(id: string): Promise<unknown>;
}

export interface PanelDeps {
  resolve: ResolveScope; trashDir: string; hub: EventHub; forbidden: string[]; trash: FileTrash;
  /** The browser is on this machine (spec 9, point 7): «Abrir» exists only then. */
  local: (req: IncomingMessage) => boolean;
  /** Hands a checked document to the system's own app. */
  openPath: (abs: string) => Promise<void>;
  /** «Iniciar git»: where, who works there now, the last identity typed, and what follows. */
  init: {
    /** The project folder of a writable panel, or null (an outside session, a closed one…). */
    target: (kind: string, id: string) => Promise<string | null>;
    /** The name of a session working in that folder now ('' for an unnamed outside one), or null. */
    busyBy: (folder: string) => string | null;
    lastIdentity: () => Identity | null;
    done: (folder: string, identity: Identity | null) => Promise<void>;
  };
  /**
   * Historial: told around «Guardar», «Subir» and «Reemplazar», from outside Files
   * (`before` is awaited, never fails the write; `after` once it is done).
   */
  wrote?: { before(root: string, rel: string): Promise<void>; after(root: string, rel: string): Promise<void> };
  /** A panel's folder the system did not let Battuta read, or read again. */
  unreadable?: { note(root: string): void; clear(root: string): void };
  /** Battuta's environment, for where the person's global git excludes file is («Buscar en el proyecto»). */
  env?: Record<string, string | undefined>;
  /** Several people: the author of the person committing or starting git, as GIT_AUTHOR and GIT_COMMITTER. */
  gitEnv?: () => Record<string, string>;
  /** The person's home folder: as a project, Ficheros says so and its dot entries stay hidden. */
  home?: string;
  /** Tests: other limits for «Buscar en el proyecto». */
  searchLimits?: Partial<SearchLimits>;
  /** «Descargar como Word / Excel» (spec 6); without it the route answers 404. */
  exporter?: Exporter;
  /**
   * The person's answers about what a repository runs on a git write (folder-trust.json).
   * Without it, what a repository brings never runs from the panel.
   */
  repoTrust?: RepoTrustSource & { decide(repo: string, fingerprint: string, trust: boolean): Promise<void> };
  /** A commit refused for want of an author (`no-identity`): Estado checks the author again. */
  authorMissing?: () => void;
  /** «Subir»'s jobs, shared with «Subir» after «Juntar con main» (push-jobs.ts); a list of its own without it. */
  pushes?: PushJobs;
}

const InitSchema = z.object({
  identity: z.object({ name: z.string().max(200), email: z.string().max(300) }).optional(),
  confirmBig: z.boolean().optional(),
  confirmSecrets: z.boolean().optional(),
});

/** An SVG shown in the page is a picture, never a document: no script, no request, no form. */
const SVG_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox";

const viewHeaders = (type: string) => ({
  'content-type': type, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store',
  'content-disposition': 'inline', 'cross-origin-resource-policy': 'same-origin', 'referrer-policy': 'no-referrer',
  ...(type === 'image/svg+xml' ? { 'content-security-policy': SVG_CSP } : {}),
});
const attachmentHeaders = (name: string) => ({ 'content-type': 'application/octet-stream', 'content-disposition': `attachment; filename*=UTF-8''${encodeURIComponent(name)}`, 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' });

/** Media for the page's viewer, with its own type (spec 6); an SVG with its own policy too. */
export function sendView(res: ServerResponse, type: string, data: Buffer): void {
  res.writeHead(200, viewHeaders(type));
  res.end(data);
}

export function sendAttachment(res: ServerResponse, name: string, data: Buffer): void {
  res.writeHead(200, attachmentHeaders(name));
  res.end(data);
}

/**
 * A checked file sent as it is read, never held whole in memory: its length up front, and
 * the connection cut if the stream fails, as it does when the file gave fewer bytes than that (it
 * shrank meanwhile, OpenFile), so the page never takes a short file for a whole one. The stream is
 * always read or destroyed, which closes the file.
 */
async function sendFile(c: Ctx, headers: Record<string, string>, f: OpenFile): Promise<void> {
  try { c.res.writeHead(200, { ...headers, 'content-length': String(f.size) }); } catch (e) { f.stream.destroy(); throw e; }
  if (c.req.method === 'HEAD') { f.stream.destroy(); c.res.end(); return; }
  await pipeline(f.stream, c.res).catch(() => c.res.destroy());
}

export function panelRoutes(deps: PanelDeps): Route[] {
  const scopeOf = async (c: Ctx, write: boolean) => {
    const s = await deps.resolve(c.params.kind!, c.params.sid!);
    if (!s) throw new HttpError(404, 'not-found');
    if (write && !s.writable) throw new HttpError(403, 'read-only');
    // Nothing else reaches a view-only folder: no git, no search, no write of any kind.
    // The route after `/api/panel/:kind/:sid`, as `fs/list`.
    if (s.viewOnly && !VIEW_ONLY.has(`${c.req.method ?? 'GET'} /${c.url.pathname.split('/').slice(5).join('/')}`)) throw new HttpError(404, 'not-found');
    return s;
  };
  // A new Files for each request, never cached: it resolves the forbidden list once (files.ts).
  const files = (s: PanelScope) => new Files(s.root, join(deps.trashDir, 'files'), s.viewOnly?.forbidden ?? deps.forbidden);
  const fsGuard = (fn: (c: Ctx) => Promise<void>) => async (c: Ctx) => {
    try { await fn(c); } catch (e) {
      // A trash restore whose place changed or is forbidden: refused, nothing moved.
      if (e instanceof TrashRefused) throw new HttpError(409, e.reason);
      if (e instanceof FilesError) throw new HttpError(e.message === 'not-found' || e.message === 'not-in-head' ? 404 : e.message === 'not-a-repo' ? 409 : e.message === 'unavailable' ? 502 : e.message === 'exists' ? 409 : e.message === 'too-big' ? 413 : ['not-viewable', 'not-openable', 'encrypted', 'unsupported', 'corrupt'].includes(e.message) ? 415 : e.message === 'encoding' || e.message === 'damaged' ? 422 : 403, e.message);
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, 'not-found');
      // The system's «no» anywhere in Files (a folder Battuta has no permission for): named.
      if (isDenied(e)) throw new HttpError(403, 'denied');
      // The trash could not write its entry down: nothing moved, and the page says why.
      if (e instanceof Error && e.message === 'trash-unsaved') throw new HttpError(507, 'trash-unsaved');
      throw e;
    }
  };
  /**
   * «Guardar» (spec 6), the one way Ficheros writes a text file over another: Historial keeps the
   * version there was first (6.27), the file is written only if it is still the one with `etag`
   * (null: a new one, never over one there), and Historial is told after. «Reemplazar» in the
   * project goes through here too, file by file.
   */
  const saveText = async (s: PanelScope, path: string, text: string, etag: string | null) => {
    if (etag !== null) await deps.wrote?.before(s.root, path).catch(() => {});
    const r = await files(s).write(path, text, etag);
    if (!('conflict' in r)) void deps.wrote?.after(s.root, path);
    return r;
  };
  /**
   * What the status says of the repository's trust: trusted, or what it brings (possibly
   * nothing) and that nothing is written until the person trusts it; or that it could not be checked
   * (then nothing can be trusted, and nothing is written).
   */
  const runnersView = async (root: string) => {
    const trusted = !!deps.repoTrust && await repoTrusted(root, deps.repoTrust);
    if (trusted) return { runners: { fingerprint: '', items: [], trusted: true, decided: true } };
    const r = await repoRunners(root).catch(() => undefined);
    if (r === undefined) return { runners: { unchecked: true as const, fingerprint: '', items: [], trusted: false, decided: false } };
    if (!r) return {};
    return { runners: { fingerprint: r.fingerprint, items: r.items, trusted: false, decided: false } };
  };
  /**
   * A git write of the panel: done only in a repository its person trusts; else refused
   * before git runs (409 `repo-untrusted`, with what the panel shows), and nothing is written.
   */
  const write = async (c: Ctx, root: string, run: () => Promise<git.GitResult>) => {
    if (!deps.repoTrust || !await repoTrusted(root, deps.repoTrust)) {
      sendJson(c.res, 409, { error: 'repo-untrusted', ...(await runnersView(root)) });
      return;
    }
    gitDone(c, await run());
  };
  /** A repository Battuta made («Iniciar git») or cloned («Clonar»): its trust is recorded now, for what it brings now. */
  const bornTrusted = async (folder: string) => {
    const r = await repoRunners(folder).catch(() => null);
    if (r && deps.repoTrust) await deps.repoTrust.decide(r.repo, r.fingerprint, true).catch(() => {});
  };
  const gitDone = (c: Ctx, r: git.GitResult) => {
    if (r.ok) { sendJson(c.res, 200, { out: r.out }); return; }
    // No author: said in words, never git's, and Estado stops saying there is one.
    if (r.err === NO_IDENTITY) { deps.authorMissing?.(); sendJson(c.res, 409, { error: NO_IDENTITY }); return; }
    // «Subir» with no branch (a detached HEAD) or nowhere to push, and branch operations refused:
    // Battuta's own reasons, said in words.
    if (['no-branch', 'no-remote', 'not-merged', 'current-branch', 'bad-ref'].includes(r.err)) { sendJson(c.res, 409, { error: r.err }); return; }
    sendJson(c.res, 409, { error: 'git', detail: r.err.trim().split('\n').slice(-6).join('\n') });
  };
  const base = '/api/panel/:kind/:sid';
  /** «Subir», the same push as after «Juntar con main» (push-jobs.ts): one job list for both buttons. */
  const pushes = deps.pushes ?? new PushJobs();

  return [
    {
      method: 'GET', path: `${base}/fs/list`, access: 'session', handler: fsGuard(async (c) => {
        const s = await scopeOf(c, false);
        const rel = c.url.searchParams.get('path') ?? '';
        const f = files(s);
        let entries;
        try { entries = await f.list(rel, c.url.searchParams.get('hidden') === '1', { env: deps.env ?? process.env }); } catch (e) {
          // Its own folder refused: Estado and Buscar say which, and how to allow it.
          if (((e instanceof FilesError && e.message === 'denied') || isDenied(e)) && !rel) deps.unreadable?.note(s.root);
          throw e;
        }
        if (!rel) deps.unreadable?.clear(s.root);
        // Nothing to show is not an empty folder: `.git` or hidden names are there.
        // Only asked when the list came back with nothing, and a failed check says «nothing to show».
        const empty = await f.emptyAfter(entries.length, rel);
        // The home folder as a project: the page says it, and its tree hides the dot entries.
        const home = !rel && await homeProject(s.root, deps.home);
        sendJson(c.res, 200, { writable: s.writable, entries, empty, ...(home ? { home: true as const } : {}) });
      }),
    },
    {
      // Download: the bytes, as an attachment (never rendered by the browser as a page).
      method: 'GET', path: `${base}/fs/raw`, access: 'session',
      handler: fsGuard(async (c) => {
        const f = await files(await scopeOf(c, false)).raw(c.url.searchParams.get('path') ?? '', 50 * 1024 * 1024);
        await sendFile(c, attachmentHeaders(f.name), f);
      }),
    },
    {
      // «Descargar como Word / Excel» (spec 6): a Markdown or CSV file of the folder, converted in
      // memory and sent as an attachment; what the conversion left out goes in its own header.
      method: 'GET', path: `${base}/fs/export`, access: 'session',
      handler: fsGuard(async (c) => {
        if (!deps.exporter) throw new HttpError(404, 'not-found');
        const to = ExportTo.safeParse(c.url.searchParams.get('to'));
        if (!to.success) throw new HttpError(400, 'invalid');
        const out = await deps.exporter.export(files(await scopeOf(c, false)), c.url.searchParams.get('path') ?? '', to.data).catch((e: unknown) => {
          if (e instanceof ExportError) throw new HttpError(EXPORT_STATUS[e.message] ?? 500, e.message);
          throw e;
        });
        c.res.writeHead(200, { ...attachmentHeaders(out.name), 'content-length': String(out.data.byteLength), 'x-battuta-export-notes': notesHeader(out.notes) });
        c.res.end(Buffer.from(out.data.buffer, out.data.byteOffset, out.data.byteLength));
      }),
    },
    {
      // A PDF or a picture for the page's viewer, with its own type (spec 6). The page reads it
      // with its session header and shows it from a blob: (an <img>, or the browser's PDF viewer).
      method: 'GET', path: `${base}/fs/view`, access: 'session',
      handler: fsGuard(async (c) => {
        const f = await files(await scopeOf(c, false)).view(c.url.searchParams.get('path') ?? '');
        await sendFile(c, viewHeaders(f.type), f);
      }),
    },
    {
      // What a ZIP archive holds, and one of its entries to view, read or download (spec 6).
      method: 'GET', path: `${base}/fs/archive`, access: 'session',
      handler: fsGuard(async (c) => sendJson(c.res, 200, await files(await scopeOf(c, false)).archive(c.url.searchParams.get('path') ?? ''))),
    },
    {
      method: 'GET', path: `${base}/fs/archive-entry`, access: 'session',
      handler: fsGuard(async (c) => {
        const q = c.url.searchParams;
        const as = EntryAs.safeParse(q.get('as'));
        // The entry by its place in the archive, never by its name (two may share one).
        const index = Number(q.get('entry') ?? '');
        if (!as.success || !/^\d{1,9}$/.test(q.get('entry') ?? '')) throw new HttpError(400, 'invalid');
        const e = await files(await scopeOf(c, false)).archiveEntry(q.get('path') ?? '', index, as.data);
        if (e.kind === 'text') sendJson(c.res, 200, e);
        else if (as.data === 'raw') sendAttachment(c.res, e.name, e.data);
        else sendView(c.res, e.type, e.data);
      }),
    },
    {
      // «Abrir» with the system's app: only from this machine, only documents (spec 6).
      method: 'POST', path: `${base}/fs/open`, access: 'session',
      handler: fsGuard(async (c) => {
        if (!deps.local(c.req)) throw new HttpError(403, 'not-local');
        const b = await c.body(PathSchema);
        await deps.openPath(await files(await scopeOf(c, false)).openTarget(b.path));
        sendEmpty(c.res, 204);
      }),
    },
    {
      method: 'POST', path: `${base}/fs/upload`, access: 'session',
      handler: fsGuard(async (c) => {
        const path = c.url.searchParams.get('path') ?? '';
        if (!path || path.length > 4096) throw new HttpError(400, 'invalid');
        const s = await scopeOf(c, true);
        const done = await files(s).upload(path, await c.raw(50 * 1024 * 1024));
        void deps.wrote?.after(s.root, done);
        sendJson(c.res, 201, { path: done });
      }),
    },
    {
      // «Reemplazar» (spec 6): another version over the file that was opened, with its tag; the
      // previous one to Battuta's trash (7 days, Ajustes › Papelera, Deshacer). Same limit as «Subir».
      method: 'POST', path: `${base}/fs/replace`, access: 'session',
      handler: fsGuard(async (c) => {
        const q = c.url.searchParams;
        const path = q.get('path') ?? '';
        const etag = q.get('etag') ?? '';
        if (!path || path.length > 4096 || !etag || etag.length > 200) throw new HttpError(400, 'invalid');
        const s = await scopeOf(c, true);
        const data = await c.raw(50 * 1024 * 1024);
        const f = files(s);
        await deps.wrote?.before(s.root, path).catch(() => {});
        // The previous version's entry is written down before it is copied to the trash.
        const plan = await f.trashPlan(path, 'replace');
        const { id, result: r } = await deps.trash.keep(`${s.root}/${plan.path}`, [{ from: join(s.root, plan.path), to: plan.trashPath }], s.root, () => f.replace(path, data, etag, plan.trashPath));
        if ('conflict' in r) { sendJson(c.res, 200, r); return; }
        void deps.wrote?.after(s.root, r.path);
        sendJson(c.res, 200, { id, etag: r.etag });
      }),
    },
    {
      // Search by name in the folder: the tree's own list (projectFiles, as its text search and «@»), so
      // until «Ver ocultos e ignorados» (`hidden=1`) dot names and what git ignores stay out, with git or without.
      method: 'GET', path: `${base}/fs/find`, access: 'session',
      handler: fsGuard(async (c) => {
        const s = await scopeOf(c, false);
        const q = (c.url.searchParams.get('q') ?? '').trim().toLowerCase().slice(0, 300);
        const showHidden = c.url.searchParams.get('hidden') === '1';
        const found = q ? (await projectFiles(s.root, { forbidden: s.viewOnly?.forbidden ?? deps.forbidden, showHidden, env: deps.env ?? process.env, ...(deps.searchLimits ? { limits: deps.searchLimits } : {}) })).files : [];
        sendJson(c.res, 200, found.filter((f) => f.toLowerCase().includes(q)).slice(0, 50));
      }),
    },
    { method: 'GET', path: `${base}/fs/meta`, access: 'session', handler: fsGuard(async (c) => sendJson(c.res, 200, await files(await scopeOf(c, false)).meta(c.url.searchParams.get('path') ?? ''))) },
    {
      // Coming back to Ficheros: one request says which remembered tabs are gone, so a
      // server far away answers once instead of once per tab. A folder the system no longer lets
      // Battuta read keeps its tab; any other refusal drops it.
      method: 'POST', path: `${base}/fs/meta`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(PathsSchema);
        const f = files(await scopeOf(c, false));
        const gone: string[] = [];
        for (const p of b.paths) {
          try { await f.meta(p); }
          catch (e) {
            if (isDenied(e)) continue;
            if (e instanceof FilesError) gone.push(p);
          }
        }
        sendJson(c.res, 200, { gone });
      }),
    },
    { method: 'GET', path: `${base}/fs/file`, access: 'session', handler: fsGuard(async (c) => sendJson(c.res, 200, await files(await scopeOf(c, false)).read(c.url.searchParams.get('path') ?? ''))) },
    {
      method: 'POST', path: `${base}/fs/file`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(WriteSchema, WRITE_BODY);
        sendJson(c.res, 200, await saveText(await scopeOf(c, true), b.path, b.text, b.etag));
      }),
    },
    {
      // «Instrucciones»: the two instruction files at the folder's root, as they are.
      method: 'GET', path: `${base}/instructions`, access: 'session',
      handler: fsGuard(async (c) => {
        const s = await scopeOf(c, false);
        sendJson(c.res, 200, { writable: s.writable, files: await readInstructions(files(s)) });
      }),
    },
    {
      // One or both at once, every tag checked before anything is written, each through «Guardar».
      method: 'POST', path: `${base}/instructions`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(InstructionsWriteSchema, WRITE_BODY * 2);
        const s = await scopeOf(c, true);
        sendJson(c.res, 200, await writeInstructions(b.writes, { look: () => readInstructions(files(s)), save: (name, text, etag) => saveText(s, name, text, etag) }));
      }),
    },
    {
      // «Sustituirlo por una copia»: a link becomes a plain file with the text it showed (none
      // when its target is never read: out of the folder, to nothing, forbidden), renamed over the link.
      method: 'POST', path: `${base}/instructions/copy`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(InstructionsCopySchema);
        const s = await scopeOf(c, true);
        const f = files(s);
        const now = fileOf(await readInstructions(f), b.name);
        if (now.kind !== 'link' || now.etag !== b.etag) { sendJson(c.res, 200, { conflict: true }); return; }
        if (!linkCopiable(now)) throw new HttpError(415, now.unread === 'folder' ? 'not-a-file' : 'not-text');
        let r;
        try { r = await f.replaceLink(b.name, now.text ?? ''); } catch (e) {
          if (e instanceof FilesError && (e.message === 'not-a-link' || e.message === 'changed')) { sendJson(c.res, 200, { conflict: true }); return; }
          throw e;
        }
        void deps.wrote?.after(s.root, b.name);
        sendJson(c.res, 200, r);
      }),
    },
    {
      // «Buscar en el proyecto» (spec 6): text in the files the tree shows, in a worker thread.
      method: 'GET', path: `${base}/fs/search`, access: 'session',
      handler: fsGuard(async (c) => {
        const q = c.url.searchParams;
        const s = await scopeOf(c, false);
        const flag = (k: string) => q.get(k) === '1';
        const ac = new AbortController();
        // The page went away (a new search typed, the panel closed): its worker stops.
        c.res.once('close', () => { if (!c.res.writableFinished) ac.abort(); });
        try {
          const r = await searchProject(s.root, q.get('q') ?? '', { matchCase: flag('case'), wholeWord: flag('word'), regex: flag('regex') }, { forbidden: s.viewOnly?.forbidden ?? deps.forbidden, showHidden: flag('hidden'), env: deps.env ?? process.env, ...(deps.home ? { home: deps.home } : {}), signal: ac.signal, ...(deps.searchLimits ? { limits: deps.searchLimits } : {}) });
          sendJson(c.res, 200, r);
        } catch (e) {
          if (e instanceof QueryError) throw new HttpError(400, e.message);
          if (e instanceof BusyError) throw new HttpError(429, 'busy');
          throw e;
        }
      }),
    },
    {
      // «Reemplazar» and «Reemplazar todos» in the project (spec 6): each file as «Guardar» saves it.
      method: 'POST', path: `${base}/fs/replace-text`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(ReplaceTextSchema);
        const s = await scopeOf(c, true);
        const f = files(s);
        try {
          const results = await replaceInFiles(b.files, b.query, b.options, b.replacement, {
            read: (rel) => f.read(rel),
            save: (rel, text, etag) => saveText(s, rel, text, etag),
            isLink: (rel) => isLinkIn(s.root, rel),
          }, deps.searchLimits ? { limits: deps.searchLimits } : {});
          sendJson(c.res, 200, { results });
        } catch (e) {
          if (e instanceof QueryError) throw new HttpError(400, e.message);
          // Searches and replaces share the places for their worker threads (MAX_RUNNING).
          if (e instanceof BusyError) throw new HttpError(429, 'busy');
          throw e;
        }
      }),
    },
    { method: 'POST', path: `${base}/fs/mkdir`, access: 'session', handler: fsGuard(async (c) => { const b = await c.body(PathSchema); await files(await scopeOf(c, true)).mkdir(b.path); sendEmpty(c.res, 204); }) },
    { method: 'POST', path: `${base}/fs/rename`, access: 'session', handler: fsGuard(async (c) => { const b = await c.body(RenameSchema); await files(await scopeOf(c, true)).rename(b.from, b.to); sendEmpty(c.res, 204); }) },
    {
      method: 'POST', path: `${base}/fs/remove`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(PathSchema);
        const s = await scopeOf(c, true);
        const f = files(s);
        // In Battuta's trash for 7 days, listed in Ajustes › Papelera, restorable after a restart:
        // its entry is on disk before it moves, so a stop midway never leaves it unlisted.
        const plan = await f.trashPlan(b.path, 'remove');
        const { id } = await deps.trash.keep(`${s.root}/${plan.path}`, [{ from: join(s.root, plan.path), to: plan.trashPath }], s.root, () => f.remove(b.path, plan.trashPath));
        // Nothing reached the trash (a link to nothing, gone meanwhile): no entry, no Deshacer.
        if (!id) throw new HttpError(404, 'not-found');
        sendJson(c.res, 200, { id });
      }),
    },
    {
      method: 'POST', path: `${base}/fs/restore`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(RestoreSchema);
        await scopeOf(c, true);
        if (!(await deps.trash.restore(b.id))) throw new HttpError(404, 'not-found');
        sendEmpty(c.res, 204);
      }),
    },
    { method: 'GET', path: `${base}/git/status`, access: 'session', handler: async (c) => { const s = await scopeOf(c, false); try { sendJson(c.res, 200, { writable: s.writable, ...(await git.status(s.root)), ...(await runnersView(s.root)), push: await pushes.view(s.root) }); } catch { sendJson(c.res, 409, { error: 'not-a-repo' }); } } },
    {
      // «Confiar en este repositorio»: for exactly the fingerprint the person was shown;
      // a repository that changed since is asked again (409 changed).
      method: 'POST', path: `${base}/git/trust`, access: 'session',
      handler: async (c) => {
        const b = await c.body(TrustSchema);
        const s = await scopeOf(c, true);
        const r = await repoRunners(s.root).catch(() => null);
        if (!r || r.fingerprint !== b.fingerprint) throw new HttpError(409, 'changed');
        if (!deps.repoTrust) throw new HttpError(404, 'not-found');
        await deps.repoTrust.decide(r.repo, r.fingerprint, b.trust);
        sendEmpty(c.res, 204);
      },
    },
    { method: 'GET', path: `${base}/git/log`, access: 'session', handler: async (c) => sendJson(c.res, 200, await git.log((await scopeOf(c, false)).root)) },
    { method: 'GET', path: `${base}/git/branches`, access: 'session', handler: async (c) => sendJson(c.res, 200, await git.branches((await scopeOf(c, false)).root)) },
    {
      // «Cambios» in a picture: the version of the last commit, with the checks of fs/view
      // on the path as committed (Files.viewHead) and served the same way. Only a picture.
      method: 'GET', path: `${base}/git/view`, access: 'session',
      handler: fsGuard(async (c) => {
        const f = await files(await scopeOf(c, false)).viewHead(c.url.searchParams.get('path') ?? '');
        await sendFile(c, viewHeaders(f.type), f);
      }),
    },
    { method: 'GET', path: `${base}/git/diff`, access: 'session', handler: async (c) => gitDone(c, await git.diffFile((await scopeOf(c, false)).root, c.url.searchParams.get('path') ?? '', c.url.searchParams.get('staged') === '1')) },
    // The writes: done only in a repository its person trusts; refused before git runs otherwise.
    { method: 'POST', path: `${base}/git/stage`, access: 'session', handler: async (c) => { const b = await c.body(PathsSchema); const { root } = await scopeOf(c, true); await write(c, root, () => git.stage(root, b.paths)); } },
    { method: 'POST', path: `${base}/git/unstage`, access: 'session', handler: async (c) => { const b = await c.body(PathsSchema); const { root } = await scopeOf(c, true); await write(c, root, () => git.unstage(root, b.paths)); } },
    { method: 'POST', path: `${base}/git/discard`, access: 'session', handler: async (c) => { const b = await c.body(PathsSchema); const { root } = await scopeOf(c, true); await write(c, root, () => git.discard(root, b.paths)); } },
    { method: 'POST', path: `${base}/git/commit`, access: 'session', handler: async (c) => { const b = await c.body(CommitSchema); const { root } = await scopeOf(c, true); await write(c, root, () => git.commit(root, b.message, deps.gitEnv?.())); } },
    { method: 'POST', path: `${base}/git/switch`, access: 'session', handler: async (c) => { const b = await c.body(SwitchSchema); const { root } = await scopeOf(c, true); await write(c, root, () => git.switchBranch(root, b.name, b.create)); } },
    { method: 'POST', path: `${base}/git/delete-branch`, access: 'session', handler: async (c) => { const b = await c.body(DeleteBranchSchema); const { root } = await scopeOf(c, true); await write(c, root, () => git.deleteBranch(root, b.name)); } },
    {
      // «Iniciar git»: what it would do in this panel's project folder, for its dialog.
      method: 'GET', path: `${base}/git/init`, access: 'session',
      handler: async (c) => {
        const folder = await deps.init.target(c.params.kind!, c.params.sid!);
        if (!folder) throw new HttpError(403, 'read-only');
        const plan = await planInit(folder, { forbidden: deps.forbidden, ...(deps.gitEnv ? { gitEnv: deps.gitEnv() } : {}) });
        sendJson(c.res, 200, { ...plan, busyBy: deps.init.busyBy(folder), lastIdentity: deps.init.lastIdentity() });
      },
    },
    {
      method: 'POST', path: `${base}/git/init`, access: 'session',
      handler: async (c) => {
        const b = await c.body(InitSchema);
        const folder = await deps.init.target(c.params.kind!, c.params.sid!);
        if (!folder) throw new HttpError(403, 'read-only');
        // Not while a session works there: its half-written files would go into the first commit.
        const by = deps.init.busyBy(folder);
        if (by !== null) { sendJson(c.res, 409, { error: 'busy', by }); return; }
        const r = await initRepo(folder, { forbidden: deps.forbidden, ...(b.identity ? { identity: b.identity } : {}), ...(deps.gitEnv ? { gitEnv: deps.gitEnv() } : {}), confirmBig: !!b.confirmBig, confirmSecrets: !!b.confirmSecrets, busy: () => deps.init.busyBy(folder) !== null });
        if (!r.ok) { sendJson(c.res, r.error === 'bad-identity' ? 400 : 409, { error: r.error, ...(r.detail ? { detail: r.detail } : {}) }); return; }
        // Made by Battuta: born trusted.
        await bornTrusted(folder);
        await deps.init.done(folder, b.identity ? { name: b.identity.name.trim(), email: b.identity.email.trim() } : null);
        sendJson(c.res, 200, { ok: true });
      },
    },
    ...(['fetch', 'pull', 'push'] as const).map((op): Route => ({
      method: 'POST', path: `${base}/git/${op}`, access: 'session',
      handler: async (c) => {
        await c.body(Empty);
        const { root } = await scopeOf(c, op !== 'fetch');
        const personEnv = deps.gitEnv?.();
        const personConfig = personEnv ? entriesOf(personEnv) : undefined;
        // «Subir» in a trusted repository: with its hooks, as git does, in the background.
        // «Subir»: in a trusted repository with its hooks, as git does (push-jobs.ts); else as before.
        if (op === 'push') { const a = await pushes.push(root, deps.repoTrust); sendJson(c.res, a.status, a.body); return; }
        const r = op === 'fetch' ? await git.fetch(root, personConfig, personEnv?.GH_CONFIG_DIR) : await git.pull(root, personConfig, personEnv?.GH_CONFIG_DIR);
        // The usual reasons (the remote ahead, both sides with their own commits, no access…): said by
        // the page in words, with a way out; git's last lines kept for «Detalle».
        const why = r.ok ? null : syncFailure(r.err);
        if (why) { sendJson(c.res, 409, { error: why, detail: r.err.trim().split('\n').slice(-6).join('\n') }); return; }
        gitDone(c, r);
      },
    })),
    {
      method: 'POST', path: '/api/clone', access: 'session',
      handler: async (c) => {
        const b = await c.body(CloneSchema);
        // The destination (and so the folder it lives in) never in or under a forbidden place, as
        // given or through its links, whatever the case (spec 6): nothing is made.
        if (isAbsolute(b.dest) && await forbiddenPlace(b.dest, deps.forbidden)) throw new HttpError(400, 'forbidden');
        // Nor its source, when it is a folder of this computer: a «clone» of ~/.claude would copy it out.
        const source = localSource(b.url);
        if (source !== null && await forbiddenPlace(source, deps.forbidden)) throw new HttpError(400, 'forbidden');
        const gitEnv = deps.gitEnv?.();
        const r = await clone(b.url, b.dest, (line) => deps.hub.publish('clone-progress', { dest: b.dest, line }), gitEnv ? entriesOf(gitEnv) : undefined, gitEnv?.GH_CONFIG_DIR);
        // Cloned by Battuta: born trusted.
        if (r.ok) await bornTrusted(b.dest);
        if (r.ok) sendJson(c.res, 200, { ok: true });
        else sendJson(c.res, 409, { error: r.error, detail: r.detail });
      },
    },
    { method: 'GET', path: '/api/clone/gh-repos', access: 'session', handler: async (c) => sendJson(c.res, 200, { repos: deps.gitEnv ? null : await ghRepos() }) },
  ];
}
