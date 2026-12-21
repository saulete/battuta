import { join, resolve, sep } from 'node:path';
import { z } from 'zod';
import { CONTRACT_VERSION } from '../extension.ts';
import type { DataStore } from '../data-store.ts';
import type { ProjectErase } from '../project-erase/index.ts';
import { reallyInside } from '../../system/real-inside.ts';
import type { StoreOp, StoreSpaceSpec } from '../../shared/data-store.ts';
import type { ExportFormat } from '../../shared/export-formats.ts';
import { makeT, type Lang } from '../../shared/i18n/t.ts';
import { withBattutaContext } from '../../shared/builder-text.ts';
import { validateRecipe } from '../../shared/pages/validate.ts';
import { singleFile } from '../../shared/pages/single-file.ts';
import type { PageRecipe } from '../../shared/pages/types.ts';
import { PdfError, renderPdf } from '../pdf/index.ts';
import { unbranded } from '../pages/index.ts';
import type { IncomingMessage } from 'node:http';
import type { AppRecord } from './record.ts';
import type { AppKit, AppMail, AppManifest, AppSession, AppStore } from './types.ts';

/** A folder name for a project inside the app's folder: one segment, no dots in front, nothing that walks. */
const FOLDER = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,79}$/;

/** The data store as one app sees it: a space outside `app.<id>.` is refused before the store is asked. */
export function appStore(store: DataStore, id: string): AppStore {
  const prefix = `app.${id}.`;
  const mine = (space: string) => { if (typeof space !== 'string' || !space.startsWith(prefix)) throw new Error(`app ${id}: the space ${String(space)} is not under ${prefix}`); };
  return {
    kind: store.kind, backups: store.backups,
    open: async (spec: StoreSpaceSpec) => { mine(spec.name); await store.open(spec); },
    insert: async (ctx, space, records, opts) => { mine(space); return store.insert(ctx, space, records, opts); },
    find: async (ctx, space, query) => { mine(space); return store.find(ctx, space, query); },
    count: async (ctx, space, count) => { mine(space); return store.count(ctx, space, count); },
    update: async (ctx, space, id2, data) => { mine(space); return store.update(ctx, space, id2, data); },
    delete: async (ctx, space, ids) => { mine(space); return store.delete(ctx, space, ids); },
    trim: async (ctx, space, trim) => { mine(space); return store.trim(ctx, space, trim); },
    batch: async (ctx, ops: StoreOp[]) => { for (const op of ops) mine(op.space); return store.batch(ctx, ops); },
    ...(store.checkpoint ? { checkpoint: () => store.checkpoint!() } : {}),
  };
}

/**
 * What the rest of Battuta does for any app (src/wiring/app-services.ts): the kit gives each one only
 * its own part of it (its projects, its folder).
 */
export interface KitServices {
  /** Any session, by id. */
  session(id: string): AppSession | null;
  /** Opens one; `accept` says whether the project Battuta finds for it may be (refused: it goes, 403). */
  startSession(o: { cwd: string; name: string; text: string }, accept: (projectPath: string) => Promise<boolean>): Promise<string>;
  projectsChanged(): void;
  keep(o: { path: string; projectPath: string; caption: string; sessionId: string }): Promise<'kept' | 'off' | 'failed'>;
  versions(projectPath: string): { path: string; read(max: number): Promise<string | null> }[];
  eraseVersions(projectPath: string, paths: string[]): Promise<string[]>;
  /** Erasing projects for good in a folder; null until Battuta can (the sessions and the trash exist). */
  eraser(): ((projectsIn: () => string) => ProjectErase) | null;
  documentText(name: string, bytes: Uint8Array): Promise<string>;
  convert(name: string, bytes: Uint8Array, to: ExportFormat): Promise<Uint8Array>;
  /** The page box's document (`/page-frame`), as built (its engine rewritten by `script`); null when the page was never built. */
  pageFrame(script?: (js: string) => string): Promise<string | null>;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  mail: AppMail;
  http: AppKit['http'];
  /** The language a request is answered in. */
  langOf(req: IncomingMessage): Lang;
}

export interface KitDeps {
  manifest: AppManifest;
  person: { id: string; name: string };
  dataRoot: string;
  store: DataStore | null;
  record: AppRecord;
  projectsFolder: () => string;
  /** Makes a project without git in `parent`, under the folder name given. */
  makeProject: (title: string, parent: string, folder: string) => Promise<{ path: string; id: string }>;
  publish: (type: string, data: unknown) => void;
  on: () => boolean;
  limitsChanged: (projectPath: string) => void;
  services: KitServices;
  now?: () => number;
}

/** A name of the app's own for what it keeps (the id of one of its records): it never looks like a session's own id. */
const AUTHOR = /^[A-Za-z0-9-]{1,80}$/;
const inside = (p: string, folder: string) => { const a = resolve(p); const b = resolve(folder); return a === b || a.startsWith(b + sep); };

/**
 * The kit one app gets: its own folder, store, projects, texts and events, and what the rest of
 * Battuta does for it, only on the projects it owns.
 */
