import type { DeliverableRow, RoutineRecipeRef } from '../shared/api.ts';
import { isPagePath } from '../shared/pages/types.ts';
import { matchesName } from '../shared/text-match.ts';
import { previewOf } from '../system/file-types.ts';

/** What Entregables' tray is asked for, and which of its files answer: pure, before any look at the disk. */

/** By type: «Documentos» is everything that is not a picture. */
export type KindFilter = 'document' | 'image';
/**
 * What the tray is asked for: one origin, some projects and one type (filtered before the cap), or
 * one row by id.
 */
export interface TrayQuery {
  origin?: 'session' | 'routine'; kind?: KindFilter; id?: string;
  /** Only the rows of any of these projects, each path compared exactly; empty or absent, all of them. */
  projectPaths?: readonly string[];
  /** Only what this routine delivered («Ver lo que ha entregado»), by its id, never by its name; a recipe, by its name and layer. */
  routine?: string; recipe?: RoutineRecipeRef;
  /** Only what is named so: every word, in the name its row shows (Entregables' box, ⌘K and Buscar). */
  q?: string;
  /**
   * Only what Te toca shows: the rows given are already `Deliverables.pending()`; no
   * suggested file is looked for.
   */
  pending?: boolean;
  /**
   * One row per document, by original path, with its earlier showings under it: what
   * Entregables' screen asks for. Without it (the panels, which list by session) every showing is a row.
   */
  group?: boolean;
  /**
   * With `group`: no look at any original, so nothing says «el original ha cambiado» and no
   * automatic version is kept on reading. What a session's right column asks for, on every refresh.
   */
  brief?: boolean;
  /**
   * With `group`: the originals are looked at (a changed one says so) but no automatic version is kept:
   * what the viewer of a copy asks on each refresh after its first look.
   */
  look?: boolean;
  /** With `group`: only the documents in «Superados»; without it they are left out. */
  superseded?: boolean;
  /**
   * The page of delivered rows, after the filters; without a limit, all of them (a project's panel).
   * Entregables asks for DELIVERED_PAGE more with each «Mostrar más».
   */
  limit?: number; offset?: number;
}

/** What a file is, by its name as the viewer decides it. */
export const kindOf = (name: string): DeliverableRow['kind'] => {
  const k = previewOf(name)?.kind;
  return k === 'image' ? 'image' : k === 'pdf' ? 'pdf' : 'file';
};

/** What a filter reads of a file the tray could list. */
interface Asked {
  id: string; rel: string; path: string; caption: string | null;
  routineId: string | null; projectPath: string; recipe?: RoutineRecipeRef | null;
}

/**
 * Whether a file passes what was asked. `nameOf` gives the name its row shows (`rowNames`); a page is
 * named by its title, which `create_page` hands over as its line, as `rowName` shows it in the page.
 */
export function wantedBy(q: TrayQuery, nameOf: (path: string, projectPath: string) => string): (c: Asked) => boolean {
  const places = q.projectPaths?.length ? new Set(q.projectPaths) : null;
  const name = (c: Asked) => (isPagePath(c.rel) && c.caption ? c.caption : nameOf(c.path, c.projectPath));
  return (c) => (!q.id || c.id === q.id)
    && (!q.origin || (c.routineId ? 'routine' : 'session') === q.origin)
    && (!q.routine || c.routineId === q.routine)
    && (!q.recipe || (c.recipe?.name === q.recipe.name && c.recipe?.layer === q.recipe.layer))
    && (!places || places.has(c.projectPath))
    && (!q.kind || (kindOf(c.rel) === 'image') === (q.kind === 'image'))
    && (!q.q || matchesName(name(c), q.q));
}
