import type { VNode } from 'preact';
import { BannerBar } from '../design/primitives.tsx';
import type { PageData, PageRecipe, PageWarning } from '../../../src/shared/pages/types.ts';
import type { PageKey, Tr } from './i18n.ts';

/**
 * A page drawn live in Battuta's own screen, never in the box: the tab on show is the screen's (it
 * keeps it in the address and reads that tab's data as it is opened), and a block it draws itself
 * (what waits for review, with its decisions) takes the template's place.
 */
export interface PageLive {
  tab: string;
  onTab: (id: string) => void;
  /** Battuta's own drawing of a block (it says its own width in the grid), or null for the template's. */
  block?: (b: { type: string }, at: string) => VNode | null;
  /** A tab whose data is still on its way. */
  loading?: (tab: string) => boolean;
  /** Where an entity's file opens: live, a name is a link; in a saved page, only its name. */
  entityHref?: (id: string) => string;
  /** Where an app's project opens, from a page of one of its records. */
  caseHref?: (id: string) => string;
}

/** What every template's view is given: the page's data and warnings, the words, and how to draw a page inside a tab. */
export interface ViewCtx {
  data: PageData;
  warnings: readonly PageWarning[];
  tr: Tr;
  lang: string;
  /** The sources that could not be brought up to date when the page was opened, by id. */
  problems: Record<string, { error: string }>;
  /** A recipe inside a tab of this one, drawn as the box draws any page. */
  Nested: (p: { recipe: PageRecipe; at: string }) => VNode;
  /** Only in Battuta's own screen: see `PageLive`. */
  live?: PageLive;
}

/** A warning in the reader's language; its place goes beside it. */
function said(w: PageWarning, tr: Tr): string {
  const vars = { ...(w.vars ?? {}) };
  if (typeof vars.expected === 'string') vars.expected = tr(`pages.expected.${vars.expected}` as PageKey);
  // A source's column is named with its source; an old page's sheet, as a sheet.
  const key = w.code === 'unknown-column' && vars.source ? 'unknown-column-source' : w.code;
  return tr(`pages.warn.${key}` as PageKey, vars);
}

/** What a part of the recipe got wrong, in red where it would be drawn, with what to fix. */
export function Problems({ title, list, tr }: { title: string; list: readonly PageWarning[]; tr: Tr }): VNode | null {
  if (!list.length) return null;
  return (
    <BannerBar tone="red" icon="alert" role="alert" class="pg-problem">
      <strong>{title}</strong>
      <ul class="pg-problem-list">{list.map((w, i) => <li key={i}><code>{w.at || '—'}</code> {said(w, tr)}</li>)}</ul>
    </BannerBar>
  );
}
