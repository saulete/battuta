import { z } from 'zod';
import type { FoundGit } from '../../system/git-bin.ts';
import { GIT_MAC_TOOLS } from '../../shared/api.ts';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { HttpError, sendJson, type Route, type Ctx } from '../http.ts';
import { Files, FilesError, MAX_READ, MAX_VIEW, type OpenFile } from '../../system/files.ts';
import { HEAD_BYTES, shownAs } from '../../system/file-types.ts';
import { realPathNow } from '../../system/fsinfo.ts';
import { describeVersion, MIN_DAYS, MAX_DAYS, type History, type Version } from '../../system/history.ts';
import type { HistoryUsageView, HistoryVersionView } from '../../shared/api.ts';
import { sendAttachment, sendView, type FileTrash, type ResolveScope } from './panels.ts';

/**
 * Historial (spec 6): the versions of a panel's folder, one to read like a file
 * («Ver», read only) and «Volver a esta», which keeps the version there is first and goes through
 * Files' own check (the version tag): it never overwrites a change made in between.
 */

type VersionView = HistoryVersionView;
/** git's own id of a blob with these bytes (its SHA-1 of «blob <size>\0» and the bytes). */
const blobId = async (f: OpenFile): Promise<string> => { const h = createHash('sha1').update(`blob ${f.size}\0`); for await (const chunk of f.stream) h.update(chunk as Buffer); return h.digest('hex'); };

export interface HistoryDeps {
  store: History;
  resolve: ResolveScope;
  trashDir: string;
  forbidden: string[];
  trash: FileTrash;
  /** A session's name now, or null when it is gone. */
  sessionName: (id: string) => string | null;
  /** The setting, and saving it. */
  days: () => number;
  setDays: (days: number) => Promise<void>;
  /** The projects, to name each folder in Estado (a worktree or a subfolder is named by its own folder). */
  projects: () => Promise<{ path: string; name: string }[]>;
  /** Whether git is there to keep versions with; `macTools`: only macOS's stand-in (system/git-bin.ts). */
  git: () => Promise<FoundGit>;
}

const RestoreSchema = z.object({ etag: z.string().max(200).nullable() });
const DaysSchema = z.object({ days: z.number().int().min(MIN_DAYS).max(MAX_DAYS) });
const VID = /^[A-Za-z0-9_-]{12}$/;

