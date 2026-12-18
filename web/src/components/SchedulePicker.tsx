import { useEffect, useId, useRef, useState } from 'preact/hooks';
import { t, appState } from '../store.ts';
import { api } from '../api.ts';
import { cronText, dayTime, serverZone } from '../routines.ts';
import { technicalOn } from '../modules.ts';
import { parseCron } from '../../../src/shared/cron.ts';
import { scheduleOf, cronOf, HOUR_STEPS, MAX_MONTH_DAY, type Schedule, type ScheduleMode } from '../../../src/shared/schedule.ts';
import { fieldA11y } from '../builder/form-note.tsx';
import { DesignIcon } from '../design/Icon.tsx';
import { Field, Input, SegmentedControl, Select } from '../design/primitives.tsx';
import type { Key } from '../../../src/shared/i18n/t.ts';

const MODES: ScheduleMode[] = ['daily', 'weekdays', 'days', 'monthly', 'hours', 'advanced'];
/** The schedules in words: all there is without the development tools. */
const PLAIN = MODES.filter((m) => m !== 'advanced');
/** The week as it is read, Monday first. */
const WEEK = [1, 2, 3, 4, 5, 6, 0];
const two = (n: number) => String(n).padStart(2, '0');
/** How long the preview waits for the typing to stop before asking the server. */
const PREVIEW_WAIT_MS = 300;

/** The hour and minute a mode keeps, so switching modes does not lose the time. */
const timeOf = (s: Schedule): { hour: number; minute: number } => (s.mode === 'advanced' ? { hour: 9, minute: 0 } : s.mode === 'hours' ? { hour: 9, minute: s.minute } : { hour: s.hour, minute: s.minute });

function switchTo(mode: ScheduleMode, from: Schedule, expr: string): Schedule {
  const { hour, minute } = timeOf(from);
  switch (mode) {
    case 'daily': return { mode, hour, minute };
    case 'weekdays': return { mode, hour, minute };
    case 'days': return { mode, days: from.mode === 'days' ? from.days : from.mode === 'weekdays' ? [1, 2, 3, 4, 5] : [1], hour, minute };
    case 'monthly': return { mode, day: from.mode === 'monthly' ? from.day : 1, hour, minute };
    case 'hours': return { mode, every: from.mode === 'hours' ? from.every : 1, minute };
    case 'advanced': return { mode, expr };
  }
}

/** The cron a mode writes, or the reason it cannot (no day chosen, an expression that is not one). */
function written(s: Schedule): { cron: string } | { problem: Key } {
  try {
    const cron = cronOf(s);
    return parseCron(cron) ? { cron: cron.trim() } : { problem: 'routines.picker.invalid' };
  } catch (e) {
    return { problem: e instanceof Error && e.message === 'no-days' ? 'routines.picker.noDays' : 'routines.picker.invalid' };
  }
}

/**
 * The schedule picker (spec 6): a few plain modes (every day, Monday to Friday, some days, every
 * month, every X hours) and, with the development tools on (`technicalOn()`), «Avanzado» for any
 * cron; without them it only shows for a schedule saved that no plain mode can say. Below, the schedule in words and the next run,
 * worked out by the server on the clock routines run by. A schedule the person does not touch is
 * handed back exactly as it came, even one only «Avanzado» can show. `onChange` gets the cron, or
 * null while what is chosen cannot be saved (no day, an expression that is not valid).
 */
