import { useEffect, useRef, useState } from 'preact/hooks';
import { signal } from '@preact/signals';
import { t, appState, go } from '../store.ts';
import { api } from '../api.ts';
import { DesignIcon } from '../design/Icon.tsx';
import { routinesView, focusedRun, routineReadiness, readinessReasonText, type RoutineFilter } from '../routines.ts';
import { limitReached, shownCloud } from '../usage.ts';
import { sessions } from '../sessions.ts';
import type { CalendarItem, CalendarSource, CalendarSubscriptionView, CalendarView } from '../../../src/shared/api.ts';
import type { Key } from '../../../src/shared/i18n/t.ts';
import { Button, Dialog, Field, IconButton, SegmentedControl, TextArea } from '../design/primitives.tsx';
import {
  MODES, LOOKS, LOOK_KEY, addDays, byDay, byHour, calendarInputs, chipsOf, dayStart, daysOf, firstDayOfWeek, historyGaps, rangeOf, shift, titleOf, unitOf,
  type CalendarMode, type Chip, type Look,
} from '../routine-calendar.ts';

/**
 * Rutinas en un calendario (spec 6): what ran and what is to come, by day, week
 * (the default) or month. Read only: a past run opens in Rutinas as it is, a future one opens its
 * routine; nothing is edited or dragged here. It only reads (GET), also when the page boots into it.
 */

/**
 * The view and the day it shows: kept while Battuta's tab is open, so going to a run and back finds it
 * as it was. No day chosen (null) is today, whatever day that is by now: a tab left open overnight
 * moves on by itself; «Anterior», «Siguiente» or a day pin one, «Hoy» lets go of it.
 */
const calendarMode = signal<CalendarMode>('week');
const calendarAnchor = signal<number | null>(null);

const MODE_KEY: Record<CalendarMode, Key> = { day: 'calendar.mode.day', week: 'calendar.mode.week', month: 'calendar.mode.month' };
/** A sign for each look besides its colour (shape, not only colour): skipped a dash, next and running a ring and a disc. */
const GLYPH: Record<Look, string> = { ok: '✓', failed: '✕', asked: '!', running: '', skipped: '–', recovered: '↺', next: '' };
/** How many chips a day of the month shows before «+N más». */
const MONTH_SHOWN = 3;
/** The server pushes its changes; the calendar reads again a moment after the last one that moves a mark. */
const RELOAD_MS = 800;

const lang = () => appState.value?.lang ?? 'es';
const hm = (at: number) => new Intl.DateTimeFormat(lang(), { hour: '2-digit', minute: '2-digit' }).format(at);

/** «07:00», or in the day view «09:00–17:45» for a chip that stands for several (the others say it in its tooltip). */
function chipTime(c: Chip, wide: boolean): string {
  return c.count > 1 && c.until > c.at && dayStart(c.until) === dayStart(c.at) && wide ? `${hm(c.at)}–${hm(c.until)}` : hm(c.at);
}

