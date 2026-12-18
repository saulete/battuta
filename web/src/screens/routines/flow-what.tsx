import { useEffect, useState } from 'preact/hooks';
import { routeQuery, t } from '../../store.ts';
import { api } from '../../api.ts';
import { BannerBar, Button, PaperSheet, SegmentedControl } from '../../design/primitives.tsx';
import { FlowExamplesNote, FlowSteps, FlowTrial, librariesText } from '../../components/FlowSteps.tsx';
import { FlowDrawing } from '../../components/flow-drawing/index.ts';
import { reachByStep } from '../../../../src/shared/flow-reach.ts';
import type { FlowRoutineView, RoutineView } from '../../../../src/shared/api.ts';
import { Facts, lang } from './parts.tsx';
import { FlowChosen, asksAnything, brakesOffText } from '../../components/flow-choices/index.ts';
import { DEFAULT_ASSISTANT } from '../../../../src/shared/assistants.ts';
import { FlowTrust } from './flow-trust.tsx';
import { canvasAddress } from '../automate-canvas.tsx';
import './flow-what.css';

/**
 * «Qué hace» of a routine with steps (plan of Flujos, P8b): what it does first — its steps from its
 * stored copy, as a list or as the drawing —, then what the person chose for it (what it reads,
 * where it leaves files, whether it moves them) with «Cambiar», then its examples. How it was
 * accepted and whether it may run here live in Ajustes; only a flow that cannot run until its box is
 * ticked again says so on top. Changes go through «Editar con IA» in «···». The server decides all
 * of it; this only paints it, and everything from the flow's files is text.
 */

type StepsView = 'list' | 'drawing';
const VIEW_KEY = 'battuta.flowStepsView';

/** The way the person last looked at a flow's steps, on this device; an old address of the drawing tab opens it. */
function firstView(): StepsView {
  if (routeQuery.value.get('tab') === 'drawing') return 'drawing';
  try { return localStorage.getItem(VIEW_KEY) === 'drawing' ? 'drawing' : 'list'; } catch { return 'list'; }
}

export function FlowWhat({ r }: { r: RoutineView }) {
  const tr = t.value;
  const [view, setView] = useState<FlowRoutineView | null>(null);
  const [failed, setFailed] = useState(false);
  const [tick, setTick] = useState(0);
  const [stepsView, setStepsView] = useState<StepsView>(firstView);
  const pickView = (v: StepsView) => {
    setStepsView(v);
    // An old address of the drawing tab would bring the drawing back on reload: it becomes «Qué hace».
    if (routeQuery.value.get('tab') === 'drawing') canvasAddress({ tab: 'what' }, { replace: true });
    try { localStorage.setItem(VIEW_KEY, v); } catch { /* a private window keeps it for the page */ }
  };

  useEffect(() => {
    let on = true;
    setFailed(false);
    void api.flowRoutine(r.id).then((v) => { if (on) setView(v); }, () => { if (on) setFailed(true); });
    return () => { on = false; };
  }, [r.id, tick]);

  if (failed) {
    return (
      <PaperSheet class="flow-what-desk">
        <div class="flow-what">
          <p class="bad-text" role="alert">{tr('flows.what.loadFailed')}</p>
          <p><Button type="button" onClick={() => setTick((n) => n + 1)}>{tr('flows.flowCard.retry')}</Button></p>
        </div>
      </PaperSheet>
    );
  }
  if (!view) {
    return (
      <PaperSheet class="flow-what-desk">
        <div class="flow-what"><p class="fv-step-meta" role="status">{tr('flows.what.loading')}</p></div>
      </PaperSheet>
    );
  }

  return (
    <PaperSheet class="flow-what-desk">
      <div class="flow-what">
        {view.draftChanged && <BannerBar tone="amber">{tr('flows.what.draftChanged')}</BannerBar>}
        <FlowTrust key={`trust-${view.runs}`} routineId={r.id} view={view} onChanged={() => setTick((n) => n + 1)} problem />

        <section class="flow-what-sec" aria-labelledby="fw-steps">
          <div class="flow-what-head">
            <h2 id="fw-steps" class="flow-what-h">{tr('flows.flowCard.steps')}</h2>
            <SegmentedControl size="sm" phone="segments" label={tr('flows.what.viewLabel')} value={stepsView} onChange={pickView}
              options={[{ value: 'list', label: tr('flows.what.viewList') }, { value: 'drawing', label: tr('flows.what.viewDrawing') }]} />
          </div>
          {view.steps.some((s) => s.reach) && (
            <div class="flow-what-reach">
              <p class="flow-what-text"><strong>{tr('flows.flowCard.reachTitle')}</strong></p>
              <ul class="flow-what-list">{reachByStep(view.steps, tr).map((x, i) => <li key={i}>{x}</li>)}</ul>
            </div>
          )}
          {stepsView === 'drawing'
            ? <FlowDrawing steps={view.steps} noun={view.noun} />
            : (
              <FlowSteps
                steps={view.steps}
                noun={view.noun}
                edit={{ routineId: r.id, assistant: r.assistant ?? DEFAULT_ASSISTANT, defaultModel: view.defaultModel ?? null, onSaved: setView }}
              />
            )}
        </section>

        <section class="flow-what-sec" aria-labelledby="fw-files">
          <h2 id="fw-files" class="flow-what-h">{tr('flows.what.files')}</h2>
          {asksAnything(view)
            ? <FlowChosen routineId={r.id} view={view} start={r.projectPath} onSaved={setView} />
            : <Facts rows={[
              ['flows.flowCard.reads', <>
                {tr('flows.flowCard.readsCases', { folder: view.cases.folder, pattern: view.cases.pattern })}
                {view.reads.length > 0 && <> · {view.reads.join(' · ')}</>}
              </>],
              ['flows.flowCard.writes', view.writes.length > 0 ? view.writes.join(' · ') : tr('flows.flowCard.writesNone')],
              ...(view.libraries.length > 0 ? [['flows.choices.installs', <>{librariesText(view.libraries)} <span class="fv-step-meta">{tr('flows.choices.installedNote')}</span></>] as const] : []),
              // A flow of the first form has no places to change, only the brake of another index its libraries needed.
              ...(view.chosen?.allow?.otherIndex ? [['flows.brakes.offTitle', brakesOffText(view, view.chosen.allow, tr).join(' ')] as const] : []),
            ]} />}
        </section>

        <section class="flow-what-sec" aria-labelledby="fw-examples">
          <h2 id="fw-examples" class="flow-what-h">{tr('flows.flowCard.examples')}</h2>
          {view.examples
            ? <><FlowTrial examples={view.examples} lang={lang()} /><FlowExamplesNote noun={view.noun} by={view.examples.by} /></>
            : <p class="fv-step-meta">{view.examplesProblem ? tr('flows.flowCard.examplesProblem') : tr('flows.flowCard.noExamples')}</p>}
        </section>
      </div>
    </PaperSheet>
  );
}
