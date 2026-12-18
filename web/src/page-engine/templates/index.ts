import type { VNode } from 'preact';
import type { PageRecipe } from '../../../../src/shared/pages/types.ts';
import { addTemplates } from '../../../../src/shared/pages/templates/index.ts';
import type { ViewCtx } from '../problems.tsx';
import { PanelBody } from './panel/PanelBody.tsx';

export type TemplateView = (p: { recipe: PageRecipe; at: string; ctx: ViewCtx }) => VNode;

/** How the box draws each template (src/shared/pages/templates/): a new one is its folder and one line here. */
export const VIEWS: Record<string, TemplateView> = {
  panel: PanelBody,
};

/**
 * An installed app's templates and their views (its manifest's `templates` and `views`), added by
 * the build (`installed.ts`) in the page and in the box. One whose names Battuta already has is left
 * out whole, as the server leaves the app out; a template with no view of its own is never added.
 */
export function addAppTemplates(app: string, templates: unknown, views: unknown): void {
  const v = (views && typeof views === 'object' ? views : {}) as Record<string, unknown>;
  const names = Array.isArray(templates) ? templates.map((t: { name?: unknown }) => t?.name) : [];
  if (!names.every((n) => typeof n === 'string' && Object.hasOwn(v, n) && typeof v[n] === 'function')) return;
  if (addTemplates(app, templates)) return;
  for (const n of names as string[]) VIEWS[n] = v[n] as TemplateView;
}
