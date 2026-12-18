import { useEffect } from 'preact/hooks';
import type { VNode } from 'preact';
import { ChartSurface, useActiveMark, useBoxWidth } from './surface.tsx';
import { AXIS_FONT, labelStep, level } from './scale.ts';

export interface CalendarChartProps {
  label: string;
  /** One value per day, `YYYY-MM-DD`, in order; a day with no value is `null` (an empty square). */
  days: readonly { date: string; value: number | null }[];
  /** Monday first, as the page writes them («L», «M»…). */
  weekdays: readonly string[];
  /** The twelve months, short («ene.»). */
  months: readonly string[];
  /** The ends of the legend: «menos» and «más». */
  less: string;
  more: string;
  format: (n: number) => string;
  /** A day as the page writes it in the tip («12 may. 2026»). */
  formatDate: (iso: string) => string;
  /** For a test to find it or a screen to place it; never to change its size or colour. */
  class?: string;
}

const STEPS = 5;
const DAY_COL = 18;

/** The weekday of a calendar date, Monday 0, without the time zone of whoever looks. */
const weekday = (iso: string) => (new Date(`${iso}T00:00:00Z`).getUTCDay() + 6) % 7;

/**
 * Every day of a period as a square of one hue, darker the more there is, in columns of weeks (Monday
 * on top): the shape of a year at a glance. The squares shrink to the width down to 9 px, and below
 * that the year slides sideways; the month names are written one of every two when they do not fit.
 */
export function CalendarChart({ label, days, weekdays, months, less, more, format, formatDate, class: cls }: CalendarChartProps): VNode {
  const [boxRef, width] = useBoxWidth();
  const { active, setActive, onKeyDown } = useActiveMark(days.length);
  const lead = days.length ? weekday(days[0]!.date) : 0;
  const weeks = Math.ceil((lead + days.length) / 7);
  // Never below 9 px a square: a narrow screen slides the year sideways rather than shrink it to dots.
  const cell = Math.max(9, Math.min(16, Math.floor((width - DAY_COL - 4) / Math.max(1, weeks))));
  const drawn = Math.max(width, DAY_COL + weeks * cell + 4);
  const sq = Math.max(3, cell - 2);
  const top = 18;
  const h = top + cell * 7 + 4;
  const max = Math.max(0, ...days.map((d) => d.value ?? 0));
  const pos = (i: number) => ({ col: Math.floor((lead + i) / 7), row: (lead + i) % 7 });
  // A month's name over the week its first day falls in.
  const starts = days.map((d, i) => ({ d, i })).filter(({ d, i }) => i === 0 || d.date.endsWith('-01'));
  const step = labelStep(starts.map(({ d }) => months[Number(d.date.slice(5, 7)) - 1] ?? ''), (cell * weeks) / Math.max(1, starts.length), AXIS_FONT);
  // Wider than its box: it opens on the latest weeks, and the lit day is kept in sight as the arrows move.
  useEffect(() => {
    const el = boxRef.current;
    if (el && drawn > width) el.scrollLeft = el.scrollWidth;
  }, [drawn, width]);
  useEffect(() => {
    const el = boxRef.current;
    if (!el || active === null) return;
    // The weekdays stay on the left as it slides: what they cover is out of sight too.
    const x = DAY_COL + pos(active).col * cell;
    if (x < el.scrollLeft + DAY_COL || x + cell > el.scrollLeft + el.clientWidth) el.scrollLeft = Math.max(0, x - DAY_COL - (el.clientWidth - DAY_COL) / 2);
  }, [active]);
  const tip = active === null ? null : {
    title: formatDate(days[active]!.date),
    lines: [{ text: days[active]!.value == null ? '—' : format(days[active]!.value!) }],
    x: DAY_COL + pos(active).col * cell,
    y: top + (pos(active).row + 1) * cell,
  };
  return (
    <ChartSurface label={label} boxRef={boxRef} onKeyDown={onKeyDown} onLeave={() => setActive(null)} tip={tip} width={width} class={['ds-calendar', cls ?? ''].filter(Boolean).join(' ')}>
      <div class="ds-calendar-row">
        {/* The weekdays apart, held on the left while the year slides under them. */}
        <svg width={DAY_COL} height={h} viewBox={`0 0 ${DAY_COL} ${h}`} aria-hidden="true" class="ds-chart-svg ds-calendar-weekdays">
          {weekdays.map((w, r) => (r % 2 === 0 || cell >= 12 ? (
            <text key={w + r} x={0} y={top + r * cell + sq / 2} dy="0.32em" class="ds-chart-text">{w}</text>
          ) : null))}
        </svg>
        <svg width={drawn - DAY_COL} height={h} viewBox={`${DAY_COL} 0 ${drawn - DAY_COL} ${h}`} aria-hidden="true" class="ds-chart-svg">
          {starts.map(({ d, i }, k) => (k % step === 0 ? (
            <text key={d.date} x={DAY_COL + pos(i).col * cell} y={12} class="ds-chart-text">{months[Number(d.date.slice(5, 7)) - 1]}</text>
          ) : null))}
          {days.map((d, i) => {
            const { col, row } = pos(i);
            const lv = level(d.value, max, STEPS);
            return (
              <rect
                key={d.date}
                x={DAY_COL + col * cell}
                y={top + row * cell}
                width={sq}
                height={sq}
                rx={Math.min(3, sq / 4)}
                class={`ds-calendar-day ${lv === null ? 'ds-calendar-day--none' : `ds-seq-${lv}`}${i === active ? ' ds-calendar-day--on' : ''}`}
                onMouseEnter={() => setActive(i)}
              />
            );
          })}
        </svg>
      </div>
      <div class="ds-calendar-legend" aria-hidden="true">
        <span>{less}</span>
        {Array.from({ length: STEPS }, (_, i) => <span key={i} class={`ds-calendar-key ds-seq-${i}`} />)}
        <span>{more}</span>
      </div>
    </ChartSurface>
  );
}
