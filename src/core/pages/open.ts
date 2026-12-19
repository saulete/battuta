import { basename, join, resolve, sep } from 'node:path';
import { Files } from '../../system/files.ts';
import { isObj } from '../../shared/pages/check.ts';
import type { PageRecipe } from '../../shared/pages/types.ts';
import { templates as allTemplates } from '../../shared/pages/templates/index.ts';
import { textsOf } from '../../shared/pages/templates/texts.ts';
import type { PageTemplate } from '../../shared/pages/template.ts';
import { shownLine } from '../../shared/show-file.ts';
import { KEPT_NOTE, keptOf, showFile, type KeptResult } from '../show-file.ts';
import type { ExportedFiles } from '../exported-files.ts';
import { composePage, composedLines, pageName, readAll } from './compose.ts';
import type { SourceDeps } from './sources/index.ts';

/**
 * A page the user already has, changed from any session (spec 6, «Páginas»): `{ open }` finds it
 * among this person's own delivered pages — by its id, its file or its title — and gives its place,
 * its recipe and its template's guide; `{ page, recipe, replace: true }` writes it back where it
 * lives and hands it over again, a new version of the same document in Entregables (and Paneles).
 * The session need not be in the page's folder. A page changed since Battuta last wrote it (by hand,
 * another program) is never written over: the answer says so.
 */

/** The newest showing of one of this person's delivered pages, as their register keeps it. */
export interface KeptPage {
  id: string;
  /** The ids of its earlier showings: an id given before a newer version (a refresh) still finds it. */
  earlier?: string[];
  /** Where the page lives, and the folders it was made in: its sheet is read from there. */
  path: string;
  cwd: string;
  projectPath: string;
  /** The line it was handed over with: its title when its copy says none. */
  caption: string;
  /** Its kept copy's bytes. */
  read: () => Promise<Uint8Array | null>;
}

export interface OpenDeps extends SourceDeps {
  /** This person's pages: never anyone else's. */
  pages: () => Promise<KeptPage[]>;
  registry: ExportedFiles;
  deliver?: (shown: { abs: string; cwd: string; projectPath: string; caption: string }) => Promise<KeptResult>;
  /** The templates this session reads and writes (those of the applications on); absent, all. */
  templates?: readonly PageTemplate[];
  /** The project of the session asking: a page of a template kept to its project is found only from it. */
  here?: () => string | null;
}

/** Who reads: what a page must be for them to find it. Absent, every template, and none kept to a project. */
export type Reader = Pick<OpenDeps, 'templates' | 'here'>;

export interface Found { page: KeptPage; title: string; recipe: PageRecipe }

/** Case, accents, quotes and spaces aside: «Ventas por mes» is «ventas  por MES». */
const plain = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').replace(/[«»"'“”]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/**
 * A page as this reader may know it: of a template they have, and, if its template keeps it to its
 * project, only from a session of that project. Any other is as if it were not there.
 */
export async function readFound(page: KeptPage, r: Reader = {}): Promise<Found | null> {
  const bytes = await page.read().catch(() => null);
  if (!bytes) return null;
  let file: unknown;
  try { file = JSON.parse(new TextDecoder().decode(bytes)); } catch { return null; }
  if (!isObj(file) || !isObj(file.recipe)) return null;
  const template = (r.templates ?? allTemplates()).find((t) => t.name === (file.recipe as PageRecipe).template);
  if (!template) return null;
  const here = template.ownProject ? r.here?.() : undefined;
  if (template.ownProject && (!here || resolve(here) !== resolve(page.projectPath))) return null;
  const recipe = file.recipe as PageRecipe;
  const title = typeof recipe.title === 'string' && recipe.title.trim() ? recipe.title.trim() : page.caption;
  return { page, title, recipe };
}

/** The pages `q` names: by id, then by file, then by the whole title, then by a part of it. */
export async function findPages(pages: KeptPage[], q: string, r: Reader = {}): Promise<Found[]> {
  const read = await knownPages(pages, r);
  const want = plain(q);
  // By its file: compared with «/» on every system (a page's path is the system's own, «\\» on Windows).
  const slashed = (p: string) => p.split(sep).join('/');
  const tail = `/${slashed(q.trim()).replace(/^\.?\//, '')}`;
  const tiers: ((f: Found) => boolean)[] = [
    (f) => f.page.id === q.trim() || !!f.page.earlier?.includes(q.trim()),
    (f) => f.page.path === q.trim() || (q.includes('.page.json') && slashed(f.page.path).endsWith(tail)),
    (f) => plain(f.title) === want,
    (f) => !!want && plain(f.title).includes(want),
  ];
  for (const t of tiers) {
    const hits = read.filter(t);
    if (hits.length) return hits;
  }
  return [];
}

