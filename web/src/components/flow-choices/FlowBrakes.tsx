import type { FlowAllowView } from '../../../../src/shared/api.ts';
import { t } from '../../store.ts';
import { Checkbox, Field } from '../../design/primitives.tsx';
import { indexesOf, type FlowAsks } from './choices.ts';

/**
 * The brakes of a flow the person may turn off (Flujos, tanda 2, «Los frenos»): on by default, each a
 * box «Permitir …» whose line says what it lets through once ticked. Those of what leaves only for a
 * flow that leaves files for the person; another index only for one whose libraries name one, and
 * there it is needed to create it. In «Cambiar» (`indexKept`) the index is said, not offered: its
 * libraries were installed when the routine was created. «Sin topes» lives with the tops.
 */
export function FlowBrakes({ asks, allow, onChange, idPrefix, error, disabled, indexKept }: {
  asks: FlowAsks;
  allow: FlowAllowView;
  onChange: (a: FlowAllowView) => void;
  idPrefix: string;
  error?: string | undefined;
  disabled?: boolean | undefined;
  indexKept?: boolean;
}) {
  const tr = t.value;
  const indexes = indexesOf(asks);
  if (!asks.output && !indexes.length) return null;
  const set = (k: keyof FlowAllowView, on: boolean) => {
    const next = { ...allow };
    if (on) next[k] = true;
    else delete next[k];
    onChange(next);
  };
  const box = (k: 'anyFormula' | 'runnable' | 'otherIndex', label: string, hint: string) => (
    <li class="fc-brake">
      <Field inline id={`${idPrefix}-brake-${k}`} label={label} hint={hint}>
        <Checkbox checked={allow[k] === true} disabled={disabled} onChange={(e) => set(k, (e.target as HTMLInputElement).checked)} />
      </Field>
    </li>
  );
  const where = indexes.join(', ');
  return (
    <section class="fc-brakes" aria-labelledby={`${idPrefix}-brakes`} data-choice="brakes">
      <h3 id={`${idPrefix}-brakes`} class="flow-card-h">{tr('flows.brakes.title')}</h3>
      <p class="fc-ficha-hint">{tr('flows.brakes.lead')}</p>
      <ul class="fc-brake-list">
        {asks.output && box('anyFormula', tr('flows.brakes.anyFormula'), tr(allow.anyFormula ? 'flows.brakes.anyFormulaOff' : 'flows.brakes.anyFormulaOn'))}
        {asks.output && box('runnable', tr('flows.brakes.runnable'), tr(allow.runnable ? 'flows.brakes.runnableOff' : 'flows.brakes.runnableOn'))}
        {indexes.length > 0 && (indexKept
          ? <li class="fc-brake"><p class="fc-ficha-text">{tr('flows.brakes.otherIndexOff', { indexes: where })}</p><p class="fc-ficha-hint">{tr('flows.brakes.otherIndexKept')}</p></li>
          : box('otherIndex', tr('flows.brakes.otherIndex'), tr(allow.otherIndex ? 'flows.brakes.otherIndexOff' : 'flows.brakes.otherIndexOn', { indexes: where })))}
      </ul>
      <p class="fc-ficha-hint">{tr('flows.brakes.fixed')}</p>
      {error && <p class="fc-ficha-error bad-text" role="alert">{error}</p>}
    </section>
  );
}

/** The brakes turned off, each with what it lets through, for «Qué hace»; empty when all are on. */
export function brakesOffText(asks: FlowAsks, allow: FlowAllowView | undefined, tr: typeof t.value): string[] {
  const a = allow ?? {};
  const out: string[] = [];
  if (a.anyFormula) out.push(tr('flows.brakes.anyFormulaOff'));
  if (a.runnable) out.push(tr('flows.brakes.runnableOff'));
  if (a.noTops) out.push(tr('flows.brakes.noTopsOff'));
  if (a.otherIndex) out.push(tr('flows.brakes.otherIndexOff', { indexes: indexesOf(asks).join(', ') }));
  return out;
}
