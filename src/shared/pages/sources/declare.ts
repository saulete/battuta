import { isObj } from '../check.ts';
import type { PageData, SourceData } from '../types.ts';

/**
 * The sources a page reads (spec 6, «Páginas»): each one an id the recipe's blocks name, a kind (a
 * file of the project, a tool of one of the person's connectors, a web address or a program), where its rows come from, its date column, the zone its days are
 * counted in, and what its amounts are (their currency, and whether they carry VAT). A program of
 * the project can be one too. Battuta reads
 * each one and keeps its rows in `data.sources[id]`; nothing here reads anything.
 */

export const SOURCE_KINDS = ['file', 'connector', 'http', 'script'] as const;
export type SourceKind = typeof SOURCE_KINDS[number];
export const VAT = ['included', 'excluded', 'none'] as const;

/** What an amount is: its currency (ISO 4217) and whether its figures carry VAT; with VAT, at what rate it can be taken off. */
export interface Unit { unit: string; vat?: typeof VAT[number]; vat_rate?: number }

/** How an answer becomes rows: where its list is, and each column's path, type and reading. */
export interface RowsMap {
  format?: 'json' | 'csv' | 'tsv';
  at?: string;
  columns?: { name: string; at?: string; type?: 'text' | 'number' | 'date'; parse?: string }[];
}

/** A connector's tool Battuta calls itself, with its arguments (their dates filled when it reads). */
export interface ConnectorCall { connector: string; tool: string; arguments?: Record<string, unknown> }

/**
 * A web address Battuta asks itself (`kind: "http"`): GET or POST, its headers and body. A key is
 * named, never written: `{{secret:holded}}` in a header's value is the one the person keeps in
 * Battuta's secret store for that address's origin.
 */
export interface HttpRequest { method?: 'GET' | 'POST'; url: string; headers?: Record<string, string>; body?: unknown }

/** More pages of the same answer: a number in the address (`param`, from `start`), or the next address at a path of the answer (`next`). At most 50. */
export interface HttpPages { param?: string; start?: number; next?: string; max?: number }
export const MAX_PAGES = 50;

/**
 * A program of the project Battuta runs itself (`kind: "script"`): its command as a list, never
 * through a shell (`["python3", "scripts/holded.py", "{{year_start}}"]`), and what it prints (JSON or
 * CSV) is its answer. A key goes in `env` only, named (`{ "HOLDED_KEY": "{{secret:holded}}" }`): the
 * person types it once on the card, Battuta keeps it and hands it to the program in that variable.
 */
export interface ScriptRun { command: string[]; env?: Record<string, string> }

/** A key named in a header's value, or a script's variable: `{{secret:<name>}}`. */
export const SECRET_REF = /\{\{\s*secret:([A-Za-z0-9_-]{1,40})\s*\}\}/g;
const namedIn = (values: Record<string, unknown> | undefined): string[] =>
  [...new Set(Object.values(values ?? {}).flatMap((v) => (typeof v === 'string' ? [...v.matchAll(SECRET_REF)].map((m) => m[1]!) : [])))];
export const secretsOf = (r: Pick<HttpRequest, 'headers'> | undefined): string[] => namedIn(r?.headers);
export const scriptSecretsOf = (r: Pick<ScriptRun, 'env'> | undefined): string[] => namedIn(r?.env);

/** How old, in minutes, a source that calls out may be before opening its page reads it again: an hour unless said, never under five. */
export const MAX_AGE = { default: 60, floor: 5, ceiling: 7 * 24 * 60 } as const;
export const maxAgeOf = (s: Partial<SourceDecl>): number =>
  Math.min(MAX_AGE.ceiling, Math.max(MAX_AGE.floor, typeof s.max_age === 'number' && Number.isFinite(s.max_age) ? s.max_age : MAX_AGE.default));

export interface SourceDecl {
  id: string;
  kind: SourceKind;
  label?: string;
  system?: string;
  /** The one sentence the person reads before allowing it («Lee la hoja de ventas»). */
  says?: string;
  date?: string;
  time_zone?: string;
  units?: Record<string, Unit>;
  /** A file: its path in the session's folder or its project, and a workbook's sheet. */
  file?: string;
  sheet?: string;
  rows?: RowsMap;
  /** A connector: the tool it calls, which the person approves once, and how old its rows may be. */
  call?: ConnectorCall;
  max_age?: number;
  /** A web address: the request, and its pages. */
  request?: HttpRequest;
  pages?: HttpPages;
  /** A program: its command and the keys it gets in its variables. */
  run?: ScriptRun;
}

/** The id an old page's one sheet is read under. */
export const LEGACY_SOURCE = 'sheet';

/** The fields a source may have, by kind (what every kind shares, and its own). */
export const SOURCE_FIELDS: Record<SourceKind, readonly string[]> = {
  file: ['id', 'kind', 'label', 'system', 'says', 'date', 'time_zone', 'units', 'file', 'sheet', 'rows'],
  connector: ['id', 'kind', 'label', 'system', 'says', 'date', 'time_zone', 'units', 'call', 'rows', 'max_age'],
  http: ['id', 'kind', 'label', 'system', 'says', 'date', 'time_zone', 'units', 'request', 'pages', 'rows', 'max_age'],
  script: ['id', 'kind', 'label', 'system', 'says', 'date', 'time_zone', 'units', 'run', 'rows', 'max_age'],
};

/** Whether a source calls out of the project (a connector, a web address, a program): it is approved once, and read again only after its `max_age`. */
export const callsOut = (s: Pick<SourceDecl, 'kind'>): boolean => s.kind !== 'file';

/**
 * The sources a recipe declares, as far as they can be read: `sources`, or the `source` and `date` of a
 * page of one sheet, read as one file source. One without an id or a kind is left out (its warning
 * says why).
 */
export function sourcesOf(recipe: unknown): SourceDecl[] {
  if (!isObj(recipe)) return [];
  if (Array.isArray(recipe.sources)) {
    return recipe.sources.filter((s): s is SourceDecl => isObj(s) && typeof s.id === 'string' && !!s.id && (SOURCE_KINDS as readonly unknown[]).includes(s.kind));
  }
  const src = recipe.source;
  if (!isObj(src) || typeof src.file !== 'string') return [];
  return [{
    id: LEGACY_SOURCE, kind: 'file', file: src.file,
    ...(typeof src.sheet === 'string' ? { sheet: src.sheet } : {}),
    ...(typeof recipe.date === 'string' ? { date: recipe.date } : {}),
  }];
}

/** Whether a recipe reads its data from sources (new) rather than one sheet (old). */
export const hasSources = (recipe: unknown): boolean => isObj(recipe) && Array.isArray(recipe.sources);

/** A source's rows in a page's data: by its id, or an old page's one sheet. */
export function sourceData(data: PageData | undefined, id: string): SourceData | undefined {
  const own = data?.sources?.[id];
  if (own) return own;
  const sheet = data?.sheet;
  if (id !== LEGACY_SOURCE || !sheet) return undefined;
  return { origin: { kind: 'file', ...sheet.source }, columns: sheet.columns, rows: sheet.rows };
}
