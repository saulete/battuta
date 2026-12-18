import { join } from 'node:path';
import { z } from 'zod';
import type { BattutaTool } from '../../engine/engine.ts';
import { Files, FilesError } from '../../system/files.ts';
import { shownLine } from '../../shared/show-file.ts';
import type { PageRecipe } from '../../shared/pages/types.ts';
import type { PageApp } from '../../shared/pages/template.ts';
import { templates as allTemplates } from '../../shared/pages/templates/index.ts';
import { textsOf } from '../../shared/pages/templates/texts.ts';
import { destination } from '../export-file.ts';
import { sha256, type ExportedFiles } from '../exported-files.ts';
import { KEPT_NOTE, keptOf, type KeptResult } from '../show-file.ts';
import { composePage, composedLines, pageName, readAll } from './compose.ts';
import type { SourceDeps } from './sources/index.ts';
import { openPage, writeOpened, type KeptPage } from './open.ts';
import { trySource } from './try-source.ts';

/**
 * «Páginas» (spec 6): `create_page`, Battuta's tool for any session — whatever its assistant — to make
 * a page: a recipe of a template and the data it draws with, written as a `.page.json` file in the
 * session's folder and handed over as show_file does (a card in the chat, a copy in Entregables).
 * The panel reads its sources: files of the project, each read here with show_file's rules, and the
 * ones that call out (a connector's tool, a web address, a program), approved once per page on one
 * card (`try_source` reads one before).
 *
 * A recipe written wrong is still written: each problem is said back with its place, and the page
 * draws it there in red, so the session can fix it and call again with `replace: true`. Only what
 * leaves nothing to draw is refused (no template, no sheet). Like export_file it writes only new
 * files, or again over one it made itself and nobody changed since; in plan mode it writes nothing.
 *
 * Its description names each template in a line, so it weighs little in every session; a template's
 * whole vocabulary comes with `{ guide: "<template>" }`, the same for every assistant. A page is named
 * by its title: it is the line it is handed over with.
 */

export const CREATE_PAGE_NOTE = 'When the user wants a dashboard of spreadsheets or files of the project (figures, charts and tables that filter, several sources crossed), make it a page with Battuta\'s tool create_page (load it with ToolSearch "select:mcp__battuta__create_page" if it is not loaded): Battuta draws it with its own look, keeps it in Entregables, brings its data up to date when a source changes, and offers it as one HTML file that opens without a network.';

const Input = z.object({
  path: z.string().min(1).max(4096).optional(),
  recipe: z.record(z.string(), z.unknown()).optional(),
  replace: z.boolean().optional(),
  guide: z.string().max(80).optional(),
  /** A page the user already has, by its title, its file or its id: its place, its recipe and its guide. */
  open: z.string().min(1).max(4096).optional(),
  /** Its id, from `open`: with `recipe` and `replace: true`, written back where it lives. */
  page: z.string().min(1).max(100).optional(),
  /** One source, as it goes in `sources`, read once to see what it brings; nothing is written. */
  try_source: z.record(z.string(), z.unknown()).optional(),
});


export interface CreatePageDeps extends SourceDeps {
  where: () => { cwd: string; projectPath: string; permissionMode: string } | null;
  /** The files this tool and export_file wrote: `replace` only goes over one of them, unchanged. */
  registry: ExportedFiles;
  toTrash: (abs: string, root: string) => Promise<unknown>;
  deliver?: (shown: { abs: string; cwd: string; projectPath: string; caption: string }) => Promise<KeptResult>;
  /** This person's delivered pages, to change one from any session; absent, `open` and `page` find none. */
  pages?: () => Promise<KeptPage[]>;
  /**
   * Whether an application's module is on: only its templates are offered, guided and written (an
   * installed app's wait for its module). Absent, every template.
   */
  appOn?: (app: PageApp) => boolean;
}

const no = (text: string) => ({ text: `Not written: ${text}.`, isError: true as const });

