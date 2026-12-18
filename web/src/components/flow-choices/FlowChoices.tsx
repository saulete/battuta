import { useState } from 'preact/hooks';
import type { ComponentChildren } from 'preact';
import type { FlowInputView } from '../../../../src/shared/api.ts';
import { t } from '../../store.ts';
import { Button, Checkbox, Field, StatusBadge } from '../../design/primitives.tsx';
import { FolderPicker } from '../FolderPicker.tsx';
import { entriesOf, folderOf, splitPath, writesOf, type ChoiceProblem, type FlowAsks, type FlowChoiceValue } from './choices.ts';
import { FlowWritingChoice } from './FlowWriting.tsx';
import { FlowSafety } from './FlowSafety.tsx';
import './flow-choices.css';

/**
 * The fichas «por completar» of a flow (Flujos, segunda parte, C3; mockup 2, «El borrador»): one per
 * thing it reads, each with the flow's own words and the picker (a folder, or a file filtered by the
 * extensions it takes), the folder where it leaves files, «mover en vez de copiar» where it leaves
 * the person's own files elsewhere (off, and saying it moves the original) and how it leaves each
 * file. Every path comes from the picker: there is no field to type one, and a session never fills
 * one. The card and «Cambiar» in «Qué hace» use the same fichas; the tops and the brakes go folded in
 * «Seguridad» (FlowSafety), below them or, with `safety` off, where the card puts it.
 */

interface Props {
  asks: FlowAsks;
  value: FlowChoiceValue;
  onChange: (v: FlowChoiceValue) => void;
  /** A prefix for the ids of the fichas' fields (two cards may be on one page). */
  idPrefix: string;
  /** Where the picker opens when the ficha has nothing and nothing was chosen on this card yet: the project's folder. */
  start: string | null;
  /** A change of a routine: the fichas that came with what it had, by id (`output`), with that path. */
  carried?: Record<string, string>;
  /** The server refused a place or the tops: said on its ficha. */
  problem?: ChoiceProblem | null;
  disabled?: boolean;
  /** «Cambiar»: the brake of another index is said, not offered (its libraries were installed when the routine was created). */
  indexKept?: boolean;
  /** «Seguridad» below the fichas (the default); off, the card shows it further down. */
  safety?: boolean;
}

/** One ficha: its question, «listo» or «por completar», the flow's words, what is picked and the button of the picker. */
function Ficha({ id, question, explica, path, hint, error, disabled, kept, onPick, children }: {
  id: string; question: string; explica: string; path: string; hint?: string | undefined; error?: string | undefined; disabled?: boolean | undefined;
  /** Still what the routine had before this change. */ kept?: boolean | undefined;
  onPick: () => void; children?: ComponentChildren;
}) {
  const tr = t.value;
  const where = path ? splitPath(path) : null;
  const help = [error ? `${id}-err` : '', kept ? `${id}-kept` : '', hint ? `${id}-hint` : ''].filter(Boolean).join(' ');
  return (
    <li class={`fc-ficha ${path && !error ? 'is-done' : 'is-todo'}`} data-choice={id}>
      <div class="fc-ficha-head">
        <span class="fc-ficha-q" id={`${id}-q`}>{question}</span>
        <StatusBadge tone={path && !error ? 'green' : 'amber'}>{tr(path && !error ? 'flows.choices.done' : 'flows.choices.todo')}</StatusBadge>
      </div>
      <p class="fc-ficha-text" id={`${id}-x`}>{explica}</p>
      <div class="fc-ficha-place">
        {where
          ? <span class="fc-ficha-path"><span class="fc-ficha-name">{where.name}</span><span class="fc-ficha-parent mono">{where.parent}</span></span>
          : <span class="fc-ficha-none">{tr('flows.choices.none')}</span>}
        <Button size="sm" type="button" disabled={disabled} ariaDescribedby={`${id}-q ${id}-x${help ? ` ${help}` : ''}`} onClick={onPick}>
          {tr(path ? 'flows.choices.change' : 'flows.choices.pick')}
        </Button>
      </div>
      {kept && <p class="fc-ficha-hint" id={`${id}-kept`}>{tr('flows.choices.kept')}</p>}
      {hint && <p class="fc-ficha-hint" id={`${id}-hint`}>{hint}</p>}
      {error && <p class="fc-ficha-error bad-text" id={`${id}-err`} role="alert">{error}</p>}
      {children}
    </li>
  );
}