export function SchedulePicker({ value, onChange, idPrefix, hideLegend, compact = false, labelledBy, invalid = false, describedBy }: {
  value: string; onChange: (cron: string | null) => void; idPrefix?: string;
  /** Under a heading that already says «Cuándo»: the legend stays for screen readers only. */
  hideLegend?: boolean;
  /**
   * A narrow column (the session's «Automatizar»): the modes are one dropdown that starts unchosen
   * when there is no schedule yet, and the time, days or interval appear under it once chosen.
   */
  compact?: boolean;
  /** Compact: the heading that names the dropdown. */
  labelledBy?: string;
  /** Compact: the caller's note says nothing is chosen yet; the dropdown carries it. */
  invalid?: boolean;
  describedBy?: string;
}) {
  const tr = t.value;
  const lang = appState.value?.lang ?? 'es';
  const own = useId();
  const id = idPrefix ?? `sp-${own}`;
  const [s, setS] = useState<Schedule>(() => scheduleOf(value));
  const [touched, setTouched] = useState(false);
  // «Avanzado» is a developer's tool; a routine already saved with such a cron keeps its mode in sight.
  const [savedAdvanced] = useState(() => value.trim() !== '' && scheduleOf(value).mode === 'advanced');
  const modes = technicalOn() || savedAdvanced ? MODES : PLAIN;
  // Compact, with no schedule yet: nothing is chosen until the person picks a mode.
  const unchosen = compact && !touched && value.trim() === '';
  // A draft saved with no schedule, or with one that is not a cron, says so even before it is touched.
  const badInput = value.trim() === '' ? 'routines.picker.empty' : parseCron(value) ? null : 'routines.picker.invalid';
  const out = touched ? written(s) : { cron: value };
  // A value that came from outside (a proposal or a saved draft) is handed back as it is, even if
  // it is not a cron: the picker says the problem and the person keeps what the assistant wrote.
  const cron = touched ? ('cron' in out ? out.cron : null) : value;
  const [preview, setPreview] = useState<{ cron: string; next: number | null } | 'failed' | null>(null);
  const asked = useRef(0);
  useEffect(() => { onChange(cron); }, [cron]);
  // The next run from the server, once the typing stops; an answer to an older question is dropped.
  useEffect(() => {
    if (cron === null) { setPreview(null); return; }
    const n = ++asked.current;
    // A new question: the answer to the last one (or its failure) no longer speaks of this schedule.
    setPreview(null);
    const timer = setTimeout(() => {
      void api.routinePreview(cron).then(
        (p) => { if (n === asked.current) setPreview(p.valid ? { cron, next: p.next[0] ?? null } : null); },
        () => { if (n === asked.current) setPreview('failed'); },
      );
    }, PREVIEW_WAIT_MS);
    return () => clearTimeout(timer);
  }, [cron]);
  const change = (next: Schedule) => { setS(next); setTouched(true); };
  const zone = serverZone();
  const time = (hour: number, minute: number) => `${two(hour)}:${two(minute)}`;
  const onTime = (v: string) => {
    const m = /^(\d{2}):(\d{2})$/.exec(v);
    if (!m || s.mode === 'advanced' || s.mode === 'hours') return;
    change({ ...s, hour: +m[1]!, minute: +m[2]! });
  };
  const dayName = (d: number, style: 'long' | 'narrow') => new Intl.DateTimeFormat(lang, { weekday: style, timeZone: 'UTC' }).format(Date.UTC(2026, 10, 15 + d));
  const problem = touched ? ('problem' in out ? out.problem : null) : badInput;
  const timeDesc = [problem ? `${id}-say` : undefined, zone ? `${id}-zone` : undefined].filter(Boolean).join(' ') || undefined;
  const timeField = s.mode !== 'advanced' && s.mode !== 'hours' && (
    <Field id={`${id}-time`} label={tr('routines.picker.time')}>
      <Input class="sp-time" type="time" required value={time(s.hour, s.minute)} aria-invalid={!!problem || undefined} aria-describedby={timeDesc} onInput={(e) => onTime((e.target as HTMLInputElement).value)} />
    </Field>
  );
  const next = preview && preview !== 'failed' && preview.cron === cron ? preview.next : undefined;
  const pick = (m: ScheduleMode) => { if (unchosen || s.mode !== m) change(switchTo(m, s, cron ?? value)); };
  return (
    <fieldset class={`sp-picker${compact ? ' sp-compact' : ''}`} aria-describedby={unchosen ? undefined : `${id}-say`}>
      <legend class={hideLegend ? 'sr-only' : 'rc-label'}>{tr('routines.picker.legend')}</legend>
      {compact ? (
        <Select size="sm" id={`${id}-mode`} class="sp-mode-select" value={unchosen ? '' : s.mode} aria-labelledby={labelledBy}
          {...fieldA11y(describedBy ?? '', invalid)} onChange={(e) => pick((e.target as HTMLSelectElement).value as ScheduleMode)}>
          {unchosen && <option value="" disabled>{tr('routines.picker.pick')}</option>}
          {modes.map((m) => <option key={m} value={m}>{tr(`routines.picker.mode.${m}`)}</option>)}
        </Select>
      ) : (
        <SegmentedControl
          label={tr('routines.picker.modes')}
          value={s.mode}
          onChange={pick}
          class="sp-modes"
          options={modes.map((m) => ({ value: m, label: tr(`routines.picker.mode.${m}`) }))}
        />
      )}
      {!unchosen && <>
      <div class="sp-row">
        {s.mode === 'days' && (
          <div class="sp-days" role="group" aria-label={tr('routines.picker.days')}>
            {WEEK.map((d) => {
              const on = s.days.includes(d);
              return (
                <label key={d} class={`sp-day${on ? ' on' : ''}`} title={dayName(d, 'long')}>
                  <input type="checkbox" checked={on} aria-label={dayName(d, 'long')} aria-invalid={problem === 'routines.picker.noDays' ? true : undefined} aria-describedby={problem === 'routines.picker.noDays' ? `${id}-say` : undefined}
                    onChange={() => change({ ...s, days: on ? s.days.filter((x) => x !== d) : [...s.days, d].sort((a, b) => a - b) })} />
                  <span aria-hidden="true">{dayName(d, 'narrow')}</span>
                </label>
              );
            })}
          </div>
        )}
        {s.mode === 'monthly' && (
          <Field id={`${id}-day`} label={tr('routines.picker.monthDay')}>
            <Select value={s.day} aria-invalid={!!problem || undefined} aria-describedby={problem ? `${id}-say` : undefined} onChange={(e) => change({ ...s, day: +(e.target as HTMLSelectElement).value })}>
              {Array.from({ length: MAX_MONTH_DAY }, (_, i) => i + 1).map((d) => <option key={d} value={d}>{d}</option>)}
            </Select>
          </Field>
        )}
        {s.mode === 'hours' && (
          <>
            <Field id={`${id}-every`} label={tr('routines.picker.every')}>
              <Select value={s.every} aria-invalid={!!problem || undefined} aria-describedby={problem ? `${id}-say` : undefined} onChange={(e) => change({ ...s, every: +(e.target as HTMLSelectElement).value })}>
                {HOUR_STEPS.map((h) => <option key={h} value={h}>{tr('routines.picker.everyHours', { n: h })}</option>)}
              </Select>
            </Field>
            <Field id={`${id}-minute`} label={tr('routines.picker.minute')}>
              <Input class="sp-minute" type="number" required min={0} max={59} step={1} inputMode="numeric" value={s.minute} aria-invalid={!!problem || undefined} aria-describedby={problem ? `${id}-say` : undefined}
                onInput={(e) => { const v = (e.target as HTMLInputElement).valueAsNumber; if (Number.isInteger(v) && v >= 0 && v <= 59) change({ ...s, minute: v }); }} />
            </Field>
          </>
        )}
        {timeField}
        {s.mode === 'advanced' && (
          <Field id={`${id}-expr`} class="sp-expr" label={tr('routines.picker.expr')}>
            <Input class="mono" value={s.expr} spellcheck={false} autocomplete="off" aria-invalid={!!problem || undefined}
              aria-describedby={[`${id}-expr-help`, problem ? `${id}-say` : undefined].filter(Boolean).join(' ')}
              onInput={(e) => change({ mode: 'advanced', expr: (e.target as HTMLInputElement).value })} />
            <span id={`${id}-expr-help`} class="meta">{tr('routines.picker.exprHelp')}</span>
          </Field>
        )}
      </div>
      {zone && <span id={`${id}-zone`} class="meta">{tr('routines.serverTime', { zone })}</span>}
      <p id={`${id}-say`} class="sp-say" aria-live="polite">
        {problem ? <span class="error">{tr(problem)}</span> : cron !== null && (
          <>
            {cronText(cron, tr)}
            {next !== undefined && <> · {next === null ? tr('routines.picker.nextNone') : tr('routines.picker.next', { when: dayTime(lang, next) })}</>}
            {preview === 'failed' && <> · {tr('routines.picker.nextFailed')}</>}
          </>
        )}
      </p>
      </>}
    </fieldset>
  );
}