export function createPageTool(d: CreatePageDeps): BattutaTool {
  // Asked on every call: an application turned off while the session is open takes its templates with it.
  const templatesNow = () => allTemplates().filter((t) => d.appOn?.(t.app) ?? true);
  const templates = templatesNow();
  return {
    name: 'create_page',
    description: [
      'Makes a page: Battuta draws it in the user\'s chat and in Entregables with Battuta\'s look and theme, inside a closed box (no network), keeps every version, brings its data up to date when a source changes, and lets the user download it as one HTML file that opens without a network.',
      `Templates: ${templates.map((t) => textsOf(t.name)?.line ?? t.name).join(' ')}`,
      'First call it with { guide: "<template>" } alone: it answers with that template\'s whole recipe, and writes nothing.',
      'Then `path`: the file to write in this session\'s folder, ending in .page.json (it must not exist yet, unless `replace: true` and this tool made it), and `recipe`: what to draw, named by its `title`.',
      'Mistakes in the recipe do not stop it: each one is said back with its place, and drawn there; fix them and call again with `replace: true`.',
      '{ try_source: <one source, as in `sources`> } reads it once and answers with its columns and first rows (and, for a connector, what it answered), so you can write its `rows`; it writes nothing. The user approves the sources of a page that call out (a connector, a web address, a program) once per page, on one card with all the new ones; what they approve is the connector\'s tool, the web origin (a POST, its whole request) or the program as it is; a program of the project (`python3 scripts/x.py`, `node scripts/x.mjs`, `sh scripts/x.sh`, with no option before the file, or `./x` whose #! line is only an interpreter) takes other arguments or dates without asking, any other command is approved exact, and a changed program asks again.',
      'To change a page the user already has (from any session, in any folder): { open: "<its title, file or id>" } gives its place, its recipe and its guide, and writes nothing; then { page: "<its id>", recipe, replace: true } writes it back as a new version of the same page.',
    ].join(' '),
    shape: Input.shape,
    run: async (args) => {
      const parsed = Input.safeParse(args);
      if (!parsed.success) return no(parsed.error.issues.slice(0, 3).map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; '));
      const a = parsed.data;
      const known = templatesNow();
      const templateOf = (name: unknown) => known.find((t) => t.name === name);
      const templateNames = () => known.map((t) => t.name);
      // The pages it may find: of the templates it has, and one an app keeps per project only from that project.
      const opened = { ...d, pages: d.pages ?? (async () => []), templates: known, here: () => d.where()?.projectPath ?? null };
      // Reading a template's vocabulary writes nothing: also in plan mode.
      if (a.guide !== undefined) {
        const t = templateOf(a.guide) && textsOf(a.guide);
        return t ? t.guide : { text: `there is no template «${a.guide}»; the templates are: ${templateNames().join(', ')}.`, isError: true };
      }
      // Finding a page the user has reads only: also in plan mode.
      if (a.open !== undefined) return openPage(opened, a.open);
      const w = d.where();
      if (!w) return { text: 'Battuta cannot write files for this session right now.', isError: true };
      // Trying a source reads only: also in plan mode.
      if (a.try_source !== undefined) return trySource(d, w, a.try_source, typeof a.recipe?.time_zone === 'string' ? a.recipe.time_zone : undefined);
      if (w.permissionMode === 'plan') return no('this session is in plan mode, where nothing is written. Say in the plan that you will make the page with create_page');
      if (a.page !== undefined) {
        if (!a.recipe) return no('give the whole `recipe` with `page`');
        if (!a.replace) return no('`page` writes over a page the user has: give `replace: true`');
        return writeOpened(opened, a.page, a.recipe as PageRecipe);
      }
      if (!a.path || !a.recipe) return no('give `path` and `recipe`, or `guide` with a template\'s name to read its vocabulary');
      const recipe = a.recipe as PageRecipe;
      if (!templateOf(recipe.template)) return no(`\`recipe.template\` must be one of: ${templateNames().join(', ')}`);
      const dest = destination(a.path, w.cwd, 'page.json');
      if (!dest.ok) return no(dest.error === 'extension' ? 'the file\'s name must end in .page.json' : dest.error === 'outside' ? 'create_page writes only inside this session\'s folder' : 'that name cannot be used (a name Windows keeps, a name starting with a dot, or characters such as < > : " | ? *)');
      const files = new Files(w.cwd, d.trashDir, d.forbidden);
      let replaces: { abs: string; sha: string } | null = null;
      try {
        const at = await files.entryAt(dest.rel);
        if (at) {
          if (!at.plain || !a.replace) return no('a file with that name is already there. Choose another name; `replace: true` only writes again over a page this tool made');
          const current = await readAll(files, dest.rel);
          if (!current || !d.registry.owns(at.abs, current)) return no('that file was not made by create_page, or it was changed since. Choose another name, or ask the user before writing over it');
          replaces = { abs: at.abs, sha: sha256(current) };
        }
      } catch (e) {
        if (e instanceof FilesError && (e.message === 'outside' || e.message === 'forbidden')) return no('that place is never written');
        throw e;
      }
      const made = await composePage(d, w, recipe, known);
      if (!made.ok) return no(made.why);
      const { data } = made;
      let written: string;
      try {
        if (replaces) {
          const now = await readAll(files, dest.rel);
          if (!now || sha256(now) !== replaces.sha) return no('that page was changed while it was being made; call again');
          await d.toTrash(replaces.abs, w.cwd);
        }
        written = await files.upload(dest.rel, data);
      } catch (e) {
        if (e instanceof FilesError && ['exists', 'outside', 'forbidden'].includes(e.message)) return no('that file could not be written there');
        if (['EEXIST', 'ENOTDIR', 'EISDIR'].includes((e as NodeJS.ErrnoException).code ?? '')) return no('a part of that path is a file, not a folder');
        throw e;
      }
      await d.registry.record(join(await files.realRoot(), written), data).catch((e: unknown) => console.error('exported-files:', e));
      const abs = join(w.cwd, written);
      const { as: kept, line: copied } = keptOf(d.deliver
        ? await d.deliver({ abs, cwd: w.cwd, projectPath: w.projectPath, caption: pageName(recipe, written) }).catch((e: unknown) => { console.error('deliverables:', e); return 'failed' as const; })
        : 'off', abs);
      const line = shownLine({ scope: 'session', path: written, kind: 'file', size: data.length });
      const { from, said } = composedLines(made);
      return `${line}${copied}\nWritten to ${written}${replaces ? ' (the earlier version is in Battuta\'s trash)' : ''}${from}, and shown to the user in Battuta's chat as a page. No need to give its path again.${said}${KEPT_NOTE[kept]}`;
    },
  };
}
