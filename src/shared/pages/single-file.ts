import { keepUsedColumns } from './keep-used.ts';
import type { PageFile } from './types.ts';

/**
 * The downloaded page: the box's own document with the page written into it, as JSON a script never
 * runs (`type="application/json"`), every «<» escaped so no text of the data can close the tag. It
 * opens from the disk with no network, in the look it was downloaded in, following the reader's light
 * or dark when that look was the system's.
 */

const ROOT = '<div id="page-root"></div>';
export const PAGE_DATA_ID = 'battuta-page-data';

export interface PageLook { skin: string; theme: 'light' | 'dark' | 'system'; lang: string }

export function pageJson(page: PageFile, look: PageLook): string {
  return JSON.stringify({ page, look }).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
}

/** What a downloaded page never carries of a source: how it is read (a connector's call, a request, a script, its paths). */
const HOW = new Set(['call', 'request', 'script', 'env', 'rows', 'pages']);

/** A recipe as it travels in a file: each source's name and units, never how it is read. */
export function publicRecipe(recipe: PageFile['recipe']): PageFile['recipe'] {
  if (!Array.isArray(recipe?.sources)) return recipe;
  return { ...recipe, sources: recipe.sources.map((s) => (s && typeof s === 'object' ? Object.fromEntries(Object.entries(s).filter(([k]) => !HOW.has(k))) : s)) };
}

/** The box's document (`/page-frame`) with `page` inside, only the columns it uses and no way to read its sources: the file a person keeps. */
export function singleFile(shell: string, whole: PageFile, look: PageLook): string {
  if (!shell.includes(ROOT)) throw new Error('not the page box');
  const used = keepUsedColumns(whole);
  const page = { ...used, recipe: publicRecipe(used.recipe) };
  const title = typeof page.recipe?.title === 'string' ? page.recipe.title : '';
  const attr = (v: string) => v.replace(/[^a-z-]/gi, '');
  const theme = look.theme === 'system' ? '' : ` data-theme="${attr(look.theme)}"`;
  return shell
    .replace(/<html lang="[^"]*" data-skin="[^"]*">/, `<html lang="${attr(look.lang)}" data-skin="${attr(look.skin)}"${theme}>`)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${title.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)}</title>`)
    .replace(ROOT, () => `${ROOT}\n<script type="application/json" id="${PAGE_DATA_ID}">${pageJson(page, look)}</script>`);
}

/** A file name from a page's title: what no system refuses, else the file's own name. */
export function pageFileName(title: unknown, path: string): string {
  const own = typeof title === 'string' ? title.replace(/[\\/:*?"<>|\u0000-\u001f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 80).replace(/^\.+/, '') : '';
  return `${own || path.split('/').pop()!.replace(/(\.page)?\.json$/i, '').replace(/^\d{4}-\d{2}-\d{2} /, '') || 'page'}.html`;
}
