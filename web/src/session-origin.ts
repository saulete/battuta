import type { ProjectView } from '../../src/shared/api.ts';
import { deliverableNames } from './deliverables.ts';
import { libraryView, loadLibrary } from './library.ts';
import { isOn } from './modules.ts';
import type { SessionOrigin } from './origin.ts';
import { loadRecipes, recipesView } from './recipes.ts';
import { routinesView } from './routines.ts';
import { projects, sessions } from './sessions.ts';
import { sessionsDepth } from './sessions-depth.ts';
import { deliverablesHref, go, focusArrival, inboxHref, projectHref, t, type Route } from './store.ts';
import { shownCloud } from './usage.ts';

/**
 * «Vienes de» (4C): the section a session was opened from, outside the Bandeja. It is only
 * navigation: it lives in the address (`?from=routines:r-a`), survives a reload, a link and
 * «atrás», and is ignored when it is unknown or malformed.
 *
 * The address says the piece; this module reads it and turns it into a way back. The name of the
 * piece is looked up in what the page already has (routines, recipes, skills, deliverables seen,
 * projects); when it is gone, the section keeps the way back («‹ Rutinas»).
 */
export type { SessionOrigin } from './origin.ts';

/** The section the rail and the phone's bar light, and whether it is shown at all. */
export type OriginSection = 'automate' | 'deliverables' | { project: string };

/** What the session's header draws: «‹ label», to `href`, and the same call for the phone's arrow. */
export interface OriginBack {
  label: string;
  href: string;
  /** A project origin: its id, so the header leaves its crumb out only when it says the same project. */
  projectId?: string;
  /** The list it goes back to is beside the session (Sesiones): opening it never takes the focus from the list. */
  beside?: boolean;
  go(): void;
}

const projectOf = (id: string): ProjectView | undefined => projects.value.find((p) => p.id === id && !p.hidden);

/**
 * The section of an origin, when it is there to go back to: its module is on and, for a project,
 * the project is still known and shown. Null means the session falls back to Sesiones, with its
 * column; the Bandeja is no section of the rail and has its own way back.
 */
export function originSection(o: SessionOrigin): OriginSection | null {
  // The Bandeja is a place of its own, not a section of the rail: `originBack` knows the way.
  // «Todas las sesiones» is a page of Sesiones, which is lit without a section of its own.
  if (o.kind === 'inbox' || o.kind === 'sessions') return null;
  if (o.kind === 'project') return projectOf(o.id) ? { project: o.id } : null;
  if (o.kind === 'deliverables') return isOn('deliverables') ? 'deliverables' : null;
  // A flow is a routine with steps: Flujos lives behind the Rutinas module.
  if (o.kind === 'flows') return isOn('routines') ? 'automate' : null;
  // The three live in Automatizar, each behind its own module.
  return isOn(o.kind) ? 'automate' : null;
}

/**
 * Where a session on screen belongs: the section it was opened from, with «‹ origin»
 * (4C); or Sesiones with its column. Te toca is one more origin (`from=inbox`): Sesiones with
 * «‹ Te toca», never a session drawn inside Te toca.
 */
export function sessionHome(o: SessionOrigin | null): 'origin' | 'sessions' {
  if (!o) return 'sessions';
  return originSection(o) ? 'origin' : 'sessions';
}

/**
 * «‹ label», and where it goes: the piece itself when the page knows it, its section when it is
 * gone. Null when there is nowhere to go back to (its module is off, or the project is hidden).
 */
