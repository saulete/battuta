import { useEffect, useRef, useState } from 'preact/hooks';
import { t, appState } from '../../../store.ts';
import { dayTime } from '../../../routines.ts';
import { SchedulePicker } from '../../../components/SchedulePicker.tsx';
import { Field, Select } from '../../../design/primitives.tsx';
import type { RoutineView } from '../../../../../src/shared/api.ts';
import { useSetting } from './use-setting.ts';
import type { RoutineChange, SaveResult } from './save.ts';

type Save = (change: RoutineChange, before: RoutineChange) => Promise<SaveResult>;

/**
 * «Cuándo»: the frequency and hour with the picker the rest of Battuta uses, «si está apagado» and the
 * next run in words. Each choice saves itself; a refusal puts the picker back as the server has it.
 */
export function WhenSection({ r, save, locked }: { r: RoutineView; save: Save; locked: boolean }) {
  const tr = t.value;
  const l = appState.value?.lang ?? 'es';
  const [schedule, setSchedule] = useState(r.schedule);
  const [pickerKey, setPickerKey] = useState(0);
  const emitted = useRef(r.schedule);
  const latest = useRef(r.schedule);
  useEffect(() => {
    latest.current = r.schedule;
    if (r.schedule !== emitted.current) {
      emitted.current = r.schedule;
      setSchedule(r.schedule);
      setPickerKey((k) => k + 1);
    }
  }, [r.schedule]);
  const onSchedule = (cron: string | null): void => {
    if (cron === null || cron === emitted.current) return;
    const before = emitted.current;
    emitted.current = cron;
    setSchedule(cron);
    void save({ schedule: cron }, { schedule: before }).then((out) => {
      if (out.ok) return;
      emitted.current = latest.current;
      setSchedule(latest.current);
      setPickerKey((k) => k + 1);
    });
  };
  const [missed, pickMissed] = useSetting<RoutineView['missed']>(r.missed,
    (next, before) => save({ missed: next }, { missed: before }).then((x) => x.ok));
  const next = r.paused ? tr('routines.settings.nextPaused')
    : r.next !== null ? dayTime(l, r.next) : tr('routines.settings.nextNone');
  return (
    <section class="rt-settings-sec" aria-labelledby="rt-when-h">
      <h2 id="rt-when-h" class="rt-settings-h">{tr('automate.canvas.when')}</h2>
      <div class="rt-settings-schedule">
        <span id="rt-schedule-label" class="ds-field-label">{tr('routines.picker.modes')}</span>
        <fieldset class="rt-settings-sched" disabled={locked}>
          <legend class="sr-only">{tr('automate.canvas.when')}</legend>
          <SchedulePicker key={pickerKey} value={schedule} onChange={onSchedule} idPrefix="rt-sched" hideLegend compact labelledBy="rt-schedule-label" />
        </fieldset>
      </div>
      <Field layout="row" id="rt-missed" label={tr('routines.missed')}>
        <Select size="sm" value={missed} disabled={locked} onChange={(e) => pickMissed((e.target as HTMLSelectElement).value as RoutineView['missed'])}>
          <option value="once">{tr('routines.missedOnce')}</option>
          <option value="skip">{tr('routines.missedSkip')}</option>
        </Select>
      </Field>
      <Field layout="row" label={tr('routines.settings.next')} labelFor={false}>
        <span>{next}</span>
      </Field>
    </section>
  );
}