export function FlowChoices({ asks, value, onChange, idPrefix, start, carried, problem, disabled, indexKept, safety = true }: Props) {
  const tr = t.value;
  const [picking, setPicking] = useState<FlowInputView | 'output' | null>(null);
  /** The folder last chosen on this card (a file's own folder): the next ficha's picker opens there. */
  const [last, setLast] = useState<string | null>(null);
  const entries = entriesOf(asks);
  const errorAt = (at: string) => (problem?.at === at ? tr(problem.text) : undefined);
  const pickingEntry = picking && picking !== 'output' ? picking : null;
  const pick = (path: string) => {
    if (picking === 'output') onChange({ ...value, output: path });
    else if (picking) onChange({ ...value, inputs: { ...value.inputs, [picking.id]: path } });
    setLast(pickingEntry?.kind === 'file' ? folderOf(path) : path);
    setPicking(null);
  };
  // What the ficha already has (a file's folder), else the folder last chosen on this card, else the project.
  const own = pickingEntry ? value.inputs[pickingEntry.id] : value.output;
  const pickStart = own ? (pickingEntry?.kind === 'file' ? folderOf(own) : own) : last ?? start;

  return (
    <section class="fc-choices" aria-labelledby={`${idPrefix}-choices`}>
      <h3 id={`${idPrefix}-choices`} class="flow-card-h">{tr('flows.choices.title')}</h3>
      {(entries.length > 0 || asks.output) && <ul class="fc-fichas">
        {entries.map((e) => (
          <Ficha
            key={e.id}
            id={`${idPrefix}-in-${e.id}`}
            question={tr(e.kind === 'file' ? 'flows.choices.inputFile' : 'flows.choices.inputFolder')}
            explica={e.explica}
            path={value.inputs[e.id] ?? ''}
            kept={!!carried?.[e.id] && carried[e.id] === value.inputs[e.id]}
            hint={e.kind === 'file' && e.accept?.length ? tr('flows.choices.accepts', { exts: e.accept.join(' · ') }) : undefined}
            error={errorAt(e.id)}
            disabled={disabled}
            onPick={() => setPicking(e)}
          />
        ))}
        {asks.output && (
          <Ficha
            id={`${idPrefix}-out`}
            question={tr('flows.choices.output')}
            explica={asks.output.explica}
            path={value.output}
            kept={!!carried?.output && carried.output === value.output}
            hint={tr(writesOf(asks).some((w) => value.writing[w.step]?.mode === 'mismo') ? 'flows.choices.outputNoteSame' : 'flows.choices.outputNote')}
            error={errorAt('output')}
            disabled={disabled}
            onPick={() => setPicking('output')}
          >
            {!!value.output && entries.some((e) => e.kind === 'folder' && value.inputs[e.id] === value.output) && (
              <p class="fc-ficha-hint">{tr('flows.choices.outputSame')}</p>
            )}
            {asks.output.places && (
              <div class="fc-move">
                <Field inline id={`${idPrefix}-move`} label={tr('flows.choices.move')} hint={tr(value.move ? 'flows.choices.moveOn' : 'flows.choices.moveOff')}>
                  <Checkbox checked={value.move} disabled={disabled} onChange={(ev) => onChange({ ...value, move: (ev.target as HTMLInputElement).checked })} />
                </Field>
              </div>
            )}
            <FlowWritingChoice asks={asks} value={value} onChange={onChange} idPrefix={idPrefix} error={errorAt('writing')} disabled={disabled} />
          </Ficha>
        )}
      </ul>}
      <p class="fv-step-meta">{tr('flows.choices.note')}</p>
      {safety && <FlowSafety asks={asks} value={value} onChange={onChange} idPrefix={idPrefix} problem={problem ?? null} {...(disabled ? { disabled } : {})} {...(indexKept ? { indexKept } : {})} />}
      {picking && (
        <FolderPicker
          start={pickStart}
          files={pickingEntry?.kind === 'file'}
          seeFiles={pickingEntry?.kind !== 'file'}
          {...(pickingEntry?.accept ? { accept: pickingEntry.accept } : {})}
          onPick={pick}
          onClose={() => setPicking(null)}
        />
      )}
    </section>
  );
}
