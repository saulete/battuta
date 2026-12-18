import { useEffect, useState } from 'preact/hooks';
import { t } from '../../../store.ts';
import { api } from '../../../api.ts';
import { Button } from '../../../design/primitives.tsx';
import { ConfirmBox } from '../parts.tsx';
import type { FlowMemoryView } from '../../../../../src/shared/api.ts';

/**
 * «Memoria del flujo» in the Ajustes of a routine with steps (memory.ts in the core): the object the
 * split and the end steps read as `estado.json`, folded until the person asks for it, with «Empezar
 * de cero» and «Volver a la anterior». The server decides both; this only paints what it answers.
 */
export function MemorySection({ routineId }: { routineId: string }) {
  const tr = t.value;
  const [view, setView] = useState<FlowMemoryView | null>(null);
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let on = true;
    setFailed(false);
    void api.flowMemory(routineId).then((v) => { if (on) setView(v); }, () => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [routineId]);

  const run = async (action: () => Promise<FlowMemoryView>) => {
    if (busy) return;
    setBusy(true);
    try { setView(await action()); } finally { setBusy(false); }
  };
  const empty = !view || Object.keys(view.estado).length === 0;
  const body = failed
    ? <p class="meta" role="alert">{tr('flows.memory.loadFailed')}</p>
    : !view
      ? <p class="meta" role="status">{tr('flows.memory.loading')}</p>
      : (
        <div class="rt-settings-read">
          <p class="rt-settings-desc">{tr('flows.memory.what')}</p>
          {empty && <p class="meta">{tr('flows.memory.empty')}</p>}
          {!empty && (
            <div class="rt-settings-action">
              <Button variant="link" type="button" ariaExpanded={open} onClick={() => setOpen(!open)}>
                {tr(open ? 'flows.memory.hide' : 'flows.memory.show')}
              </Button>
            </div>
          )}
          {!empty && open && <pre class="code rt-settings-command">{JSON.stringify(view.estado, null, 2)}</pre>}
          <div class="rt-settings-action">
            <Button size="sm" type="button" disabled={busy || empty} onClick={() => setConfirming(true)}>{tr('flows.memory.reset')}</Button>
            <Button size="sm" type="button" disabled={busy || !view.canGoBack} onClick={() => void run(() => api.backFlowMemory(routineId))}>{tr('flows.memory.back')}</Button>
          </div>
          {confirming && (
            <ConfirmBox
              text={tr('flows.memory.resetAsk')}
              action={tr('flows.memory.reset')}
              onYes={() => { setConfirming(false); void run(() => api.resetFlowMemory(routineId)); }}
              onNo={() => setConfirming(false)}
            />
          )}
        </div>
      );

  return (
    <section class="rt-settings-sec" aria-labelledby="rt-memory-h">
      <h2 id="rt-memory-h" class="rt-settings-h">{tr('flows.memory.title')}</h2>
      {body}
    </section>
  );
}
