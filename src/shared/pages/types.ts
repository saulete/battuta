/**
 * A page (spec 6, «Páginas»): a recipe — a template and what to draw with it — and its data, in one
 * `.page.json` file. Battuta validates it, keeps it as a deliverable and draws it in a closed box. The
 * keys are English and fixed; the texts are the person's, in their language.
 */

/**
 * The format of a page file. A newer one is read as far as it goes and said. 2: a page may read
 * several sources (`recipe.sources`, `data.sources`); a page of one sheet (`source`, `data.sheet`) is
 * still written as 1, so a Battuta from before reads it.
 */
export const PAGE_FORMAT = 2;

/** A page file's name ends so: the reader draws it as a page, never as plain JSON. */
export const PAGE_SUFFIX = '.page.json';
export const isPagePath = (path: string): boolean => path.toLowerCase().endsWith(PAGE_SUFFIX);

/**
 * A tab: its blocks, or a whole page of another template inside it (a person's file inside a
 * project's page), whose own tabs are the second level. Never both.
 */
export interface PageTab {
  id: string;
  title: string;
  blocks?: unknown[];
  page?: PageRecipe;
}

/** What every template shares; each template adds its own fields, checked by its own rules. */
export interface PageRecipe {
  template: string;
  title: string;
  subtitle?: string;
  tabs: PageTab[];
  [field: string]: unknown;
}

export type ColumnType = 'number' | 'date' | 'text';
export type Cell = string | number | null;

/**
 * A spreadsheet of the project turned into data: where it came from and when, its columns with their
 * type, and its rows as lists (compact: a sheet of thousands of rows). Dates are `YYYY-MM-DD`, or
 * `YYYY-MM-DDTHH:MM` with a time, as written: a clock time of the place, never moved by a zone.
 */
export interface SheetData {
  source: {
    /** The file as the session named it (in its folder or its project): what a refresh reads again. */
    file: string;
    sheet?: string;
    /** When Battuta read it, and the file's own time, size and content then (ISO, bytes, hex). */
    readAt: string;
    modified: string;
    size: number;
    sha256: string;
  };
  columns: { name: string; type: ColumnType }[];
  rows: Cell[][];
}

/** Where a source's rows came from and when Battuta read them; what a file was then (its time, size and content). */
export interface SourceOrigin {
  kind: 'file' | 'connector' | 'http' | 'script';
  readAt: string;
  /** A connector's: which one and which of its tools. */
  connector?: string;
  tool?: string;
  /** A web address's host: never its path, its query or its headers. */
  host?: string;
  /** A program's: the file of the project it runs (or the program itself), never its arguments or variables. */
  program?: string;
  file?: string;
  sheet?: string;
  modified?: string;
  size?: number;
  sha256?: string;
}

/** One source's rows as a page keeps them: typed columns and rows as lists, like a sheet. */
export interface SourceData {
  origin: SourceOrigin;
  columns: { name: string; type: ColumnType }[];
  rows: Cell[][];
  /** Columns of dates like `05/06/2026` whose order nothing in them told: the order Battuta read them in, said with the source. */
  dateOrder?: { column: string; order: 'dmy' | 'mdy' }[];
}

/**
 * The data a page brings: each source's rows by its id, or the one sheet of a page from before
 * sources. A template that brings its data inside the recipe (a person's file, a project's page) leaves
 * this empty.
 */
export interface PageData {
  sheet?: SheetData;
  sources?: Record<string, SourceData>;
}

export interface PageFile {
  battuta_page: number;
  recipe: PageRecipe;
  data: PageData;
}

/** Why a part of a recipe cannot be drawn as written; the place it is at goes with it. */
export type WarningCode =
  | 'not-page'
  | 'newer-format'
  | 'not-object'
  | 'missing-field'
  | 'unknown-field'
  | 'bad-type'
  | 'bad-value'
  | 'unknown-template'
  | 'too-deep'
  | 'no-tabs'
  | 'duplicate-tab'
  | 'tab-content'
  | 'unknown-block'
  | 'no-sheet'
  | 'unknown-column'
  | 'not-number-column'
  | 'not-date-column'
  | 'bad-time-zone'
  | 'duplicate-source'
  | 'two-sources'
  | 'no-data'
  | 'unknown-source'
  | 'no-source'
  | 'no-date'
  | 'unit-missing'
  | 'unit-mismatch'
  | 'vat-mismatch'
  | 'net-without-rate'
  | 'period-order'
  | 'two-period-filters'
  | 'months-with-period'
  | 'no-hours'
  | 'funnel-grows'
  | 'key-argument'
  | 'bad-placeholder'
  | 'bad-url'
  | 'secret-outside-header'
  | 'script-env';

export interface PageWarning {
  /** Where, as a path in the recipe: `tabs[1].blocks[3].measure.column`. */
  at: string;
  /** The block's own name when it has one (its title), so the person finds it on screen. */
  block?: string;
  code: WarningCode;
  vars?: Record<string, string | number>;
}

/** How deep pages go inside each other: a page, and a page inside one of its tabs. */
export const MAX_DEPTH = 2;
