import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { Button } from '../design/primitives.tsx';
import { createDemo, skipDemo } from '../demo-project.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';

/**
 * The first start's last step, once the profile is chosen, whatever it is: «¿Quieres
 * probar con un proyecto de ejemplo?». Asked once to each person; either answer ends it, and the
 * demo stays in Recetas and Ajustes. «Crear» has the focus; Escape is «Ahora no».
 */
export function DemoOffer() {
  const tr = t.value;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  useEffect(() => { document.getElementById('demo-offer-create')?.focus(); }, []);
  const later = () => { if (!busy) { setBusy(true); void skipDemo().finally(() => setBusy(false)); } };
  // A demo-project folder that is not ours answers the question: the card in Recetas and Ajustes
  // says what to do. Any other failure keeps it, with why, to try again.
  const create = () => {
    setBusy(true);
    setError(null);
    void createDemo(true, true).then((r) => { if (r.ok) return; if (r.foreign) void skipDemo(); else setError(r.why); }).finally(() => setBusy(false));
  };
  return (
    <main class="first-start">
      <div role="dialog" aria-modal="true" aria-labelledby="demo-offer-title" aria-describedby="demo-offer-body" class="demo-offer"
        onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); later(); } }}>
        <h1 id="demo-offer-title">{tr('projects.demo.askTitle')}</h1>
        <p id="demo-offer-body" class="meta">{tr('projects.demo.askBody')}</p>
        <div class="actions">
          <Button variant="primary" id="demo-offer-create" type="button" disabled={busy} onClick={create}>{tr('projects.demo.askCreate')}</Button>
          <Button type="button" disabled={busy} onClick={later}>{tr('projects.demo.askLater')}</Button>
        </div>
        {error && <p class="error" role="alert">{tr(error)}</p>}
        <p class="meta">{tr('projects.demo.askHint')}</p>
      </div>
    </main>
  );
}
