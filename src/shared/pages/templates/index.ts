import type { AppPageTemplate, PageApp, PageTemplate } from '../template.ts';
import { panel } from './panel/index.ts';

/** The built-in templates. A new one is its folder and one line here (and in `texts.ts`, and in the engine's list). */
const BUILT_IN: readonly PageTemplate[] = [panel];

/** The installed apps' templates, added as each app is taken (the server's start, the page's and the box's build). */
const added: PageTemplate[] = [];

/** Every template a page can use now: the built-in ones, then the installed apps'. */
export const templates = (): readonly PageTemplate[] => (added.length ? [...BUILT_IN, ...added] : BUILT_IN);

export const templateOf = (name: unknown): PageTemplate | undefined => BUILT_IN.find((t) => t.name === name) ?? added.find((t) => t.name === name);
export const templateNames = (): string[] => templates().map((t) => t.name);
/** The application a page of this template belongs to; null for a template this version does not know. */
export const appOfTemplate = (name: unknown): PageApp | null => templateOf(name)?.app ?? null;

/** A template's name: short, lower case, the same in every language. */
const NAME = /^[a-z][a-z0-9-]{0,39}$/;

/** A name taken by a built-in template or by another app's (the same app taking its own again replaces them). */
const taken = (name: string, app: string) => BUILT_IN.some((t) => t.name === name) || added.some((t) => t.name === name && t.app !== app);

/** Why an app's templates cannot be taken: a name not like one or already taken, or a part missing. Null: they can. */
export function templatesProblem(app: string, list: unknown): string | null {
  if (!Array.isArray(list) || !list.length) return 'its templates module exports no list `templates`';
  const names = new Set<string>();
  for (const t of list as Partial<AppPageTemplate>[]) {
    const name = String(t?.name);
    if (!t || typeof t.name !== 'string' || !NAME.test(t.name)) return `its template «${name}» has no name like a-z, 0-9 and -`;
    if (taken(t.name, app) || names.has(t.name)) return `its template «${t.name}» has the name of one Battuta already has`;
    names.add(t.name);
    if (t.source !== null && t.source !== 'sources') return `its template «${t.name}» says neither null nor 'sources' as its source`;
    if (!Array.isArray(t.fields) || (t.tabFields !== undefined && !Array.isArray(t.tabFields))) return `its template «${t.name}» lists no fields`;
    if (typeof t.columns !== 'function' || typeof t.rules !== 'function') return `its template «${t.name}» has no columns or rules`;
  }
  return null;
}

/**
 * Adds an installed app's templates, all or none, as its own (`app`: its id, never the template's
 * say). The reason they cannot be taken, or null.
 */
export function addTemplates(app: string, list: unknown): string | null {
  const problem = templatesProblem(app, list);
  if (problem) return problem;
  for (let i = added.length - 1; i >= 0; i--) if (added[i]!.app === app) added.splice(i, 1);
  for (const t of list as AppPageTemplate[]) added.push({ ...t, app });
  return null;
}
