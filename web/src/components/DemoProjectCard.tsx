import { useEffect, useState } from 'preact/hooks';
import { t, go } from '../store.ts';
import { Button, type ButtonProps } from '../design/primitives.tsx';
import { demoView, loadDemo, createDemo, changeDemo } from '../demo-project.ts';

/** Where the demo is offered: its card in two settings screens, its action on Proyectos. */
export type DemoPlace = 'recipes' | 'settings' | 'projects';

/**
 * The demo's «create» action, shared by its card and by «Crea tu primer proyecto»: null while it
 * cannot be known or when it is already there. `open` goes to it once it is made.
 */
export function DemoProjectCreate({ place, open = false, variant = 'primary', label, class: cls }: {
  place: DemoPlace;
  open?: boolean;
  variant?: ButtonProps['variant'];
  label?: string;
  class?: string;
}) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const v = demoView.value;
  if (!v || v.state !== 'none') return null;
  return (
    <Button
      id={`demo-create-${place}`}
      variant={variant}
      class={cls}
      type="button"
      disabled={busy}
      onClick={() => { setBusy(true); void createDemo(open).finally(() => setBusy(false)); }}
    >
      {label ?? tr('projects.demo.create')}
    </Button>
  );
}

/**
 * The demo project, the same in Recetas and in Ajustes: without it, «Crear»; with it,
 * «Abrir», «Dejar como nuevo» and «Quitarlo»; with a `demo-project` folder that is not ours, what to
 * do and no button.
 */
export function DemoProjectCard({ place }: { place: DemoPlace }) {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  useEffect(() => { void loadDemo().catch(() => {}); }, []);
  const v = demoView.value;
  if (!v) return null;
  const id = `demo-card-${place}`;
  return (
    <section class="panel demo-card" aria-labelledby={`${id}-title`}>
      <h2 class="h2" id={`${id}-title`}>{tr(place === 'settings' && v.state !== 'there' ? 'settings.demoCreate' : 'projects.demo.title')}</h2>
      <span class="meta">{tr('projects.demo.lead')}</span>
      {v.state === 'foreign' || v.state === 'unknown'
        ? <p class="error" role="status">{tr(v.state === 'foreign' ? 'projects.demo.foreign' : 'projects.demo.unknown')}</p>
        : <span class="meta mono">{tr('projects.demo.where', { path: v.path })}</span>}
      <div class="actions">
        {v.state === 'none' && <DemoProjectCreate place={place} />}
        {v.state === 'there' && v.projectId && (
          <>
            <Button variant="primary" type="button" onClick={() => go('project', v.projectId!)}>{tr('projects.demo.open')}</Button>
            <Button type="button" ariaHaspopup="dialog" disabled={busy} onClick={() => changeDemo(v, 'reset')}>{tr('projects.demo.reset')}</Button>
            <Button type="button" ariaHaspopup="dialog" disabled={busy} onClick={() => changeDemo(v, 'remove')}>{tr('projects.demo.remove')}</Button>
          </>
        )}
      </div>
    </section>
  );
}
