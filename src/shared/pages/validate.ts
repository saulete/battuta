import { Checker, isObj, join } from './check.ts';
import { templateNames, templateOf } from './templates/index.ts';
import { MAX_DEPTH, PAGE_FORMAT, type PageData, type PageFile, type PageWarning } from './types.ts';

/**
 * A page's recipe checked against its data: first what every template shares (`template`, `title`,
 * `subtitle`, `tabs`, a page inside a tab), then what its own template says. Nothing is refused here:
 * every problem is a warning at its place, and the box draws each one where its block would be. The
 * tool says them to the session that wrote the recipe, so it can fix them.
 */

const COMMON = ['template', 'title', 'subtitle', 'tabs'] as const;

function checkRecipe(c: Checker, r: unknown, data: PageData, at: string, depth: number): void {
  if (!isObj(r)) { c.warn(at || 'recipe', 'not-object'); return; }
  const t = templateOf(r.template);
  if (!t) {
    c.warn(join(at, 'template'), 'unknown-template', { value: String(r.template), allowed: templateNames().join(', ') });
    return;
  }
  c.shape(r, at, [...COMMON, ...t.fields], ['template', 'title', 'tabs']);
  c.text(r, 'title', at);
  c.text(r, 'subtitle', at);
  const rules = t.rules(c, data);
  rules.page(r, at);
  if (!Array.isArray(r.tabs)) { if (r.tabs !== undefined) c.warn(join(at, 'tabs'), 'bad-type', { field: 'tabs', expected: 'list' }); return; }
  if (!r.tabs.length) { c.warn(join(at, 'tabs'), 'no-tabs'); return; }
  const ids = new Set<string>();
  r.tabs.forEach((tab, i) => {
    const tat = `${join(at, 'tabs')}[${i}]`;
    if (!c.shape(tab, tat, ['id', 'title', 'blocks', 'page', ...(t.tabFields ?? [])], ['id', 'title'])) return;
    c.text(tab, 'id', tat);
    c.text(tab, 'title', tat);
    if (typeof tab.id === 'string') {
      if (ids.has(tab.id)) c.warn(`${tat}.id`, 'duplicate-tab', { value: tab.id });
      ids.add(tab.id);
    }
    rules.tab?.(tab, tat);
    if ((tab.blocks === undefined) === (tab.page === undefined)) { c.warn(tat, 'tab-content'); return; }
    if (tab.page !== undefined) {
      if (depth >= MAX_DEPTH) { c.warn(`${tat}.page`, 'too-deep', { max: MAX_DEPTH }); return; }
      // A page inside reads the data of the one it sits in, unless its template brings its own.
      checkRecipe(c, tab.page, data, `${tat}.page`, depth + 1);
      return;
    }
    if (!c.list(tab, 'blocks', tat)) return;
    (tab.blocks as unknown[]).forEach((b, k) => rules.block(b, `${tat}.blocks[${k}]`, tab));
  });
}

/** The recipe alone (the tool, before reading its sheet): `data` is what it will draw with. */
export function validateRecipe(recipe: unknown, data: PageData): PageWarning[] {
  const c = new Checker();
  checkRecipe(c, recipe, data, '', 1);
  return c.warnings;
}

/** A whole page file as it is read (the box, a download): its format, its recipe and its data. */
export function validatePage(file: unknown): { page: PageFile | null; warnings: PageWarning[] } {
  if (!isObj(file) || typeof file.battuta_page !== 'number' || !isObj(file.recipe)) {
    return { page: null, warnings: [{ at: '', code: 'not-page' }] };
  }
  const data = (isObj(file.data) ? file.data : {}) as PageData;
  const warnings = validateRecipe(file.recipe, data);
  if (file.battuta_page > PAGE_FORMAT) warnings.unshift({ at: '', code: 'newer-format', vars: { version: file.battuta_page } });
  return { page: { battuta_page: file.battuta_page, recipe: file.recipe as PageFile['recipe'], data }, warnings };
}

/** The warnings of a block or a tab: those at its place or inside it. */
export const warningsAt = (warnings: readonly PageWarning[], at: string): PageWarning[] =>
  warnings.filter((w) => w.at === at || w.at.startsWith(`${at}.`) || w.at.startsWith(`${at}[`));
