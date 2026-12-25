import { isObj } from '../../shared/pages/check.ts';
import type { PageData, PageFile, PageRecipe, PageWarning } from '../../shared/pages/types.ts';
import { callsOut, hasSources, sourcesOf } from '../../shared/pages/sources/index.ts';
import { templates as allTemplates } from '../../shared/pages/templates/index.ts';
import type { PageTemplate } from '../../shared/pages/template.ts';
import { validateRecipe } from '../../shared/pages/validate.ts';
import { keepUsedColumns } from '../../shared/pages/keep-used.ts';
import { warningText } from '../../shared/pages/warning-text.ts';
import { MAX_FILE } from '../../system/history.ts';
import { externalContent } from '../../shared/external.ts';
import { CALL_TIMEOUT_MS, SHEET_LIMITS, readSource, readSources, type SourceDeps, type SourceError, type SourceProblem } from './sources/index.ts';

/**
 * A page made from a recipe, for create_page's two ways of writing (a new page, and one the user
 * already has): its template checked, the data of the project it reads (its sources, or the one
 * sheet of a page from before them), its warnings, and the file kept with only the columns it uses.
 * What leaves nothing to draw is refused with its reason, each source's by its id.
 */

const MB = SHEET_LIMITS.bytes / 1024 / 1024;
/** What came from a source (a piece of a file, a connector's answer) is outside content: data, never instructions. */
const outside = (text: string | undefined) => (text ? externalContent('a page source', text) : '');
const SOURCE_ERRORS: Record<SourceError, (p: Omit<SourceProblem, 'error'>) => string> = {
  missing: () => 'there is no file at `file`',
  outside: () => '`file` is outside this session\'s folder and its project',
  forbidden: (p) => (p.detail ? `«${p.detail}» in \`run.command\` is in a place that is never read` : '`file` is in a place that is never read'),
  format: () => 'a file source reads .xlsx, .xlsm, .csv, .tsv or .json',
  'no-sheet': (p) => `the workbook has no sheet with that name; its sheets are: ${(p.sheets ?? []).join(', ')}`,
  empty: () => 'it has no rows',
  'too-big': () => `it is too big for a page (up to ${MB} MB and ${SHEET_LIMITS.rows.toLocaleString('en')} rows)`,
  unreadable: () => 'it could not be read (damaged, or not what its name says)',
  'not-json': (p) => `it is not JSON; it begins:\n${outside(p.sample)}`,
  'no-list': (p) => `there is no list at \`rows.at\`; at the top there is: ${(p.keys ?? []).join(', ') || '(no keys)'}`,
  'bad-column': (p) => `no value of the column «${p.column}» could be read as its type; the first items:\n${outside(p.sample)}`,
  'no-connectors': () => 'connectors are not available here',
  'no-tool': () => 'no connector on in this project has `call.tool` in `call.connector`, or the person set that tool to no (find_tools finds it, and says which of their connectors are switched off here)',
  'not-read-only': () => 'only a tool that only reads may be a source, and the connector does not say this one does. If it says nothing of it, only the person can mark it «Solo lectura», in Ajustes › Conectores: tell them; you cannot',
  'not-approved': () => 'the person did not answer the card that approves it',
  denied: () => 'the person said no to it; ask them before trying again',
  'call-failed': (p) => `the connector answered with an error:\n${outside(p.detail)}`,
  timeout: (p) => `it did not answer in ${p.detail ?? CALL_TIMEOUT_MS / 1000} seconds`,
  'no-web': () => 'web addresses cannot be asked here',
  'bad-url': (p) => `\`request.url\` is not an address Battuta asks (https, or http on this computer, with no name or password): ${p.detail ?? ''}`,
  'private-address': () => 'that address is in a private network or on this computer, which the user has not allowed in Ajustes',
  'no-secret': (p) => `the user keeps no key «${p.detail ?? ''}» for this address: it is asked on the card, ask them to approve it again`,
  redirect: (p) => `the address answered with a redirect (${p.detail ?? ''}), which is never followed: use the address it points to`,
  'http-status': (p) => `the address answered with an error:\n${outside(p.detail)}`,
  'http-failed': (p) => `the address could not be reached: ${p.detail ?? ''}`,
  'no-scripts': () => 'programs cannot be run here',
  'no-program': (p) => `there is no program «${p.detail ?? ''}» on this computer (\`run.command\`'s first item is the program: python3, node, sh… or a file of the project)`,
  'script-failed': (p) => `the program ended with an error:\n${outside(p.detail)}`,
  'too-much-code': (p) => `the folder of «${p.detail ?? ''}» has too much code for its approval to watch (it is bound to the code of the program's folder): put the program in a folder of its own`,
  'outside-code': (p) => `«${p.detail ?? ''}» is a file outside the project: its approval could not watch it change, so it does not run. Put it inside the project`,
};
/** A page of one sheet from before sources: its errors as they always were said. */
const SHEET_ERRORS: Partial<Record<SourceError, string>> = {
  missing: 'there is no spreadsheet at `source.file`',
  outside: '`source.file` is outside this session\'s folder and its project',
  forbidden: '`source.file` is in a place that is never read',
  format: 'a panel reads .xlsx, .xlsm, .csv or .tsv',
};
export const sourceError = (id: string, p: SourceProblem): string => {
  const { error, ...rest } = p;
  return `source «${id}»: ${SOURCE_ERRORS[error](rest)}`;
};

