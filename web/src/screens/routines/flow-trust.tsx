import { useState } from 'preact/hooks';
import { appState, t } from '../../store.ts';
import { api } from '../../api.ts';
import { dayTime } from '../../routines.ts';
import { BannerBar, Button } from '../../design/primitives.tsx';
import { StepEnclosureNotice } from '../../components/StepEnclosure.tsx';
import { showToast } from '../../toast.ts';
import type { FlowRoutineView } from '../../../../src/shared/api.ts';
import { asksAnything } from '../../components/flow-choices/index.ts';
import { lang } from './parts.tsx';
import './flow-what.css';

/**
 * How a flow was accepted and whether it may run on this computer now, with the box again where its
 * enclosure was lost. It lives in Ajustes: nobody needs it to know what the flow does. Only when the
 * flow cannot run until the box is ticked again (`problem`) does «Qué hace» show it on top, in amber,
 * so a flow that stopped says why where the person looks; the warning that several people share this
 * Battuta stays on top too. The server decides all of it.
 */
export function FlowTrust({ routineId, view, onChanged, problem = false }: {
  routineId: string;
  view: FlowRoutineView;
  /** The box was ticked again: the view is read anew. */
  onChanged: () => void;
  /** «Qué hace»: only what stops the flow, in amber, and the warning that several people share it; nothing else. */
  problem?: boolean;
}) {
  const tr = t.value;
  const [checked, setChecked] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const needsBox = view.runs === 'needs-confirmation';
  if (problem && !needsBox) {
    // It can run: «Qué hace» keeps only the warning that this Battuta is several people's.
    return view.enclosure.sharedOnline
      ? <section class="flow-what-sec flow-trust-problem" aria-label={tr('flows.what.runsTitle')}><BannerBar tone="amber">{tr('flows.flowCard.sharedOnline')}</BannerBar></section>
      : null;
  }

  const confirm = async () => {
    if (!checked || confirming) return;
    setConfirming(true);
    setNotice(null);
    try {
      await api.confirmFlowRoutine(routineId, view.print);
      showToast(tr('flows.what.confirmed'), undefined);
      setChecked(false);
      onChanged();
    } catch {
      setNotice(tr('flows.what.confirmFailed'));
      onChanged();
    } finally {
      setConfirming(false);
    }
  };

  const caseFolder = asksAnything(view) ? tr('flows.choices.casesChosen') : tr('flows.flowCard.caseFolder', { folder: view.cases.folder });
  const runs = (
    <>
      {needsBox && (problem
        ? <BannerBar tone="amber" role="alert">{tr('flows.what.runsNeeds')}</BannerBar>
        : <p class="flow-what-text">{tr('flows.what.runsNeeds')}</p>)}
      {view.runs === 'ok' && <p class="flow-what-text">{tr('flows.what.runsOk')}</p>}
      {view.enclosure.sharedOnline && <BannerBar tone="amber">{tr('flows.flowCard.sharedOnline')}</BannerBar>}
      {view.enclosure.hasCode && (
        <StepEnclosureNotice
          steps={view.enclosure}
          cases={caseFolder}
          lost={needsBox}
          {...(needsBox ? { confirm: { checked, onChange: setChecked } } : {})}
          online={view.enclosure.online === true}
        />
      )}
      {needsBox && (
        <div class="actions">
          <Button type="button" variant="primary" disabled={!checked || confirming} onClick={() => void confirm()}>
            {tr(confirming ? 'flows.what.confirming' : 'flows.what.confirm')}
          </Button>
        </div>
      )}
      {notice && <p class="bad-text" role="alert">{notice}</p>}
    </>
  );
  if (problem) return <section class="flow-what-sec flow-trust-problem" aria-label={tr('flows.what.runsTitle')}>{runs}</section>;

  const who = view.acceptedBy && view.acceptedBy !== 'local' && view.acceptedBy !== appState.value?.person ? view.acceptedBy : null;
  const accepted = view.acceptance === 'enclosed'
    ? tr('flows.what.acceptedEnclosed')
    : view.acceptance === 'partial' ? tr('flows.what.acceptedPartial') : tr('flows.what.acceptedConfirmed');
  const acceptedWhen = view.acceptedAt ? dayTime(lang(), view.acceptedAt) : null;
  return (
    <>
      <section key={`fw-runs-${view.runs}`} class="rt-settings-sec" aria-labelledby="fw-runs">
        <h2 id="fw-runs" class="rt-settings-h">{tr('flows.what.runsTitle')}</h2>
        {runs}
      </section>
      <section class="rt-settings-sec" aria-labelledby="fw-accepted">
        <h2 id="fw-accepted" class="rt-settings-h">{tr('flows.what.acceptedTitle')}</h2>
        <p class="flow-what-text">{accepted}</p>
        {acceptedWhen && (
          <p class="fv-step-meta">{who ? tr('flows.what.acceptedBy', { who, when: acceptedWhen }) : tr('flows.what.acceptedByYou', { when: acceptedWhen })}</p>
        )}
      </section>
    </>
  );
}
