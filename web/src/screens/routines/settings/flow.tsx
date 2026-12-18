import { useEffect, useState } from 'preact/hooks';
import { t } from '../../../store.ts';
import { api } from '../../../api.ts';
import { isOn } from '../../../modules.ts';
import { Button } from '../../../design/primitives.tsx';
import type { FlowRoutineView, RoutineView } from '../../../../../src/shared/api.ts';
import { FlowTrust } from '../flow-trust.tsx';
import { MemorySection } from './memory.tsx';
import { MailSendSection } from './mail-send.tsx';

/** Battuta's own tool that sends mail as the routine (`battuta__enviar_correo`), as a step's reach names it. */
const sendsMail = (view: FlowRoutineView): boolean =>
  view.steps.some((s) => s.reach?.tools?.some((x) => x.connector === 'battuta' && x.tool === 'enviar_correo'));

/**
 * The part of a flow's Ajustes that is a flow's own: its memory, «Correo» when a step sends mail (or
 * a permission given before still stands), and, last, how it was accepted and whether it may run
 * here. It reads the flow's stored copy once, as «Qué hace» does; if it cannot, «Correo» stays, since
 * hiding a permission nobody can see would be worse than one section too many.
 */
export function FlowSettings({ r }: { r: RoutineView }) {
  const tr = t.value;
  const [view, setView] = useState<FlowRoutineView | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    let on = true;
    setFailed(false);
    void api.flowRoutine(r.id).then((v) => { if (on) setView(v); }, () => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [r.id, tick]);
  return (
    <>
      <MemorySection routineId={r.id} />
      {isOn('mail') && <MailSendSection routineId={r.id} sends={view ? sendsMail(view) : failed} />}
      {failed && (
        <p class="rt-settings-note bad-text" role="alert">
          {tr('flows.what.loadFailed')}{' '}
          <Button variant="link" type="button" onClick={() => setTick((n) => n + 1)}>{tr('flows.flowCard.retry')}</Button>
        </p>
      )}
      {view && <FlowTrust key={`trust-${view.runs}`} routineId={r.id} view={view} onChanged={() => setTick((n) => n + 1)} />}
    </>
  );
}
