import type { VNode } from 'preact';
import { DesignIcon } from '../design/Icon.tsx';
import { hasSources } from '../../../src/shared/pages/sources/index.ts';
import type { PageFile, PageRecipe, PageWarning } from '../../../src/shared/pages/types.ts';
import type { Tr } from './i18n.ts';
import { pageZone, sourceLines, whenText } from './origin.ts';
import { Problems, type ViewCtx } from './problems.tsx';
import { VIEWS } from './templates/index.ts';

/**
 * A page in its box: its title, where its data comes from and when, and its template's body. What the
 * recipe got wrong is drawn where it would be, in red, with what to fix; the rest is drawn. A page
 * inside a tab of another is drawn the same way, its tabs a second level.
 */

type Base = Omit<ViewCtx, 'Nested'>;

/** A recipe: its warnings of the page itself on top, then its template's body. */
function RecipeView({ recipe, at, base, nested = false }: { recipe: PageRecipe; at: string; base: Base; nested?: boolean }): VNode {
  const prefix = at ? `${at}.` : '';
  const top = base.warnings.filter((w) => (at ? w.at === at || w.at.startsWith(prefix) : true) && !w.at.startsWith(`${prefix}tabs[`));
  const View = VIEWS[recipe.template];
  const ctx: ViewCtx = { ...base, Nested: (p) => <RecipeView recipe={p.recipe} at={p.at} base={base} nested /> };
  return (
    <div class={nested ? 'pg-nested' : 'pg-recipe'}>
      {nested ? <h2 class="pg-nested-title">{recipe.title}</h2> : null}
      <Problems title={base.tr('pages.engine.pageProblem')} list={top} tr={base.tr} />
      {View && Array.isArray(recipe.tabs) ? <View recipe={recipe} at={at} ctx={ctx} /> : null}
    </div>
  );
}

/** An old page's one sheet: where its data comes from and when, in the page's zone. */
function origin(page: PageFile, tr: Tr): string | null {
  const s = page.data.sheet?.source;
  if (!s) return null;
  const when = whenText(s.modified, tr, pageZone(page));
  const file = s.file.split('/').pop() ?? s.file;
  return s.sheet ? tr('pages.engine.dataFromSheet', { file, sheet: s.sheet, when }) : tr('pages.engine.dataFrom', { file, when });
}

/** A page of sources: each one's name, what it read and when; one that could not be brought up to date says so. */
function Origins({ page, tr, problems }: { page: PageFile; tr: Tr; problems: Record<string, { error: string }> }): VNode | null {
  const lines = sourceLines(page, tr, problems);
  if (!lines.length) return null;
  return (
    <ul class="pg-origins" aria-label={tr('pages.engine.sources')}>
      {lines.map((l) => (
        <li key={l.id} class={l.failed ? 'pg-origin pg-origin--stale' : 'pg-origin'}>
          <DesignIcon name={l.failed ? 'alert' : 'file-sheet'} size={14} />
          <span>{tr('pages.engine.sourceLine', { label: l.label, what: l.what, when: l.when })}{l.failed ? ` · ${tr('pages.engine.stale')}` : ''}{l.note ? ` · ${l.note}` : ''}</span>
        </li>
      ))}
    </ul>
  );
}

export function PageApp({ page, warnings, tr, lang, problems = {} }: { page: PageFile; warnings: readonly PageWarning[]; tr: Tr; lang: string; problems?: Record<string, { error: string }> }): VNode {
  const from = hasSources(page.recipe) ? null : origin(page, tr);
  return (
    <main class="pg-page">
      <header class="pg-head">
        <h1 class="pg-title">{page.recipe.title}</h1>
        {page.recipe.subtitle ? <p class="pg-sub">{page.recipe.subtitle}</p> : null}
        {from ? <p class="pg-origin"><DesignIcon name="file-sheet" size={14} />{from}</p> : null}
        {hasSources(page.recipe) ? <Origins page={page} tr={tr} problems={problems} /> : null}
      </header>
      <RecipeView recipe={page.recipe} at="" base={{ data: page.data, warnings, tr, lang, problems }} />
    </main>
  );
}
