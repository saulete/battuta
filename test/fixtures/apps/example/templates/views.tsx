import type { VNode } from 'preact';
import { EmptyNotice, Problems, pageText, warningsAt, type PageRecipe, type ViewCtx } from '@battuta/app-kit/page';

/**
 * How the box draws the example app's template (its manifest's `views`): each tab with its notes.
 * From Battuta it takes only the box's door and preact.
 */
function NotesView({ recipe, at, ctx }: { recipe: PageRecipe; at: string; ctx: ViewCtx }): VNode {
  const prefix = at ? `${at}.` : '';
  const tabs = Array.isArray(recipe.tabs) ? recipe.tabs : [];
  return (
    <div class="pg-body example-notes">
      {tabs.map((tab, i) => {
        const blocks = Array.isArray(tab.blocks) ? tab.blocks : [];
        return (
          <section key={tab.id}>
            <h2>{tab.title}</h2>
            {blocks.length ? null : <EmptyNotice>{pageText(ctx, 'example.pages.empty')}</EmptyNotice>}
            {blocks.map((b, k) => {
              const where = `${prefix}tabs[${i}].blocks[${k}]`;
              const wrong = warningsAt(ctx.warnings, where);
              return wrong.length
                ? <Problems key={k} title={pageText(ctx, 'example.pages.wrong')} list={wrong} tr={ctx.tr} />
                : <p key={k} class="example-note">{(b as { text: string }).text}</p>;
            })}
          </section>
        );
      })}
    </div>
  );
}

export const views = { 'example-notes': NotesView };
