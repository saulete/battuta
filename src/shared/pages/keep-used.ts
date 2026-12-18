import { isObj } from './check.ts';
import { templateOf } from './templates/index.ts';
import type { Cell, PageFile } from './types.ts';

type Rows = { columns: { name: string }[]; rows: Cell[][] };

/**
 * A page with only the columns of its sheet its recipe uses (its template says which): what is kept in
 * its file, in each version and in its download, so a column the page never shows (an email, an ID
 * number) never travels with it. A recipe of no known template keeps none.
 */
export function keepUsedColumns(page: PageFile): PageFile {
  const sheet = page.data?.sheet;
  const sources = page.data?.sources;
  if (!sheet && !sources) return page;
  const t = templateOf(isObj(page.recipe) ? page.recipe.template : undefined);
  const used = new Set(t ? t.columns(page.recipe) : []);
  const only = <T extends Rows>(x: T): T => {
    const keep = x.columns.map((c, i) => ({ c, i })).filter(({ c }) => used.has(c.name));
    return keep.length === x.columns.length ? x : { ...x, columns: keep.map(({ c }) => c), rows: x.rows.map((r) => keep.map(({ i }) => r[i] ?? null)) };
  };
  return {
    ...page,
    data: {
      ...page.data,
      ...(sheet ? { sheet: only(sheet) } : {}),
      ...(sources ? { sources: Object.fromEntries(Object.entries(sources).map(([id, x]) => [id, only(x)])) } : {}),
    },
  };
}
