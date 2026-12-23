import { signal } from '@preact/signals';
import type { AppState, DeliverableRow, SessionSummary } from '../../src/shared/api.ts';
import type { Key } from '../../src/shared/i18n/t.ts';
import { isPagePath } from '../../src/shared/pages/types.ts';

/** Bumps when the tray may have changed (a file shown, a command's files, a run's, a session renamed or gone): the screen reads it again. */
export const deliverablesTick = signal(0);
/**
 * Bumps only when Entregables itself changed (the server's «deliverables» notice: a version kept, a row
 * seen, removed…): what a chat card of a file shown follows, with its own session's files.
 */
export const shownTick = signal(0);

export type OriginFilter = 'all' | 'session' | 'routine';
export const ORIGIN_FILTERS: readonly OriginFilter[] = ['all', 'session', 'routine'];
/** By type: «Documentos» is everything that is not a picture. */
export type KindFilter = 'all' | 'document' | 'image';
export const KIND_FILTERS: readonly KindFilter[] = ['all', 'document', 'image'];

/**
 * The query of GET /api/deliverables: the server filters before keeping the newest suggested and
 * the page of delivered rows (spec 6). `limit`: the delivered rows Entregables shows so far
 * («Mostrar más»); without it (a project's panel) every row comes. `brief`, with `group`: no look at
 * the originals. `projects`: one path (a project's panel) or several (Entregables' filter), a
 * `project` for each; none, every project.
 */
export function deliverablesQuery(origin: OriginFilter, projects: string | readonly string[] | null, kind: KindFilter = 'all', limit?: number, group = false, superseded = false, brief = false, look = false, routine: string | null = null, recipe: { name: string; layer: string } | null = null): string {
  const q = new URLSearchParams();
  // «Ver lo que ha entregado» of a routine: only its rows, by its id; a recipe, by its name and layer.
  if (routine) q.set('routine', routine);
  if (recipe) { q.set('recipe', recipe.name); q.set('recipeLayer', recipe.layer); }
  if (group) q.set('group', '1');
  // The viewer's refreshes: the originals looked at, no automatic version kept.
  if (group && look && !brief) q.set('look', '1');
  if (group && superseded) q.set('superseded', '1');
  // A session's right column: grouped, without a look at the originals on each refresh.
  if (group && brief) q.set('brief', '1');
  if (origin !== 'all') q.set('origin', origin);
  for (const path of typeof projects === 'string' ? [projects] : projects ?? []) if (path) q.append('project', path);
  if (kind !== 'all') q.set('kind', kind);
  if (limit !== undefined) q.set('limit', String(limit));
  const s = q.toString();
  return s ? `?${s}` : '';
}

/** The same query, of only what is named so (Entregables' box, ⌘K and Buscar). */
export const withName = (query: string, name: string): string => (name ? `${query}${query ? '&' : '?'}${new URLSearchParams({ q: name })}` : query);

/**
 * The name a row is shown with: the one the session gave it, as the server read it from Battuta's
 * register (never a name Battuta gave a copy); from a server before that field, its file's name. A page
 * (`.page.json`) is named by its title, which create_page hands over as its line.
 */
export const rowName = (row: Pick<DeliverableRow, 'name' | 'rel'> & { caption?: string | null }): string =>
  (isPagePath(row.rel) && row.caption ? row.caption : row.name ?? row.rel.split(/[\\/]/).filter(Boolean).pop() ?? row.rel);

/**
 * The names of the deliverables the page has seen (Entregables, a reader), by id: a session opened
 * from one says «‹ its name» without asking the server for it again (4C). Empty until a screen
 * shows one.
 */
export const deliverableNames = signal<Record<string, string>>({});
/** Keeps the name of a row the page showed, for the «‹ origin» of a session opened from it. */
export const rememberDeliverableName = (row: Pick<DeliverableRow, 'id' | 'name' | 'rel'> & { caption?: string | null }): void => {
  const name = rowName(row);
  if (deliverableNames.peek()[row.id] === name) return;
  deliverableNames.value = { ...deliverableNames.value, [row.id]: name };
};

/**
 * A document (one row with its versions) of a session: it showed the latest or an earlier
 * version. What a session's right column lists and counts.
 */
export const docOfSession = (row: Pick<DeliverableRow, 'sessionId' | 'versions'>, sessionId: string): boolean =>
  row.sessionId === sessionId || !!row.versions?.some((v) => v.sessionId === sessionId);

/**
 * «Mostrar en el Finder / Explorador» (spec 6): only with the browser on Battuta's machine, never
 * on a server (a container or behind a public address), and only with a file to show.
 */
export const canReveal = (row: Pick<DeliverableRow, 'kept' | 'exists'>, caps?: AppState['capabilities']): boolean =>
  !!caps?.openLocal && !caps.server && (row.kept || row.exists);

/** What the button says on Battuta's system. */
export const revealKey = (platform: string | undefined): Key =>
  platform === 'darwin' ? 'deliverables.revealMac' : platform === 'win32' ? 'deliverables.revealWindows' : 'deliverables.revealOther';

/**
 * The line under an automatic version: when it was kept and, unless the session that
 * showed it changed it, who did: another session of the person by name, or outside the sessions
 * (by hand, another person). Null for a version shown by a session.
 */
export function updatedLine(row: Pick<DeliverableRow, 'auto' | 'updatedBy'>, tr: (k: Key, v?: Record<string, string | number>) => string, when: string): string | null {
  if (!row.auto || !row.updatedBy) return null;
  if (row.updatedBy.kind === 'outside') return tr('deliverables.updatedOutside', { when });
  if (row.updatedBy.same || !row.updatedBy.name) return tr('deliverables.updated', { when });
  return tr('deliverables.updatedBySession', { when, name: row.updatedBy.name });
}

export type ChangeGoes = 'now' | 'busy' | 'closed' | 'new' | 'script' | 'handedOut' | 'orphan' | 'alsoOutside';

/**
 * Where «Pedir un cambio» goes, for the line under its box: the session
 * that made it, after what it is doing, reopened if closed; a new session when it is gone, also when
 * it was taken to the terminal or the IDE (Battuta cannot write there), and for what a script left. An orphan or one open also
 * outside cannot take it now: the line says so before sending.
 */
export function changeGoes(row: DeliverableRow, s: Pick<SessionSummary, 'state' | 'status' | 'asks' | 'orphanPid' | 'alsoOutside'> | undefined): ChangeGoes {
  // What a routine's script left never had a session: a new one, said as such.
  if (!row.sessionId) return row.routineId ? 'script' : 'new';
  if (!s) return row.handedOut ? 'handedOut' : 'new';
  if (s.orphanPid) return 'orphan';
  if (s.alsoOutside) return 'alsoOutside';
  if (s.state === 'running' || s.state === 'starting' || s.state === 'requires_action' || s.asks.length > 0) return 'busy';
  return s.status === 'open' ? 'now' : 'closed';
}