function ChipButton({ c, source, going, wide }: { c: Chip; source: CalendarSource | undefined; going: boolean; wide: boolean }) {
  const tr = t.value;
  const title = source?.title ?? c.key;
  const state = c.look === 'skipped' ? tr(c.count > 1 ? 'calendar.skippedMany' : 'calendar.state.skipped', { n: c.count }) : tr(LOOK_KEY[c.look]);
  const late = c.items.some((i) => i.recovered) && c.look !== 'recovered' ? ` · ${tr('calendar.late')}` : '';
  // A skipped streak that began before the days shown says when it began.
  const start = Math.min(c.at, ...c.items.map((i) => (i.state === 'skipped' ? i.run?.at ?? i.at : i.at)));
  const day = new Intl.DateTimeFormat(lang(), { weekday: 'short', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(start);
  const when = c.until > start ? `${day}–${hm(c.until)}` : day;
  // Its assistant off or not ready, or its model gone: what is ahead will not start, said on each chip.
  const routine = c.key.startsWith('r-') ? routinesView.value.routines.find((r) => `r-${r.id}` === c.key) : undefined;
  const ready = routine ? routineReadiness(routine) : null;
  const blocked = ready && c.look === 'next' ? tr('calendar.wontStart', { reason: readinessReasonText(ready) }) : source?.assistantOff && c.look === 'next' ? tr('calendar.assistantOff') : '';
  const label = [title, `${state}${late}`, c.count > 1 && c.look !== 'skipped' ? tr('calendar.times', { n: c.count }) : '', when, going && c.look === 'next' ? tr('calendar.going') : '', blocked].filter(Boolean).join(' · ');
  const open = () => {
    // A past one opens that run (the latest of a chip that stands for several); one to come, its row.
    const run = [...c.items].reverse().find((i) => i.run)?.run;
    focusedRun.value = run && c.key.startsWith('r-') ? { routineId: run.routineId, run } : null;
    // A routine with steps lives in Flujos; the calendar is one view of both lists.
    go(routine?.kind === 'flow' ? 'flows' : 'routines', c.key);
  };
  return (
    <button type="button" class={`cal-chip look-${c.look}${blocked ? ' assistant-off' : ''}`} title={label} aria-label={label} onClick={open}>
      <span class={`cal-mark run-${c.look}`} aria-hidden="true">{GLYPH[c.look]}</span>
      <span class="cal-chip-time mono">{chipTime(c, wide)}</span>
      {/* The count goes with the name, so a narrow column wraps both rather than cutting the name. */}
      <span class="cal-chip-name"><span class="cal-chip-title">{title}</span>{c.count > 1 && <span class="cal-chip-n"> {tr('calendar.times', { n: c.count })}</span>}</span>
    </button>
  );
}

function Chips({ items, sources, max, onMore, wide = false }: { items: CalendarItem[]; sources: Map<string, CalendarSource>; max?: number; onMore?: () => void; wide?: boolean }) {
  const tr = t.value;
  const chips = chipsOf(items);
  const shown = max !== undefined && chips.length > max ? chips.slice(0, max - 1) : chips;
  return (
    <>
      {shown.map((c) => <ChipButton key={c.id} c={c} source={sources.get(c.key)} going={!!sources.get(c.key)?.going} wide={wide} />)}
      {shown.length < chips.length && <Button variant="link" class="cal-more" type="button" onClick={onMore}>{tr('calendar.more', { n: chips.length - shown.length })}</Button>}
    </>
  );
}

function Legend({ info }: { info: string | null }) {
  const tr = t.value;
  return (
    <div class="cal-legend meta">
      <span class="cal-legend-list" role="list" aria-label={tr('calendar.legend')}>
        {LOOKS.map((l) => <span key={l} class="cal-legend-item" role="listitem"><span class={`cal-mark run-${l}`} aria-hidden="true">{GLYPH[l]}</span>{tr(LOOK_KEY[l])}</span>)}
      </span>
      {/* With every class shown, the «only to come» rule of the others is a sign with its words on hover or focus. */}
      {info && <span class="cal-info" tabIndex={0} role="note" title={info} aria-label={info}><DesignIcon name="help" size={13} /></span>}
    </div>
  );
}

/** Classes that show nothing looking back (they keep no past in Battuta). */
const NO_PAST: readonly RoutineFilter[] = ['scheduled', 'session', 'cloud'];

/** What the calendar cannot show, said once so an empty past is not read as «it did not run». */
function Notes({ data, from, filter }: { data: CalendarView; from: number; filter: RoutineFilter }) {
  const tr = t.value;
  const l = lang();
  const gaps = filter === 'all' || filter === 'local' ? historyGaps(data.sources, from, data.now) : [];
  const day = (at: number) => new Intl.DateTimeFormat(l, { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }).format(at);
  const partial = data.cutAfter !== undefined || data.sources.some((s) => s.partialAfter !== undefined);
  // Said in full only when the filter shows just such a class; with «Todas», the sign in the legend.
  const past = from < data.now && NO_PAST.includes(filter);
  if (!gaps.length && !partial && !past) return null;
  return (
    <div class="cal-notes">
      {gaps.length > 0 && (
        <p class="meta cal-note" role="note">
          {tr('calendar.history', { n: data.kept })}{' '}
          {gaps.slice(0, 3).map((g, i) => <span key={g.title}>{i > 0 ? ' · ' : ''}{tr('calendar.historySince', { name: g.title, when: day(g.since) })}</span>)}
          {gaps.length > 3 ? ` · ${tr('calendar.historyMore', { n: gaps.length - 3 })}` : ''}
        </p>
      )}
      {past && <p class="meta cal-note">{tr('calendar.pastNote')}</p>}
      {partial && <p class="meta cal-note">{tr('calendar.partial')}</p>}
    </div>
  );
}

function WeekView({ days, items, sources, now, onDay }: { days: number[]; items: CalendarItem[]; sources: Map<string, CalendarSource>; now: number; onDay: (d: number) => void }) {
  const tr = t.value;
  const l = lang();
  const per = byDay(items, days[0]!, addDays(days.at(-1)!, 1));
  const today = dayStart(now);
  return (
    <div class="cal-week">
      {days.map((d) => {
        const list = per.get(d) ?? [];
        const before = list.filter((i) => now > i.at);
        const after = list.filter((i) => i.at >= now);
        return (
          <section key={d} class={`panel cal-day${d === today ? ' today' : ''}${d < today ? ' past' : ''}`} aria-label={new Intl.DateTimeFormat(l, { weekday: 'long', day: 'numeric', month: 'long' }).format(d)}>
            <button type="button" class="cal-day-head" onClick={() => onDay(d)}>
              <span class="cal-dow">{new Intl.DateTimeFormat(l, { weekday: 'short' }).format(d).replace(/\.$/, '')}</span>
              <span class="cal-date">{new Date(d).getDate()}</span>
              {d === today && <span class="cal-today-tag">{tr('calendar.today')}</span>}
            </button>
            <div class="cal-day-body">
              {list.length === 0 && <span class="meta cal-none">{tr('calendar.nothing')}</span>}
              <Chips items={before} sources={sources} />
              {d === today && list.length > 0 && <div class="cal-now" role="separator" aria-label={tr('calendar.now', { time: hm(now) })}><span>{hm(now)}</span></div>}
              <Chips items={after} sources={sources} />
            </div>
          </section>
        );
      })}
    </div>
  );
}

function DayView({ day, items, sources, now }: { day: number; items: CalendarItem[]; sources: Map<string, CalendarSource>; now: number }) {
  const tr = t.value;
  const hours = byHour(items, day);
  if (!hours.length) return <div class="panel cal-dayview"><p class="meta cal-empty">{tr('calendar.empty')}</p></div>;
  const nowHour = dayStart(now) === day ? new Date(now).getHours() : null;
  return (
    <div class="panel cal-dayview">
      {hours.map(({ hour, items: list }) => (
        <div key={hour} class={`cal-hour${nowHour === hour ? ' now' : ''}`}>
          <span class="cal-hour-label mono">{hm(new Date(day).setHours(hour, 0, 0, 0))}</span>
          <div class="cal-hour-chips"><Chips items={list} sources={sources} wide /></div>
        </div>
      ))}
    </div>
  );
}

function MonthView({ days, month, items, sources, now, onDay }: { days: number[]; month: number; items: CalendarItem[]; sources: Map<string, CalendarSource>; now: number; onDay: (d: number) => void }) {
  const tr = t.value;
  const l = lang();
  const per = byDay(items, days[0]!, addDays(days.at(-1)!, 1));
  const today = dayStart(now);
  return (
    <div class="cal-month">
      <div class="cal-month-row cal-month-head" aria-hidden="true">
        {days.slice(0, 7).map((d) => <span key={d} class="meta cal-month-dow">{new Intl.DateTimeFormat(l, { weekday: 'short' }).format(d).replace(/\.$/, '')}</span>)}
      </div>
      {Array.from({ length: days.length / 7 }, (_, w) => (
        <div key={w} class="cal-month-row">
          {days.slice(w * 7, w * 7 + 7).map((d) => (
            <div key={d} class={`cal-cell${new Date(d).getMonth() !== month ? ' out' : ''}${d === today ? ' today' : ''}`}>
              <button type="button" class="cal-cell-date" aria-label={new Intl.DateTimeFormat(l, { weekday: 'long', day: 'numeric', month: 'long' }).format(d)} onClick={() => onDay(d)}>{new Date(d).getDate()}</button>
              <Chips items={per.get(d) ?? []} sources={sources} max={MONTH_SHOWN} onMore={() => onDay(d)} />
              {!(per.get(d) ?? []).length && <span class="sr-only">{tr('calendar.nothing')}</span>}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}

/** Whether the page is served from this machine: then only a local calendar can reach the address. */
const servedLocally = (): boolean => ['127.0.0.1', 'localhost', '::1', '[::1]'].includes(location.hostname);

/**
 * The read-only link for other calendars: create it, copy the address, revoke it. The
 * page never sees the token after this run of Battuta, so an address made before a restart shows the
 * line that explains why it cannot be shown again, and creating a new one replaces it. Esc or
 * «Cerrar» closes it.
 */
function SubscriptionDialog({ onClose }: { onClose: () => void }) {
  const tr = t.value;
  const local = servedLocally();
  const [data, setData] = useState<CalendarSubscriptionView | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Key | null>(null);
  const [copied, setCopied] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  /** Reads the link's state, again when the first read failed. */
  const load = (): void => {
    setError(null);
    void api.routineCalendarSubscription().then(setData, () => setError('calendar.subscription.failed'));
  };
  useEffect(load, []);
  const make = async () => {
    setBusy(true); setError(null);
    try { const v = await api.createRoutineCalendarSubscription(); setData({ url: v.url, createdAt: v.createdAt }); setCopied(false); }
    catch { setError('calendar.subscription.createFailed'); } finally { setBusy(false); }
  };
  const revoke = async () => {
    setBusy(true); setError(null);
    try { await api.revokeRoutineCalendarSubscription(); setData({ url: null, createdAt: null }); setCopied(false); }
    catch { setError('calendar.subscription.revokeFailed'); } finally { setBusy(false); }
  };
  const copy = async () => {
    if (!data?.url) return;
    try { await navigator.clipboard.writeText(data.url); setCopied(true); } catch { /* it is on screen to copy by hand */ }
  };
  const has = data !== null && data.createdAt !== null;
  return (
    <Dialog
      class="cal-sub"
      title={tr('calendar.subscription.title')}
      onClose={onClose}
      initialFocus={() => close.current}
      actions={<>
        {data && (!has || !data.url) && <Button variant="primary" type="button" disabled={busy} onClick={() => void make()}>{tr('calendar.subscription.create')}</Button>}
        {has && <Button variant="danger" type="button" disabled={busy} onClick={() => void revoke()}>{tr('calendar.subscription.revoke')}</Button>}
        {!data && error && <Button type="button" onClick={load}>{tr('calendar.retry')}</Button>}
        <Button ref={close} id="cal-sub-close" type="button" onClick={onClose}>{tr('calendar.subscription.close')}</Button>
      </>}
    >
        {error && <p class="banner" role="status">{tr(error)}</p>}
        {data && (
          <>
            {!has && <p>{tr(local ? 'calendar.subscription.leadLocal' : 'calendar.subscription.lead')}</p>}
            {has && data.url && (
              <>
                <Field label={tr('calendar.subscription.address')}>
                  <div class="cal-sub-row">
                    <TextArea class="mono cal-sub-url" readOnly rows={3} value={data.url} onFocus={(e) => e.currentTarget.select()} />
                    <Button class="cal-sub-copy" type="button" disabled={busy} onClick={() => void copy()}>{tr(copied ? 'calendar.subscription.copied' : 'calendar.subscription.copy')}</Button>
                  </div>
                </Field>
              </>
            )}
            {has && !data.url && <p>{tr('calendar.subscription.unavailable')}</p>}
            <p class="meta cal-sub-note">{tr(local ? 'calendar.subscription.noteLocal' : 'calendar.subscription.note')}</p>
          </>
        )}
    </Dialog>
  );
}

/**
 * `onList`: «‹ Lista», first in its bar, back to the list (the calendar is opened from Rutinas' «···»);
 * `focusList`: it takes the focus on opening (the «···» that opened it is gone).
 */
export function RoutinesCalendar({ filter, onList, focusList = false }: { filter: RoutineFilter; onList?: () => void; focusList?: boolean }) {
  const tr = t.value;
  useEffect(() => { if (focusList) document.getElementById('cal-list')?.focus(); }, [focusList]);
  const l = lang();
  // «Now» moves each minute (its line, and today itself past midnight) without asking the server.
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const i = setInterval(() => setNow(Date.now()), 60_000); return () => clearInterval(i); }, []);
  const mode = calendarMode.value;
  const anchor = calendarAnchor.value ?? now;
  const first = firstDayOfWeek(l);
  const { from, to } = rangeOf(mode, anchor, first);
  const unit = unitOf(mode);
  const [data, setData] = useState<CalendarView | null>(null);
  const [failed, setFailed] = useState(false);
  const [subOpen, setSubOpen] = useState(false);
  const asked = useRef(0);
  const load = () => {
    const n = ++asked.current;
    void api.routineCalendar(from, to, unit).then((v) => { if (n === asked.current) { setData(v); setFailed(false); } }, () => { if (n === asked.current) setFailed(true); });
  };
  useEffect(load, [from, to, unit]);
  // Read again a moment after a change that moves a mark: a run, a routine, a scheduled message, a
  // session's own tasks, the cloud's list, a plan limit or a hold that starts or ends. Not the
  // clock's look every 30 s, nor every session event.
  const v = routinesView.value;
  const inputs = calendarInputs(v.routines, v.scheduled, sessions.value, shownCloud.value.routines, { limit: limitReached.value, gate: appState.value?.gate }, { claude: appState.value?.claudeCode?.on, opencode: appState.value?.opencode?.on });
  const seen = useRef(inputs);
  useEffect(() => {
    if (seen.current === inputs) return;
    seen.current = inputs;
    const timer = setTimeout(load, RELOAD_MS);
    return () => clearTimeout(timer);
  }, [inputs]);

  const sources = new Map((data?.sources ?? []).map((s) => [s.key, s]));
  const current = data && data.from === from && data.to === to && data.unit === unit;
  const items = (current ? data.items : []).filter((i) => filter === 'all' || sources.get(i.key)?.cls === filter);
  const toDay = (d: number) => { calendarAnchor.value = d; calendarMode.value = 'day'; };
  const days = daysOf(from, to);
  // With «Todas» and some class that keeps no past, the rule is one sign in the legend.
  const info = filter === 'all' && from < now && data?.sources.some((s) => s.cls !== 'local') ? tr('calendar.pastNote') : null;
  return (
    <div class="cal">
      <div class="cal-bar">
        {onList && <Button id="cal-list" variant="ghost" class="cal-list" icon="chevron-left" type="button" onClick={onList}>{tr('calendar.toList')}</Button>}
        <Button type="button" onClick={() => { calendarAnchor.value = null; }}>{tr('calendar.today')}</Button>
        <span class="cal-step">
          <IconButton icon="chevron-left" class="cal-arrow" label={tr('calendar.prev')} onClick={() => { calendarAnchor.value = shift(mode, anchor, -1); }} />
          <IconButton icon="chevron-right" class="cal-arrow" label={tr('calendar.next')} onClick={() => { calendarAnchor.value = shift(mode, anchor, 1); }} />
        </span>
        <h2 class="cal-title">{titleOf(l, mode, from, to, anchor)}</h2>
        <SegmentedControl
          label={tr('calendar.modeLabel')}
          value={mode}
          onChange={(next) => { calendarMode.value = next; }}
          options={MODES.map((m) => ({ value: m, label: tr(MODE_KEY[m]) }))}
        />
        <Button variant="ghost" class="cal-sub-btn" type="button" onClick={() => setSubOpen(true)}>{tr('calendar.subscription.button')}</Button>
      </div>
      <Legend info={info} />
      {failed && <div class="panel rt-banner" role="status"><span>{tr('calendar.failed')}</span><Button type="button" onClick={load}>{tr('calendar.retry')}</Button></div>}
      {data && <Notes data={data} from={from} filter={filter} />}
      {mode === 'week' && <WeekView days={days} items={items} sources={sources} now={now} onDay={toDay} />}
      {mode === 'day' && <DayView day={from} items={items} sources={sources} now={now} />}
      {mode === 'month' && <MonthView days={days} month={new Date(anchor).getMonth()} items={items} sources={sources} now={now} onDay={toDay} />}
      {subOpen && <SubscriptionDialog onClose={() => setSubOpen(false)} />}
    </div>
  );
}
