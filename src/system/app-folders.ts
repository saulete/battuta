import { lstat, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { delimiter, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { AppKit, AppManifest, AppServer } from '../core/apps/index.ts';
import type { Lang } from '../shared/i18n/t.ts';

/**
 * The folders the installation names for its apps (`BATTUTA_APP_PATHS`, absolute, separated as in
 * PATH; and an extension's `apps`), read from the disk. Only whoever administers the installation
 * names them: nothing in the page adds one. Each must be a real folder outside the data folder and
 * the projects folder, and every entry its manifest names must be inside it by its real path.
 */

export interface FoundApp {
  folder: string;
  manifest: AppManifest;
  /** Its entries by their real paths. */
  server?: string;
  page?: string;
  messages?: string;
  templates?: string;
  views?: string;
}

const inside =(p: string, folder: string) => { const a = resolve(p); const b = resolve(folder); return a === b || a.startsWith(b + sep); };

/** The folders named, as written: `BATTUTA_APP_PATHS` first, then the extension's. Relative ones are refused. */
export function namedAppFolders(env: Record<string, string | undefined>, fromExtension: readonly string[] = []): { folders: string[]; refused: { folder: string; problem: string }[] } {
  const named = [...(env.BATTUTA_APP_PATHS ?? '').split(delimiter), ...fromExtension].map((x) => x.trim()).filter(Boolean);
  const folders: string[] = [];
  const refused: { folder: string; problem: string }[] = [];
  for (const f of named) {
    if (!isAbsolute(f)) refused.push({ folder: f, problem: 'it is not an absolute path' });
    else if (!folders.includes(resolve(f))) folders.push(resolve(f));
  }
  return { folders, refused };
}

async function entry(folder: string, rel: string | undefined, what: string): Promise<string | undefined> {
  if (!rel) return undefined;
  let real: string;
  try { real = await realpath(join(folder, rel)); } catch { throw new Error(`its ${what} ${rel} is not there`); }
  if (!inside(real, folder) || real === folder) throw new Error(`its ${what} ${rel} leads outside its folder`);
  return real;
}

/**
 * Reads one app's folder: its real path, its manifest (named `manifestFile`, checked by `check`) and its
 * entries. `outside`: places an app folder may not be in (the data folder, the projects folder).
 */
export async function readAppFolder(named: string, o: { manifestFile: string; check: (raw: unknown) => AppManifest | string; outside: readonly string[] }): Promise<FoundApp> {
  let folder: string;
  try { folder = await realpath(named); } catch { throw new Error('the folder is not there'); }
  if (!(await stat(folder)).isDirectory()) throw new Error('it is not a folder');
  for (const place of o.outside) {
    const real = await realpath(place).catch(() => resolve(place));
    if (inside(folder, real) || inside(real, folder)) throw new Error('it is inside the data folder or the projects folder, or holds one of them');
  }
  let raw: unknown;
  try { raw = JSON.parse(await readFile(join(folder, o.manifestFile), 'utf8')); } catch { throw new Error(`it has no readable ${o.manifestFile}`); }
  const manifest = o.check(raw);
  if (typeof manifest === 'string') throw new Error(manifest);
  const server = await entry(folder, manifest.server, 'server entry');
  const page = await entry(folder, manifest.page, 'page entry');
  const messages = await entry(folder, manifest.messages, 'messages folder');
  const templates = await entry(folder, manifest.templates, 'templates module');
  const views = await entry(folder, manifest.views, 'views module');
  return {
    folder, manifest, ...(server ? { server } : {}), ...(page ? { page } : {}), ...(messages ? { messages } : {}),
    ...(templates && views ? { templates, views } : {}),
  };
}

/** Its templates module's `templates` and `texts`, as it exports them (checked where they are added). */
export async function readAppTemplates(app: FoundApp): Promise<{ templates: unknown; texts: unknown } | null> {
  if (!app.templates) return null;
  const mod = await import(pathToFileURL(app.templates).href) as { templates?: unknown; texts?: unknown };
  return { templates: mod.templates, texts: mod.texts };
}

/** Its texts in both languages; every top-level key must start with its id. */
export async function readAppMessages(app: FoundApp): Promise<Record<Lang, Record<string, unknown>>> {
  const out = { es: {}, en: {} } as Record<Lang, Record<string, unknown>>;
  if (!app.messages) return out;
  for (const lang of ['es', 'en'] as const) {
    const file = join(app.messages, `${lang}.json`);
    if (!inside(await realpath(file).catch(() => file), app.folder)) throw new Error(`its ${lang}.json leads outside its folder`);
    let dict: unknown;
    try { dict = JSON.parse(await readFile(file, 'utf8')); } catch { throw new Error(`its messages have no readable ${lang}.json`); }
    if (!dict || typeof dict !== 'object' || Array.isArray(dict)) throw new Error(`its ${lang}.json is not an object`);
    const bad = Object.keys(dict).find((k) => !k.startsWith(app.manifest.id.replace(/-/g, '')) && !k.startsWith(app.manifest.id));
    if (bad) throw new Error(`its ${lang}.json has the key «${bad}», which does not start with its id`);
    out[lang] = dict as Record<string, unknown>;
  }
  return out;
}

/** Far above a path; a bigger `project` file is not one. */
const PROJECT_FILE_MAX = 8192;

/** The name of a case's folder (the case ids of the app that kept them). */
const CASE_FOLDER = /^[A-Za-z0-9_-]{1,80}$/;

const missing = (e: unknown) => (e as NodeJS.ErrnoException)?.code === 'ENOENT';

/**
 * The projects an app that came with Battuta before the contract left named in its data folder
 * (src/core/apps/seed.ts): each case folder of `<data>/<id>/` (a real folder named as a case id) keeps
 * its project's absolute path in `project`. Null only when there is no such data folder; a case
 * without `project`, or one that is not one absolute path on one line, is skipped; nothing is
 * written. A case that cannot be read otherwise is never left out unseen: the others are read all the
 * same, and `failure` says the first error (null: all read). Throws when the folder itself cannot be.
 */
export async function formerAppProjects(dataRoot: string, id: string): Promise<{ projects: string[]; failure: Error | null } | null> {
  const base = join(dataRoot, id);
  let st;
  try { st = await stat(base); } catch (e) { if (missing(e)) return null; throw e; }
  if (!st.isDirectory()) return null;
  const projects: string[] = [];
  let failure: Error | null = null;
  for (const e of await readdir(base, { withFileTypes: true })) {
    if (!e.isDirectory() || !CASE_FOLDER.test(e.name)) continue;
    const file = join(base, e.name, 'project');
    try {
      const f = await lstat(file);
      if (!f.isFile() || f.size > PROJECT_FILE_MAX) continue;
      const path = await readFile(file, 'utf8');
      if (path && path.length <= 4096 && isAbsolute(path) && !/[\r\n\0]/.test(path)) projects.push(path);
    } catch (err) {
      if (!missing(err)) failure ??= err instanceof Error ? err : new Error(String(err));
    }
  }
  return { projects, failure };
}

/** Runs its server entry's `createApp(kit)`: its code runs inside Battuta from here on. */
export async function startAppServer(app: FoundApp, kit: AppKit): Promise<AppServer> {
  if (!app.server) return {};
  const mod = await import(pathToFileURL(app.server).href) as { createApp?: unknown };
  if (typeof mod.createApp !== 'function') throw new Error(`its server entry ${relative(app.folder, app.server)} does not export createApp`);
  const made = await (mod.createApp as (k: AppKit) => unknown)(kit);
  if (!made || typeof made !== 'object') throw new Error('its createApp did not return an object');
  return made as AppServer;
}
