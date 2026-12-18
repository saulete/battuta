import { useState } from 'preact/hooks';
import type { FlowRoutineView } from '../../../../src/shared/api.ts';
import { t } from '../../store.ts';
import { ApiError, api } from '../../api.ts';
import { showToast } from '../../toast.ts';
import { Button, Dialog } from '../../design/primitives.tsx';
import { librariesText } from '../FlowSteps.tsx';
import { FlowChoices } from './FlowChoices.tsx';
import { writingText } from './FlowWriting.tsx';
import { brakesOffText } from './FlowBrakes.tsx';
import { choiceBody, choiceProblem, chosenOf, entriesOf, indexesOf, missingCount, splitPath, type ChoiceProblem } from './choices.ts';

/**
 * What a routine with steps reads and where it leaves files, as the person chose them, in «Qué hace»
 * (Flujos, segunda parte, C3; mockup 3): each place, whether it moves the person's files, its tops,
 * what it installs and the brakes turned off, each with what it lets through (Flujos, tanda 2); and
 * «Cambiar», which opens the same fichas as the card and saves the new places and brakes through the
 * same checks as «Crear». The version, its acceptance and its box do not change.
 */

/** A path as the fichas show it: its name first, and where it is. */
function Place({ path }: { path: string | null | undefined }) {
  const tr = t.value;
  if (!path) return <span class="fc-chosen-none">{tr('flows.choices.none')}</span>;
  const { name, parent } = splitPath(path);
  return <span class="fc-ficha-path"><span class="fc-ficha-name">{name}</span><span class="fc-ficha-parent mono">{parent}</span></span>;
}

/** «Cambiar»: the fichas with what the routine has now, and «Guardar» once all of it is complete and something changed. */
function ChangeDialog({ routineId, view, start, onClose, onSaved }: { routineId: string; view: FlowRoutineView; start: string | null; onClose: () => void; onSaved: (v: FlowRoutineView) => void }) {
  const tr = t.value;
  const [first] = useState(() => chosenOf(view));
  const [value, setValue] = useState(first);
  const [problem, setProblem] = useState<ChoiceProblem | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const missing = missingCount(view, value);
  const changed = JSON.stringify(choiceBody(view, value)) !== JSON.stringify(choiceBody(view, first));
  const save = async () => {
    if (missing || busy || !changed) return;
    setBusy(true);
    setProblem(null);
    setFailed(null);
    try {
      const next = await api.chooseFlowRoutine(routineId, choiceBody(view, value));
      showToast(tr('flows.choices.saved'), undefined);
      onSaved(next);
      onClose();
    } catch (e) {
      const p = choiceProblem(e, view);
      if (p) setProblem(p);
      else setFailed(tr('flows.choices.saveFailed', { detail: e instanceof ApiError ? '' : e instanceof Error ? e.message : '' }));
    } finally { setBusy(false); }
  };
  return (
    <Dialog
      size="wide"
      title={tr('flows.choices.changeTitle')}
      closeLabel={tr('common.cancel')}
      onClose={onClose}
      actions={<>
        <Button type="button" onClick={onClose}>{tr('common.cancel')}</Button>
        <Button type="button" variant="primary" disabled={missing > 0 || busy || !changed} onClick={() => void save()}>{tr(busy ? 'flows.choices.saving' : 'flows.choices.save')}</Button>
      </>}
    >
      <div class="fc-change">
        <p class="fv-step-meta">{tr('flows.choices.changeLead')}</p>
        <FlowChoices asks={view} value={value} onChange={(v) => { setValue(v); setProblem(null); }} idPrefix={`fc-${routineId}`} start={start} problem={problem} disabled={busy} indexKept />
        {failed && <p class="bad-text" role="alert">{failed}</p>}
      </div>
    </Dialog>
  );
}