/** Every page this reader may know. */
export async function knownPages(pages: KeptPage[], r: Reader = {}): Promise<Found[]> {
  return (await Promise.all(pages.map((p) => readFound(p, r)))).filter((x) => x !== null);
}

const projectOf = (p: KeptPage) => basename(p.projectPath);
const notFound = (q: string, all: Found[]) =>
  `There is no page of the user's that «${q}» names.${all.length ? ` Their pages: ${all.slice(0, 30).map((f) => `«${f.title}» in ${projectOf(f.page)}`).join('; ')}.` : ' They have none yet.'}`;

/** Where the file is now, and whether Battuta wrote it as it is (create_page or a refresh). */
async function placeOf(d: OpenDeps, page: KeptPage) {
  const found = await showFile({ path: page.path, cwd: page.cwd, projectPath: page.projectPath, forbidden: d.forbidden });
  if (!found.ok) return null;
  const files = new Files(found.scope === 'session' ? page.cwd : page.projectPath, d.trashDir, d.forbidden);
  const entry = await files.entryAt(found.path).catch(() => null);
  const current = entry?.plain ? await readAll(files, found.path) : null;
  return { files, rel: found.path, ours: !!entry && !!current && d.registry.owns(entry.abs, current) };
}

const BY_HAND = 'it was changed by hand (or by another program) since Battuta last wrote it, so nothing is written over it. Tell the user, and ask them what to do before going on';

/** `{ open }`: the page, or the pages to choose from. Reads only. */
export async function openPage(d: OpenDeps, q: string): Promise<string> {
  const all = await d.pages();
  const hits = await findPages(all, q, d);
  if (!hits.length) return notFound(q, await knownPages(all, d));
  if (hits.length > 1) {
    return `${hits.length} pages of the user's match «${q}»:\n${hits.slice(0, 30).map((f) => `- «${f.title}» in ${projectOf(f.page)} (${f.page.path}): create_page { open: "${f.page.id}" }`).join('\n')}\nAsk the user which one they mean, then open it by its id.`;
  }
  const f = hits[0]!;
  const place = await placeOf(d, f.page);
  const state = !place ? '\nIts file is no longer there: it cannot be changed, only made again with create_page { path, recipe }.'
    : !place.ours ? `\nCareful: ${BY_HAND}.` : '';
  return [
    `Page «${f.title}» (id "${f.page.id}") in the project ${projectOf(f.page)}: ${f.page.path}.${state}`,
    `To change it, write the whole recipe again and call create_page { page: "${f.page.id}", recipe, replace: true }: Battuta writes it where it lives and keeps it as a new version of the same page, in Entregables and Paneles. Change only what the user asked for.`,
    'Its recipe now:',
    '```json',
    JSON.stringify(f.recipe, null, 2),
    '```',
    '',
    textsOf(f.recipe.template)?.guide ?? '',
  ].join('\n');
}

/** `{ page, recipe, replace: true }`: written back where it lives, and handed over again. */
export async function writeOpened(d: OpenDeps, id: string, recipe: PageRecipe): Promise<string | { text: string; isError: true }> {
  const no = (text: string) => ({ text: `Not written: ${text}.`, isError: true as const });
  const named = (await d.pages()).find((p) => p.id === id || p.earlier?.includes(id));
  // One this session may not know is not there for it.
  const page = named && (await readFound(named, d)) ? named : undefined;
  if (!page) return no(`there is no page of the user's with the id «${id}»; find it with create_page { open: "<its title>" }`);
  const place = await placeOf(d, page);
  if (!place) return no('its file is no longer there; make it again with create_page { path, recipe }');
  if (!place.ours) return no(BY_HAND);
  const made = await composePage(d, { cwd: page.cwd, projectPath: page.projectPath }, recipe, d.templates);
  if (!made.ok) return no(made.why);
  let etag: string;
  try { etag = (await place.files.read(place.rel)).etag; } catch { return no('its file could not be read'); }
  const done = await place.files.replace(place.rel, made.data, etag);
  if ('conflict' in done) return no('the page was changed while it was being written; call again');
  await d.registry.record(join(await place.files.realRoot(), done.path), made.data).catch((e: unknown) => console.error('exported-files:', e));
  const { as: kept, line: copied } = keptOf(d.deliver
    ? await d.deliver({ abs: page.path, cwd: page.cwd, projectPath: page.projectPath, caption: pageName(recipe, place.rel) }).catch((e: unknown) => { console.error('deliverables:', e); return 'failed' as const; })
    : 'off', page.path);
  const line = shownLine({ scope: page.path.startsWith(page.cwd) && page.cwd !== page.projectPath ? 'session' : 'project', path: place.rel, kind: 'file', size: made.data.length });
  const { from, said } = composedLines(made);
  return `${line}${copied}\nWritten again at ${page.path}${from}: a new version of the same page, in Entregables and Paneles, shown to the user in Battuta's chat.${said}${KEPT_NOTE[kept]}`;
}
