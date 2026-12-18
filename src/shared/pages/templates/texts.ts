import type { TemplateTexts } from '../template.ts';
import { PANEL_GUIDE, PANEL_LINE } from './panel/texts.ts';

/**
 * What each template says to the sessions: its line in create_page's description and its whole
 * vocabulary (`{ guide }`). Kept apart from the templates, whose rules the box that draws a page
 * carries: a guide never travels inside a page, its box or its download.
 */
export const TEMPLATE_TEXTS: Readonly<Record<string, { line: string; guide: string }>> = {
  panel: { line: PANEL_LINE, guide: PANEL_GUIDE },
};

/** The installed apps' templates' texts, added with their templates on the server only. */
const added = new Map<string, { line: string; guide: string }>();

/** Why an app's texts for its templates cannot be taken (one without its line or guide). Null: they can. */
export function templateTextsProblem(names: readonly string[], texts: unknown): string | null {
  const all = (texts && typeof texts === 'object' ? texts : {}) as Record<string, { line?: unknown; guide?: unknown } | undefined>;
  for (const n of names) {
    const t = Object.hasOwn(all, n) ? all[n] : undefined;
    if (typeof t?.line !== 'string' || !t.line.trim() || typeof t.guide !== 'string' || !t.guide.trim()) return `its template «${n}» has no line and guide in \`texts\``;
  }
  return null;
}

export function addTemplateTexts(names: readonly string[], texts: TemplateTexts): void {
  for (const n of names) added.set(n, { line: texts[n]!.line, guide: texts[n]!.guide });
}

export const textsOf = (name: unknown): { line: string; guide: string } | undefined =>
  (typeof name !== 'string' ? undefined : Object.hasOwn(TEMPLATE_TEXTS, name) ? TEMPLATE_TEXTS[name] : added.get(name));