export function makeKit(d: KitDeps): AppKit {
  const { id } = d.manifest;
  const s = d.services;
  const { HttpError } = s.http;
  const owns = (path: string) => { try { return d.record.ownerOf(path) === id; } catch { return false; } };
  const ownProject = (projectPath: string) => { if (!owns(projectPath)) throw new HttpError(403, 'not-its-project'); };
  const ownFile = (projectPath: string, path: string) => { ownProject(projectPath); if (!inside(path, projectPath)) throw new HttpError(403, 'not-its-project'); };
  // What is written may be a link that leads out (`Sondas/enlace -> ../tienda`): what the assistant
  // works in or what is copied must also be inside its projects folder as it really is.
  const ownFolder = () => (d.manifest.projectsFolder ? join(d.projectsFolder(), d.manifest.projectsFolder) : '');
  const reallyOwn = async (projectPath: string, file?: string) => owns(projectPath)
    && await reallyInside(ownFolder(), projectPath) && (file === undefined || await reallyInside(projectPath, file));
  // One eraser per folder the core gives it: its own projects folder, never one the app names.
  let erasing: { from: (projectsIn: () => string) => ProjectErase; made: ProjectErase } | null = null;
  return {
    contract: CONTRACT_VERSION, id, person: d.person,
    dataFolder: join(d.dataRoot, id),
    store: d.store ? appStore(d.store, id) : null,
    projects: {
      create: async (title, folder) => {
        const own = d.manifest.projectsFolder;
        if (!own) throw new Error(`app ${id} owns no projects folder`);
        if (!FOLDER.test(folder) || folder.includes('..')) throw new Error(`app ${id}: «${folder}» is not a folder name`);
        const parent = join(d.projectsFolder(), own);
        // Its own before the folder exists: a stop in between leaves it held, never a plain project.
        await d.record.claim(id, resolve(parent, folder));
        return d.makeProject(title, parent, folder);
      },
      owned: () => d.record.projectsOf(id),
      changed: () => s.projectsChanged(),
    },
    publish: (data) => d.publish(`app.${id}`, data),
    t: (lang: Lang, key, vars) => makeT(lang)(key as never, vars),
    langOf: (req) => s.langOf(req),
    checkPage: (recipe) => validateRecipe(recipe, {}),
    on: d.on,
    limitsChanged: d.limitsChanged,
    now: d.now ?? Date.now,
    z,
    sessions: {
      view: (sessionId) => { const v = s.session(sessionId); return v && owns(v.projectPath) ? v : null; },
      start: async (o) => {
        if (!(await reallyOwn(o.cwd))) throw new HttpError(403, 'not-its-project');
        // The project Battuta finds for that folder (a git repository above it, say) must be its own too.
        const text = o.context ? withBattutaContext(o.text, o.context) : o.text;
        return s.startSession({ cwd: o.cwd, name: o.name, text }, (projectPath) => reallyOwn(projectPath));
      },
    },
    deliverables: {
      keep: async (o) => {
        ownFile(o.projectPath, o.path);
        if (!(await reallyOwn(o.projectPath, o.path))) throw new HttpError(403, 'not-its-project');
        if (o.author !== undefined && !AUTHOR.test(o.author)) throw new HttpError(400, 'invalid', { field: 'author' });
        return s.keep({ path: o.path, projectPath: o.projectPath, caption: o.caption, sessionId: o.author ? `${id}-${o.author}` : id });
      },
      versions: (projectPath) => (owns(projectPath) ? s.versions(projectPath) : []),
      erase: async (projectPath, paths) => { ownProject(projectPath); for (const p of paths) ownFile(projectPath, p); return s.eraseVersions(projectPath, paths); },
    },
    erase: () => {
      const own = d.manifest.projectsFolder;
      const from = s.eraser();
      if (!own || !from) return null;
      if (erasing?.from !== from) erasing = { from, made: from(() => join(d.projectsFolder(), own)) };
      return erasing.made;
    },
    documentText: (name, bytes) => s.documentText(name, bytes),
    convert: (name, bytes, to) => s.convert(name, bytes, to),
    pdf: async (doc) => {
      try { return renderPdf(doc); } catch (e) {
        if (e instanceof PdfError) throw e.code === 'image' ? new HttpError(422, 'image') : new HttpError(413, 'too-big', { why: e.code });
        throw e;
      }
    },
    pageFile: async (recipe, look, data = {}, o = {}) => {
      const warnings = validateRecipe(recipe, data);
      if (warnings.length) throw new HttpError(400, 'invalid', { at: warnings[0]!.at });
      const neutral = makeT(look.lang)('pages.neutral.name');
      const frame = await s.pageFrame(o.neutral ? (js) => unbranded(js, neutral) : undefined);
      if (!frame) throw new HttpError(503, 'no-page-engine');
      return singleFile(frame, { battuta_page: 1, recipe: recipe as PageRecipe, data }, { skin: 'warm', theme: look.theme ?? 'light', lang: look.lang });
    },
    fetch: (url, init) => s.fetch(url, init),
    mail: { accounts: () => s.mail.accounts(), leaveDraft: (o) => s.mail.leaveDraft(o) },
    http: s.http,
  };
}
