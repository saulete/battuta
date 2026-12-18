import { useRef, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { StatusBadge } from '../design/primitives.tsx';
import { api, ApiError } from '../api.ts';
import { loadProjects, projects } from '../sessions.ts';
import { bringBack } from '../components/ProjectActions.tsx';
import { showToast } from '../toast.ts';
import type { ProjectView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * Mi Espacio: made without asking by the first time's screen (first-run/FirstRun.tsx), and offered
 * by its card in Proyectos to an install that already had projects.
 */

const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}/${name}`;

/** The Mi Espacio card of Proyectos: the same for creating it and for bringing it back, so the two
 * never differ in the name or in the second line. */
function SpaceCard({ name, chip, hint, path, onClick, disabled }: { name: string; chip: string; hint: string; path: string; onClick: () => void; disabled?: boolean }) {
  return (
    <button type="button" class="panel pcard space-card" onClick={onClick} disabled={disabled}>
      <span class="pcard-head"><span class="pcard-name">{name}</span><StatusBadge tone="accent">{chip}</StatusBadge></span>
      <span class="meta">{hint}</span>
      <span class="meta mono">{path}</span>
    </button>
  );
}

/** «Devolver» the Mi Espacio that was taken out: one request, one landing, and no second click
 * while the first is on its way. */
export function RestoreSpace({ project, onDone }: { project: ProjectView; onDone: (p: ProjectView) => void | Promise<void> }) {
  const tr = t.value;
  const [working, setWorking] = useState(false);
  // A ref, not the state: two clicks in the same frame both see `false` in a closure.
  const inFlight = useRef(false);
  const restore = async () => {
    if (inFlight.current) return;
    inFlight.current = true;
    setWorking(true);
    try { if (await bringBack(project)) await onDone(project); } finally { inFlight.current = false; setWorking(false); }
  };
  return <SpaceCard name={project.name} chip={tr('projects.bringBack')} hint={tr('firstTime.spaceHint')} path={project.path} onClick={() => void restore()} disabled={working} />;
}

/** Why Mi Espacio could not be made, in words. */
function startFailure(e: unknown): Key {
  const code = e instanceof ApiError ? e.message : '';
  return code === 'forbidden' ? 'firstTime.forbidden' : code === 'exists' ? 'firstTime.spaceTaken' : code === 'bad-parent' ? 'firstTime.badParent' : 'firstTime.error';
}

/** Mi Espacio made in `my-space` without asking, or the one already there. */
export async function startSpace(): Promise<{ project: ProjectView } | { removed: ProjectView } | { error: Key }> {
  try {
    return { project: await api.firstTimeStart() };
  } catch (e) {
    const b = e instanceof ApiError ? (e.body as { error?: string; project?: ProjectView } | null) : null;
    if (b?.error === 'space-removed' && b.project) return { removed: b.project };
    return { error: startFailure(e) };
  }
}

/** The card of Mi Espacio in Proyectos, for an install that already had projects. */
export function SpaceOffer({ onCreated }: { onCreated: (p: ProjectView) => void }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const ft = appState.value?.firstTime;
  // Not while the guide waits, and not once Mi Espacio is there and its folder is (it may be renamed).
  const there = projects.value.some((p) => p.space && !p.hidden && p.exists);
  // One taken out of Battuta with «Quitar de Battuta»: its card brings it back instead of making
  // another one beside it.
  const removed = projects.value.find((p) => p.space && p.hidden && p.exists) ?? null;
  if (!ft || ft.ask || there) return null;
  if (removed) return <RestoreSpace project={removed} onDone={onCreated} />;
  // The same as the first start: `my-space` beside the demo, made at once.
  const make = async () => {
    setBusy(true);
    const r = await startSpace();
    setBusy(false);
    if ('project' in r) { await loadProjects().catch(() => {}); onCreated(r.project); }
    else if ('error' in r) showToast(tr(r.error, { folder: ft.parent }));
    else await loadProjects().catch(() => {});
  };
  return (
    <SpaceCard name={tr('firstTime.spaceName')} chip={tr('firstTime.offer')} hint={tr('firstTime.spaceHint')}
      path={join(ft.parent, 'my-space')} onClick={() => void make()} disabled={busy} />
  );
}
