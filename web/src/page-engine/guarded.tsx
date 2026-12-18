import { render } from 'preact';
import type { PageFile, PageWarning } from '../../../src/shared/pages/types.ts';
import { validatePage } from '../../../src/shared/pages/validate.ts';
import { pagesT } from './i18n.ts';
import { PageApp } from './PageApp.tsx';

/**
 * A page checked and drawn in the box, where a template may be an installed app's: rules that throw,
 * or a drawing that fails, leave this page said as «not a page», never a blank box or a stopped one.
 */

/** The page and its warnings; null when it is not one, or its template's rules threw. */
export function checkedPage(file: unknown): { page: PageFile; warnings: PageWarning[] } | null {
  try {
    const { page, warnings } = validatePage(file);
    return page ? { page, warnings } : null;
  } catch {
    return null;
  }
}

/** «Not a page», in the reader's language, in place of whatever was drawn. */
export function drawNotPage(root: HTMLElement, lang: string): void {
  render(null, root);
  root.textContent = pagesT(lang)('pages.view.notPage');
}

/** The page drawn in `root`; false (and «not a page») when its drawing failed. */
export function drawPage(root: HTMLElement, p: { page: PageFile; warnings: readonly PageWarning[]; lang: string; problems: Record<string, { error: string }> }): boolean {
  try {
    render(<PageApp page={p.page} warnings={p.warnings} tr={pagesT(p.lang)} lang={p.lang} problems={p.problems} />, root);
    return true;
  } catch {
    drawNotPage(root, p.lang);
    return false;
  }
}
