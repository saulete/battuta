import { useState } from 'preact/hooks';
import { toChildArray, type ComponentChildren } from 'preact';
import { t } from '../../store.ts';
import { Button, Checkbox, Field, Input, Sheet } from '../../design/primitives.tsx';
import { indexesOf, limitsOf, type ChoiceProblem, type FlowAsks, type FlowChoiceValue, type LimitsTyped } from './choices.ts';
import { FlowBrakes } from './FlowBrakes.tsx';

/**
 * «Seguridad» of a flow: the tops of what it leaves and the brakes the person may turn off, folded
 * under one line, since they come on and nobody needs them to create a flow. Folding hides nothing
 * that protects: the server applies them with their defaults either way. While something in it
 * needs the person (a brake turned off, a top that is not a number, another index to allow, or the
 * server refusing one of them) it is open and does not fold.
 */

interface Props {
  asks: FlowAsks;
  value: FlowChoiceValue;
  onChange: (v: FlowChoiceValue) => void;
  idPrefix: string;
  problem?: ChoiceProblem | null;
  disabled?: boolean;
  /** «Cambiar»: the brake of another index is said, not offered. */
  indexKept?: boolean;
  /** What else belongs here on the card: the libraries it installs. */
  children?: ComponentChildren;
}

/** The tops of what the flow leaves, in words, three fields to raise or lower them within their ceilings, and «Sin topes». */
function Tops({ asks, value, onChange, idPrefix, error, disabled }: Pick<Props, 'asks' | 'value' | 'onChange' | 'idPrefix' | 'disabled'> & { error?: string | undefined }) {
  const tr = t.value;
  const c = asks.output!.ceilings;
  const checked = limitsOf(asks, value.limits);
  const [open, setOpen] = useState(!checked.ok || !!error);
  const none = value.allow.noTops === true;
  const noTops = (
    <Field inline id={`${idPrefix}-notops`} label={tr('flows.brakes.noTops')} hint={none ? tr('flows.brakes.noTopsOff') : undefined}>
      <Checkbox checked={none} disabled={disabled} onChange={(e) => {
        const on = (e.target as HTMLInputElement).checked;
        const { noTops: _was, ...rest } = value.allow;
        onChange({ ...value, allow: on ? { ...rest, noTops: true } : rest });
      }} />
    </Field>
  );
  if (none) return <div class="fc-tops">{noTops}{error && <p class="fc-ficha-error bad-text" role="alert">{error}</p>}</div>;
  const set = (k: keyof LimitsTyped, s: string) => onChange({ ...value, limits: { ...value.limits, [k]: s } });
  const mb = (b: number) => Math.round(b / 1024 / 1024);
  const field = (k: keyof LimitsTyped, label: string) => (
    <Field id={`${idPrefix}-top-${k}`} label={label} error={!checked.ok && checked.bad === k ? tr('flows.choices.topBad') : undefined}>
      <Input type="number" inputMode="numeric" min={1} step={1} value={value.limits[k]} disabled={disabled} onInput={(e) => set(k, (e.target as HTMLInputElement).value)} />
    </Field>
  );
  return (
    <div class="fc-tops">
      <p class="fc-ficha-hint">
        {checked.ok
          ? tr('flows.choices.tops', { files: checked.limits.files, fileMb: mb(checked.limits.fileBytes), totalMb: mb(checked.limits.totalBytes) })
          : tr('flows.choices.topsBad')}
        {' '}
        <Button variant="link" type="button" ariaExpanded={open} disabled={disabled} onClick={() => setOpen((x) => !x)}>{tr('flows.choices.topsChange')}</Button>
      </p>
      {open && (
        <div class="fc-tops-fields">
          {field('files', tr('flows.choices.topFiles', { max: c.files }))}
          {field('fileMb', tr('flows.choices.topFileMb', { max: mb(c.fileBytes) }))}
          {field('totalMb', tr('flows.choices.topTotalMb', { max: mb(c.totalBytes) }))}
        </div>
      )}
      {noTops}
      {error && <p class="fc-ficha-error bad-text" role="alert">{error}</p>}
    </div>
  );
}

/** Whether something in «Seguridad» needs the person now: then it shows open. */
export function safetyNeedsYou(asks: FlowAsks, value: FlowChoiceValue, problem: ChoiceProblem | null | undefined, indexKept: boolean): boolean {
  const off = Object.values(value.allow).some((on) => on === true);
  const index = !indexKept && indexesOf(asks).length > 0 && !value.allow.otherIndex;
  const tops = !!asks.output && !limitsOf(asks, value.limits).ok;
  const refused = problem?.at === 'brakes' || problem?.at === 'limits';
  return off || index || tops || refused;
}

export function FlowSafety({ asks, value, onChange, idPrefix, problem, disabled, indexKept = false, children }: Props) {
  const tr = t.value;
  const needs = safetyNeedsYou(asks, value, problem, indexKept);
  // Folded only while nothing in it needs the person: then it has no fold at all, so a refusal,
  // a brake turned off or a top to fix can never sit hidden while «Crear» waits on it.
  const [open, setOpen] = useState(false);
  const indexes = indexesOf(asks);
  if (!asks.output && !indexes.length && toChildArray(children).length === 0) return null;
  const errorAt = (at: string) => (problem?.at === at ? tr(problem.text) : undefined);
  const off = Object.values(value.allow).filter((on) => on === true).length;
  const summary = asks.output && !limitsOf(asks, value.limits).ok ? tr('flows.choices.topsBad')
    : off > 0 ? tr('flows.safety.someOff', { n: off })
    : asks.output || indexes.length ? tr('flows.safety.allOn')
    : tr('flows.safety.other');
  return (
    <Sheet
      class="fc-safety"
      elevated={false}
      title={tr('flows.safety.title')}
      subtitle={summary}
      {...(needs ? {} : { fold: { open, onToggle: () => setOpen((v) => !v) } })}
    >
      {asks.output && <Tops asks={asks} value={value} onChange={onChange} idPrefix={idPrefix} error={errorAt('limits')} disabled={disabled} />}
      <FlowBrakes asks={asks} allow={value.allow} onChange={(allow) => onChange({ ...value, allow })} idPrefix={idPrefix} error={errorAt('brakes')} disabled={disabled} {...(indexKept ? { indexKept } : {})} />
      {children}
    </Sheet>
  );
}