export function FlowChosen({ routineId, view, start, onSaved }: { routineId: string; view: FlowRoutineView; start: string | null; onSaved: (v: FlowRoutineView) => void }) {
  const tr = t.value;
  const [changing, setChanging] = useState(false);
  const entries = entriesOf(view);
  const chosen = view.chosen;
  const pathOf = (id: string) => chosen?.inputs?.find((x) => x.id === id)?.path ?? (entries.length === 1 ? chosen?.input : null);
  const tops = view.output ? chosen?.limits ?? null : null;
  const mb = (b: number) => Math.round(b / 1024 / 1024);
  const noTops = chosen?.allow?.noTops === true;
  // «Sin topes» is said with the tops; the other brakes turned off, each with what it lets through.
  const off = brakesOffText(view, { ...chosen?.allow, noTops: undefined }, tr);
  const brakes = !!view.output || indexesOf(view).length > 0;
  return (
    <div class="fc-chosen">
      <dl class="rt-facts">
        {entries.map((e) => (
          <div key={e.id} class="rt-fact">
            <dt class="meta">{tr(e.kind === 'file' ? 'flows.choices.readsFile' : 'flows.choices.readsFolder')}</dt>
            <dd><Place path={pathOf(e.id)} /><span class="fc-chosen-text">{e.explica}</span></dd>
          </div>
        ))}
        {view.reads.length > 0 && (
          <div class="rt-fact"><dt class="meta">{tr('flows.choices.readsProject')}</dt><dd>{view.reads.join(' · ')}</dd></div>
        )}
        {view.output && (
          <div class="rt-fact">
            <dt class="meta">{tr('flows.choices.leavesIn')}</dt>
            <dd><Place path={chosen?.output} /><span class="fc-chosen-text">{view.output.explica}</span></dd>
          </div>
        )}
        {(view.output?.writes ?? []).map((w) => (
          <div key={`w-${w.step}`} class="rt-fact" data-writing={w.step}>
            {/* Several steps leave files: the label says which by its number, short; the step's own sentence goes under the value, where it has room. */}
            {(view.output?.writes?.length ?? 0) > 1 && view.steps.some((s) => s.id === w.step) ? (
              <>
                <dt class="meta">{tr('flows.choices.writeHowStep', { n: view.steps.findIndex((s) => s.id === w.step) + 1 })}</dt>
                <dd>{writingText(chosen?.writing?.[w.step] ?? w, view.output?.versions)}<span class="fc-chosen-text">{w.explica}</span></dd>
              </>
            ) : (
              <>
                <dt class="meta">{tr('flows.choices.writeHow')}</dt>
                <dd>{writingText(chosen?.writing?.[w.step] ?? w, view.output?.versions)}</dd>
              </>
            )}
          </div>
        ))}
        {view.output?.places && (
          <div class="rt-fact">
            <dt class="meta">{tr('flows.choices.moveTitle')}</dt>
            <dd>{tr(chosen?.move ? 'flows.choices.movesYes' : 'flows.choices.movesNo')}</dd>
          </div>
        )}
        {tops && (
          <div class="rt-fact">
            <dt class="meta">{tr('flows.choices.topsTitle')}</dt>
            <dd>{noTops ? tr('flows.brakes.noTopsOff') : tr('flows.choices.topsShort', { files: tops.files, fileMb: mb(tops.fileBytes), totalMb: mb(tops.totalBytes) })}</dd>
          </div>
        )}
        {brakes && (
          <div class="rt-fact" data-fact="brakes">
            <dt class="meta">{tr(off.length ? 'flows.brakes.offTitle' : 'flows.brakes.title')}</dt>
            <dd>{off.length ? <ul class="fc-brake-off">{off.map((x) => <li key={x}>{x}</li>)}</ul> : tr('flows.brakes.allOn')}</dd>
          </div>
        )}
        {view.libraries.length > 0 && (
          <div class="rt-fact">
            <dt class="meta">{tr('flows.choices.installs')}</dt>
            <dd>{librariesText(view.libraries)}<span class="fc-chosen-text">{tr('flows.choices.installedNote')}</span></dd>
          </div>
        )}
      </dl>
      <div class="actions">
        <Button size="sm" type="button" icon="pencil" onClick={() => setChanging(true)}>{tr('flows.choices.changeChosen')}</Button>
        <span class="fv-step-meta">{tr('flows.choices.changeHint')}</span>
      </div>
      {changing && <ChangeDialog routineId={routineId} view={view} start={start} onClose={() => setChanging(false)} onSaved={onSaved} />}
    </div>
  );
}