export function originBack(o: SessionOrigin): OriginBack | null {
  if (!originSection(o) && o.kind !== 'inbox' && o.kind !== 'sessions') return null;
  const tr = t.value;
  const to = (label: string, href: string, run: () => void): OriginBack => ({
    label,
    href,
    go: () => { focusArrival(); run(); },
  });

  if (o.kind === 'inbox') return to(tr('shell.inbox'), inboxHref(o.projectId), () => go('your-turn', undefined, undefined, o.projectId ? { project: o.projectId } : undefined));

  // Straight back when it was opened from the page: with its filter and its place.
  if (o.kind === 'sessions') {
    const d = sessionsDepth();
    const page = to(tr('sessions.list.title'), '#/sessions/all', () => go('sessions', 'all'));
    return d ? { ...page, go: () => history.go(-d) } : page;
  }

  if (o.kind === 'routines') {
    const routine = routinesView.value.routines.find((r) => `r-${r.id}` === o.key);
    // A routine with steps goes back to its own tab; its sheet is the same one.
    if (routine) {
      const r: Route = routine.kind === 'flow' ? 'flows' : 'routines';
      return to(routine.name, `#/${r}/${encodeURIComponent(o.key)}`, () => go(r, o.key));
    }
    // A cloud routine (`n-<id>`): its name, when the page has read the cloud.
    const cloud = shownCloud.value.routines.find((c) => `n-${c.id}` === o.key);
    if (cloud) return to(cloud.name, `#/routines/${encodeURIComponent(o.key)}`, () => go('routines', o.key));
    // A scheduled message (`s-<id>`) or a session's own cron (`c-<session>-<cron>`): its row.
    const scheduled = routinesView.value.scheduled.find((s) => `s-${s.id}` === o.key);
    if (scheduled) {
      const label = `«${scheduled.text.slice(0, 60).replace(/\s+/g, ' ')}»`;
      return to(label, `#/routines/${encodeURIComponent(o.key)}`, () => go('routines', o.key));
    }
    for (const session of sessions.value) {
      const cron = session.crons.find((c) => `c-${session.id}-${c.id}` === o.key);
      if (cron) {
        const label = cron.prompt.split(/[:\n]/)[0]!.slice(0, 60).replace(/\s+/g, ' ').trim();
        return to(label, `#/routines/${encodeURIComponent(o.key)}`, () => go('routines', o.key));
      }
    }
    return to(tr('modules.name.routines'), '#/routines', () => go('routines'));
  }
  if (o.kind === 'recipes') {
    const toSection = () => to(tr('modules.name.recipes'), '#/recipes', () => go('recipes'));
    if (!o.name) return toSection();
    // Not read yet is not gone: the address it came from already says the name, so it opens there
    // while the view arrives (and the title replaces the name once it is here).
    if (!recipesView.value) void loadRecipes().catch(() => {});
    if (!recipesView.value) return to(o.name, `#/recipes/${encodeURIComponent(o.name)}`, () => go('recipes', o.name));
    const recipe = recipesView.value.recipes.find((r) => r.name === o.name);
    if (recipe) return to(recipe.title || recipe.name, `#/recipes/${encodeURIComponent(o.name)}`, () => go('recipes', o.name));
    return toSection();
  }
  if (o.kind === 'library') {
    const toSection = () => to(tr('modules.name.library'), '#/library', () => go('library'));
    if (!o.name) return toSection();
    if (!libraryView.value) void loadLibrary().catch(() => {});
    if (!libraryView.value) return to(o.name, `#/library/${encodeURIComponent(o.name)}`, () => go('library', o.name));
    const piece = libraryView.value.layers.flatMap((l) => l.pieces).find((p) => p.name === o.name);
    if (piece) return to(piece.title || piece.name, `#/library/${encodeURIComponent(o.name)}`, () => go('library', o.name));
    return toSection();
  }
  // «Nuevo flujo»: the flow does not exist yet; its way back is Flujos.
  if (o.kind === 'flows') return to(tr('flows.title'), '#/flows', () => go('flows'));
  if (o.kind === 'deliverables') {
    // The document is always in the way back: its name may not be here after a reload, but the
    // document itself must open.
    const href = deliverablesHref({ doc: o.id });
    const run = () => go('deliverables', undefined, undefined, { doc: o.id });
    const name = deliverableNames.value[o.id];
    return to(name ?? tr('modules.name.deliverables'), href, run);
  }
  const p = projectOf(o.id)!;
  return { ...to(p.name, projectHref(o.id), () => go('project', o.id)), projectId: o.id };
}
