import { useEffect, useState } from 'preact/hooks';
import { t } from '../store.ts';
import { api } from '../api.ts';
import { Button, Sheet } from '../design/primitives.tsx';
import { isOn } from '../modules.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import type { PythonRuntimeView } from '../../../src/shared/api.ts';
import { StepEnclosureNotice } from '../components/StepEnclosure.tsx';

const WHY: Record<NonNullable<PythonRuntimeView['reason']>, Key> = {
  network: 'status.python.why.network', damaged: 'status.python.why.damaged', disk: 'status.python.why.disk',
  folder: 'status.python.why.folder', noexec: 'status.python.why.noexec', other: 'status.python.why.other',
};

/** Estado's line for the Python of the routines' steps of code: its state in words. */
export function pythonLine(p: PythonRuntimeView): string {
  const tr = t.value;
  if (p.state === 'ready') return tr('status.python.ready', { version: p.version });
  if (p.state === 'downloading') {
    if (!p.total) return tr('status.python.downloading');
    // All of it received: it is being taken out and checked.
    const received = p.received ?? 0;
    return received >= p.total ? tr('status.python.checking') : tr('status.python.downloadingPart', { percent: Math.floor((received / p.total) * 100) });
  }
  if (p.state === 'failed') return tr('status.python.failed', { reason: tr(WHY[p.reason ?? 'other']) });
  if (p.state === 'unsupported') return tr('status.python.unsupported');
  return tr('status.python.absent', { version: p.version });
}

/**
 * The Python Battuta brings for the routines (plan of Flujos, §3), while Rutinas is on: downloaded,
 * being downloaded, or why not; «Descargar ahora» instead of waiting for the first routine that needs it.
 */
export function PythonStatus() {
  const tr = t.value;
  const on = isOn('routines');
  const [p, setP] = useState<PythonRuntimeView | null>(null);
  const [unfolded, setUnfolded] = useState(false);
  useEffect(() => { if (on) void api.pythonRuntime().then(setP, () => {}); else setP(null); }, [on]);
  // While it downloads, asked again every two seconds.
  useEffect(() => {
    if (p?.state !== 'downloading') return;
    const timer = setInterval(() => { void api.pythonRuntime().then(setP, () => {}); }, 2000);
    return () => clearInterval(timer);
  }, [p?.state]);
  if (!on || !p) return null;
  const body = (
    <>
      <span class="meta ds-meta">{tr('status.python.hint')}</span>
      <div class="panel ds-sheet ds-sheet--flat ds-sheet--unpadded st-list" role="status" aria-live="polite" aria-busy={p.state === 'downloading'}>
        <div class="st-row">
          <span class={`dot ${p.state === 'ready' ? 'dot-ok' : p.state === 'failed' ? 'dot-yours' : 'dot-idle'}`} aria-hidden="true" />
          <span class="st-grow">{pythonLine(p)}</span>
        </div>
      </div>
      {p.steps && <StepEnclosureNotice steps={p.steps} />}
      {(p.state === 'absent' || p.state === 'failed') && (
        <div class="actions"><Button size="sm" type="button" onClick={() => void api.downloadPython().then(setP, () => {})}>{tr(p.state === 'failed' ? 'status.python.retry' : 'status.python.download')}</Button></div>
      )}
    </>
  );
  // Ready, or not offered here, it is for whoever helps: folded. Missing, failed or on its way, it
  // asks for «Descargar» or says how it goes, so it is not folded; nor is an enclosure that does
  // not cover the steps fully, whose notice says what a step can reach.
  const asks = p.state === 'absent' || p.state === 'failed' || p.state === 'downloading' || (!!p.steps && p.steps.coverage !== 'full');
  return (
    <Sheet class="st-section st-python" elevated={false} title={tr('status.python.title')} fold={asks ? undefined : { open: unfolded, onToggle: () => setUnfolded((o) => !o) }}>
      {body}
    </Sheet>
  );
}