export function historyRoutes(deps: HistoryDeps): Route[] {
  const base = '/api/panel/:kind/:sid/history';
  const scopeOf = async (c: Ctx, write: boolean) => {
    const s = await deps.resolve(c.params.kind!, c.params.sid!);
    if (!s) throw new HttpError(404, 'not-found');
    if (write && !s.writable) throw new HttpError(403, 'read-only');
    return s;
  };
  const view = (v: Version): VersionView => ({
    id: v.id, path: v.path, size: v.size, at: v.at, mtimeMs: v.mtimeMs, why: v.why, ...(v.from ? { from: v.from } : {}),
    by: v.by.kind === 'user' ? { kind: 'user' } : { kind: 'session', id: v.by.id, name: deps.sessionName(v.by.id) ?? v.by.name ?? null },
  });
  const content = async (c: Ctx) => {
    if (!VID.test(c.params.vid ?? '')) throw new HttpError(404, 'not-found');
    const s = await scopeOf(c, false);
    const got = await deps.store.content(s.root, c.params.vid!);
    if (!got) throw new HttpError(404, 'not-found');
    return got;
  };
  const files = (root: string) => new Files(root, join(deps.trashDir, 'files'), deps.forbidden);
  const fsGuard = (fn: (c: Ctx) => Promise<void>) => async (c: Ctx) => {
    try { await fn(c); } catch (e) {
      if (e instanceof FilesError) throw new HttpError(e.message === 'not-found' ? 404 : e.message === 'exists' ? 409 : e.message === 'too-big' ? 413 : 403, e.message);
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') throw new HttpError(404, 'not-found');
      throw e;
    }
  };

  return [
    {
      // The versions of the folder, newest first; of one file with ?path=.
      method: 'GET', path: base, access: 'session',
      handler: async (c) => {
        const s = await scopeOf(c, false);
        const path = c.url.searchParams.get('path');
        if (path !== null && (path.length > 4096 || path.includes('\0'))) throw new HttpError(400, 'invalid');
        const versions = await deps.store.list(s.root, path ?? undefined);
        // Of one file: which version is the file as it is now (its bytes, read through Files' checks).
        let current: string | null = null;
        if (path !== null && versions.length) {
          const now = await files(s.root).raw(path, MAX_VIEW).catch(() => null);
          const blob = now ? await blobId(now).catch(() => null) : null;
          current = versions.find((v) => v.blob === blob)?.id ?? null;
        }
        // No git: nothing is kept, and the panel says why (and, on a Mac, how to get it).
        const g = await deps.git();
        const noGit = g.path ? null : g.macTools ? GIT_MAC_TOOLS : 'missing';
        sendJson(c.res, 200, { versions: versions.map(view), days: deps.days(), current, noGit });
      },
    },
    {
      // A version as Ficheros reads a file: its text, or how its bytes are shown.
      method: 'GET', path: `${base}/:vid/file`, access: 'session',
      handler: async (c) => { const { version, data } = await content(c); sendJson(c.res, 200, { ...describeVersion(version.path, data, MAX_READ, MAX_VIEW), version: view(version) }); },
    },
    {
      // Media for the viewer, with the same closed list of types as Ficheros' own (never text or an archive).
      method: 'GET', path: `${base}/:vid/view`, access: 'session',
      handler: async (c) => {
        const { version, data } = await content(c);
        const shown = data.length <= MAX_VIEW ? shownAs(version.path, data.subarray(0, HEAD_BYTES)) : null;
        if (!shown || shown.kind === 'archive') throw new HttpError(415, 'not-viewable');
        sendView(c.res, shown.type, data);
      },
    },
    {
      method: 'GET', path: `${base}/:vid/raw`, access: 'session',
      handler: async (c) => { const { version, data } = await content(c); sendAttachment(c.res, version.path.split('/').pop() ?? 'file', data); },
    },
    {
      /**
       * «Volver a esta». `etag`: the version tag of the file as the page has it (null: the file is
       * gone, and this one comes back where it was, never over anything). The version there is now
       * is kept first, as a new version; then Files' «Reemplazar» puts this one in, only if the
       * file is still the one with that tag (its previous version also goes to Battuta's trash).
       */
      method: 'POST', path: `${base}/:vid/restore`, access: 'session',
      handler: fsGuard(async (c) => {
        const b = await c.body(RestoreSchema);
        if (!VID.test(c.params.vid ?? '')) throw new HttpError(404, 'not-found');
        const s = await scopeOf(c, true);
        const got = await deps.store.content(s.root, c.params.vid!);
        if (!got) throw new HttpError(404, 'not-found');
        const { version, data } = got;
        const f = files(s.root);
        if (b.etag === null) {
          const path = await f.upload(version.path, data);
          await deps.store.snapshot(s.root, [path], { kind: 'user' }, 'restore', { from: version.id, force: true });
          sendJson(c.res, 200, { path, etag: (await f.read(path)).etag });
          return;
        }
        const now = await f.read(version.path).catch((e: unknown) => (e instanceof FilesError && e.message === 'not-found') || (e as NodeJS.ErrnoException).code === 'ENOENT' ? null : Promise.reject(e));
        if (!now || now.etag !== b.etag) { sendJson(c.res, 200, { conflict: true, etag: now?.etag ?? '' }); return; }
        // The version there is now, kept first (also when it is the same as its last one: the list shows it).
        await deps.store.snapshot(s.root, [version.path], { kind: 'user' }, 'before-restore', { force: true });
        // As «Reemplazar» does: the trash entry is written down before the copy.
        const plan = await f.trashPlan(version.path, 'replace');
        const { id: trashId, result: r } = await deps.trash.keep(`${s.root}/${plan.path}`, [{ from: join(s.root, plan.path), to: plan.trashPath }], s.root, () => f.replace(version.path, data, b.etag!, plan.trashPath));
        if ('conflict' in r) { sendJson(c.res, 200, r); return; }
        await deps.store.snapshot(s.root, [r.path], { kind: 'user' }, 'restore', { from: version.id, force: true });
        sendJson(c.res, 200, { path: r.path, etag: r.etag, trashId });
      }),
    },
    {
      // Estado and Ajustes › Historial: what it takes, per folder and in total, and how long it keeps.
      method: 'GET', path: '/api/history', access: 'session',
      handler: async (c) => {
        const [u, list] = await Promise.all([deps.store.usage(), deps.projects()]);
        // The history knows each folder by its real path; a project may be named through a link.
        const names = new Map<string, string>();
        for (const p of list) names.set((await realPathNow(p.path)) ?? p.path, p.name);
        const out: HistoryUsageView = { days: deps.days(), bytes: u.bytes, complete: u.complete, folders: u.folders.map((x) => ({ ...x, name: names.get(x.path) ?? null })) };
        sendJson(c.res, 200, out);
      },
    },
    {
      method: 'POST', path: '/api/history/settings', access: 'session',
      handler: async (c) => {
        const b = await c.body(DaysSchema);
        await deps.setDays(b.days);
        sendJson(c.res, 200, { days: deps.days() });
      },
    },
  ];
}
