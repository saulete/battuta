import type { Checker, Obj } from './check.ts';
import type { PageData } from './types.ts';

/**
 * A template of pages (spec 6, «Páginas»): its own folder under `templates/` with what its recipe may
 * say and how that is checked, registered with one line in `templates/index.ts`; its texts for the
 * sessions, with one line in `templates/texts.ts`. The box draws it with its view, registered the same way in the page engine.
 */
/**
 * The applications on pages: the built-in one, a module that needs `pages` (`src/shared/modules.ts`)
 * — Paneles (`dashboards`) follows a business — and each app that brings templates, by its id
 * (docs/spec.md, «Aplicaciones»; an installed app brings its own). A page belongs to the
 * application its template says.
 */
export const BUILT_IN_PAGE_APPS = ['dashboards'] as const;
/** An application's id: a built-in one, or an installed app's. */
export type PageApp = string;

/**
 * A template an installed app brings (its manifest's `templates`): the same, without `app`, which
 * the core says (the app's id). Its module exports `templates` (these) and `texts` (each one's line
 * and guide for the sessions), and takes nothing from the core but types: it runs on the server, in
 * the page and in the box.
 */
export type AppPageTemplate = Omit<PageTemplate, 'app'>;
export type TemplateTexts = Readonly<Record<string, { line: string; guide: string }>>;

export interface PageTemplate {
  /** What a recipe names in `template`. */
  name: string;
  /** The application its pages belong to: where they are listed. Never told by the template's name. */
  app: PageApp;
  /**
   * The data it reads, which Battuta reads before the recipe is checked and again when the page is
   * opened: the recipe's `sources` (or the one sheet of its `source`). Null: the recipe brings its own data.
   */
  source: 'sources' | null;
  /** Its own fields of the recipe, besides `template`, `title`, `subtitle` and `tabs`. */
  fields: readonly string[];
  /** Its own fields of a tab, besides `id`, `title`, `blocks` and `page`. */
  tabFields?: readonly string[];
  /**
   * The columns its recipe uses (pages inside its tabs too): the only ones a page keeps of each
   * source, in its file, its versions and its download. A column the recipe never names never leaves
   * its source.
   */
  columns: (recipe: unknown) => string[];
  /**
   * Its pages hold what one project keeps apart (an app's page of one of its projects): one is found, read and
   * written again from a session only when that session is of the project it was saved in.
   */
  ownProject?: true;
  /** Its checks: the recipe's own fields, a tab's own fields, and each block of a tab (with its tab). */
  rules: (c: Checker, data: PageData) => { page: (r: Obj, at: string) => void; tab?: (t: Obj, at: string) => void; block: (b: unknown, at: string, tab?: Obj) => void };
}
