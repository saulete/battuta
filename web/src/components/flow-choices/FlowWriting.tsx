import type { FlowOutputWrite, FlowWriting, FlowWritingMode } from '../../../../src/shared/api.ts';
import { t } from '../../store.ts';
import { Checkbox, Field, Input, Select } from '../../design/primitives.tsx';
import { writesOf, writingFrom, type FlowAsks, type FlowChoiceValue, type WritingTyped } from './choices.ts';
import { shortName } from '../flow-drawing/source.ts';

/**
 * How each step writes the files it leaves where the person chose (Flujos, tanda 2, «Cómo se escribe
 * cada salida»): «Siempre el mismo, reemplazado», «Uno nuevo cada vuelta» with «Guardar solo los
 * últimos 30», or «Uno por caso». The flow proposes it; the person changes it here, on the card and
 * in «Cambiar», and «Qué hace» says it in a line (writingText).
 */

const MODE_KEY = { mismo: 'flows.choices.writeSame', nuevo: 'flows.choices.writeNew', por_caso: 'flows.choices.writePerCase' } as const;

/** The modes a step offers: the same file or a new one each run for a step at the end of the run; one per case or the same for a case's step; and always what it has now. */
function modesOf(w: FlowOutputWrite, now: FlowWritingMode): FlowWritingMode[] {
  const base: FlowWritingMode[] = w.perRun ? ['mismo', 'nuevo'] : ['por_caso', 'mismo', 'nuevo'];
  return base.includes(now) ? base : [...base, now];
}

/** How a step writes, in one line, as «Qué hace» says it. */
export function writingText(w: FlowWriting, versions: { perFile: number; days: number } | undefined): string {
  const tr = t.value;
  if (w.mode === 'mismo') return tr('flows.choices.writeSameShort', { n: versions?.perFile ?? 20, days: versions?.days ?? 90 });
  if (w.mode === 'nuevo') return w.keep === null ? tr('flows.choices.writeNewAll') : tr('flows.choices.writeNewKeep', { n: w.keep });
  return tr('flows.choices.writePerCaseShort');
}

export function FlowWritingChoice({ asks, value, onChange, idPrefix, error, disabled }: {
  asks: FlowAsks; value: FlowChoiceValue; onChange: (v: FlowChoiceValue) => void; idPrefix: string; error?: string | undefined; disabled?: boolean | undefined;
}) {
  const tr = t.value;
  const writes = writesOf(asks);
  if (!writes.length) return null;
  const versions = asks.output?.versions;
  const set = (step: string, typed: WritingTyped) => onChange({ ...value, writing: { ...value.writing, [step]: typed } });
  return (
    <div class="fc-writing">
      {writes.map((w) => {
        const typed = value.writing[w.step] ?? { mode: w.mode, limit: w.keep !== null, keep: String(w.keep ?? 30) };
        const id = `${idPrefix}-write-${w.step}`;
        const bad = typed.mode === 'nuevo' && typed.limit && !writingFrom(typed);
        const hint = typed.mode === 'mismo'
          ? tr('flows.choices.writeSameHint', { n: versions?.perFile ?? 20, days: versions?.days ?? 90 })
          : typed.mode === 'nuevo'
            ? tr(typed.limit ? 'flows.choices.writeNewHint' : 'flows.choices.writeAllHint')
            : tr('flows.choices.writeAllHint');
        return (
          <div key={w.step} class="fc-writing-step" data-writing={w.step}>
            <Field id={id} label={writes.length > 1 ? tr('flows.choices.writeHowOf', { step: shortName(w.explica, 60) }) : tr('flows.choices.writeHow')} hint={hint}>
              <Select value={typed.mode} disabled={disabled} onChange={(e) => set(w.step, { ...typed, mode: (e.target as HTMLSelectElement).value as FlowWritingMode })}>
                {modesOf(w, typed.mode).map((m) => <option key={m} value={m}>{tr(MODE_KEY[m])}</option>)}
              </Select>
            </Field>
            {typed.mode === 'nuevo' && (
              <div class="fc-writing-keep">
                <Field inline id={`${id}-limit`} label={tr('flows.choices.writeKeepOn')}>
                  <Checkbox checked={typed.limit} disabled={disabled} onChange={(e) => set(w.step, { ...typed, limit: (e.target as HTMLInputElement).checked })} />
                </Field>
                {typed.limit && (
                  <Field id={`${id}-keep`} label={tr('flows.choices.writeKeepN')} error={bad ? tr('flows.choices.writeKeepBad') : undefined}>
                    <Input type="number" size="sm" inputMode="numeric" min={1} step={1} value={typed.keep} disabled={disabled} onInput={(e) => set(w.step, { ...typed, keep: (e.target as HTMLInputElement).value })} />
                  </Field>
                )}
              </div>
            )}
          </div>
        );
      })}
      {error && <p class="fc-ficha-error bad-text" role="alert">{error}</p>}
    </div>
  );
}