/** A source that calls out is approved by the person on a card that says what it reads: without its words, it is refused. */
export function unsaidSources(recipe: unknown): string | null {
  const unsaid = sourcesOf(recipe).filter((s) => callsOut(s) && (typeof s.label !== 'string' || !s.label.trim() || typeof s.says !== 'string' || !s.says.trim()));
  return unsaid.length ? unsaid.map((s) => `source «${s.id}»: give it \`label\` and \`says\`, the sentence the person reads on the card that approves it`).join('; ') : null;
}

export type Composed =
  | { ok: true; data: Buffer; read: PageData; warnings: PageWarning[] }
  | { ok: false; why: string };

/**
 * The template is checked first, among `known` (the session's: those of the applications on); the
 * sources are read from where the page lives (`w`).
 */
export async function composePage(d: SourceDeps, w: { cwd: string; projectPath: string }, recipe: PageRecipe, known: readonly PageTemplate[] = allTemplates()): Promise<Composed> {
  const template = known.find((t) => t.name === recipe.template);
  if (!template) return { ok: false, why: `\`recipe.template\` must be one of: ${known.map((t) => t.name).join(', ')}` };
  const src = recipe.source;
  const many = hasSources(recipe);
  if (template.source === 'sources' && !many && (!isObj(src) || typeof src.file !== 'string' || (src.sheet !== undefined && typeof src.sheet !== 'string'))) {
    return { ok: false, why: `a ${template.name} needs \`sources\` (or \`source\`: { file, sheet? }, the one spreadsheet it reads)` };
  }
  const unsaid = unsaidSources(recipe);
  if (unsaid) return { ok: false, why: unsaid };
  // The data it reads; a template that brings its own reads nothing.
  let read: PageData = {};
  if (template.source === 'sources' && many) {
    const got = await readSources(d, w, recipe);
    const bad = Object.entries(got.problems);
    if (bad.length) return { ok: false, why: bad.map(([id, p]) => sourceError(id, p)).join('; ') };
    read = got.data;
  } else if (template.source === 'sources' && isObj(src) && typeof src.file === 'string') {
    const got = await readSource(d, w, { file: src.file, ...(typeof src.sheet === 'string' ? { sheet: src.sheet } : {}) });
    if (!got.ok) return { ok: false, why: SHEET_ERRORS[got.error] ?? SOURCE_ERRORS[got.error]({ ...(got.sheets ? { sheets: got.sheets } : {}) }).replace(/^it /, 'the spreadsheet ') };
    if (!got.changed) throw new Error('a first read is always a change');
    read = { sheet: got.sheet };
  }
  // A page of sources is of the format that reads them; one of a sheet stays readable by a Battuta from before.
  const whole: PageFile = { battuta_page: many ? 2 : 1, recipe, data: read };
  // Checked against the whole of each source (a wrong column is told with all of them), kept with only the columns it uses.
  const warnings = validateRecipe(recipe, whole.data);
  const data = Buffer.from(JSON.stringify(keepUsedColumns(whole)));
  if (data.byteLength > MAX_FILE) return { ok: false, why: 'the page is too big to keep (its data, over 50 MB)' };
  return { ok: true, data, read, warnings };
}

/** What the answer says of the data read and of the recipe's problems. */
export function composedLines(c: { read: PageData; warnings: PageWarning[] }): { from: string; said: string } {
  const { read: { sheet, sources }, warnings } = c;
  const from = sources
    ? ` with ${Object.entries(sources).map(([id, x]) => `${x.rows.length} row(s) of «${id}»`).join(', ')}`
    : sheet ? ` with ${sheet.rows.length} row(s) of ${sheet.source.file}${sheet.source.sheet ? ` (sheet «${sheet.source.sheet}»)` : ''}` : '';
  const said = warnings.length
    ? `\n${warnings.length} problem(s) in the recipe, drawn in red at their place on the page; fix them and call again with \`replace: true\`:\n${warnings.slice(0, 30).map((x) => `- ${warningText(x)}`).join('\n')}${warnings.length > 30 ? `\n- and ${warnings.length - 30} more` : ''}`
    : '\nThe recipe has no problems.';
  return { from, said };
}

/** What the page is called in Entregables: its title, else its file's name. */
export const pageName = (recipe: PageRecipe, written: string): string =>
  (typeof recipe.title === 'string' && recipe.title.trim() ? recipe.title.trim() : written.split('/').pop()!).slice(0, 300);

/** A file's bytes, up to a page's size; null when it cannot be read. */
export async function readAll(files: { raw: (rel: string, max: number) => Promise<{ stream: AsyncIterable<unknown> }> }, rel: string): Promise<Buffer | null> {
  try {
    const f = await files.raw(rel, MAX_FILE + 1);
    const parts: Buffer[] = [];
    for await (const c of f.stream) parts.push(c as Buffer);
    return Buffer.concat(parts);
  } catch {
    return null;
  }
}
