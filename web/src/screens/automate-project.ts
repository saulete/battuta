import type { ProjectView } from '../../../src/shared/api.ts';
import { automateBoxProject } from '../automate-kept.ts';
import { projects } from '../sessions.ts';
import { routeQuery } from '../store.ts';

/**
 * The project a session born in Automatizar works in: the one of the address (`?project=`, where the
 * page was opened from), else the first one that can be used, your own space before the rest.
 * `chosen` is the id picked by hand or by the address, '' while it is only the first one.
 */
export function useNewPieceProject(): { project: ProjectView | null; chosen: string; choose: (id: string) => void } {
  const list = projects.value
    .filter((p) => p.exists && !p.hidden)
    .sort((a, b) => Number(!!b.space) - Number(!!a.space));
  const wanted = list.find((p) => p.id === routeQuery.value.get('project'))?.id ?? '';
  // Kept with the box's words while the person moves; with another project in the address, that one counts.
  const kept = automateBoxProject.value;
  const picked = kept?.over === wanted && list.some((p) => p.id === kept.id) ? kept.id : '';
  const chosen = picked || wanted;
  const choose = (id: string) => { automateBoxProject.value = { over: wanted, id }; };
  return { project: list.find((p) => p.id === chosen) ?? list[0] ?? null, chosen, choose };
}
