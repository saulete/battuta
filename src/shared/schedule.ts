/**
 * The schedule picker's model (spec 6): a routine's five-field cron read as one of a few plain
 * modes, and a mode written back as a cron. A cron that fits none is «Avanzado» and keeps its
 * expression exactly, so a schedule the person did not touch is never rewritten. Pure: used by the
 * page and the tests.
 */
import { parseCron } from './cron.ts';

/** «Cada X horas»: the steps that divide the day evenly. */
export const HOUR_STEPS = [1, 2, 3, 4, 6, 8, 12] as const;
/** «Cada mes» stops at 28: every month has it (29–31 and «the last» go through «Avanzado»). */
export const MAX_MONTH_DAY = 28;

export type Schedule =
  | { mode: 'daily'; hour: number; minute: number }
  | { mode: 'weekdays'; hour: number; minute: number }
  /** Days of the week, 0 Sunday … 6 Saturday, ascending. */
  | { mode: 'days'; days: number[]; hour: number; minute: number }
  | { mode: 'monthly'; day: number; hour: number; minute: number }
  | { mode: 'hours'; every: number; minute: number }
  | { mode: 'advanced'; expr: string };

export type ScheduleMode = Schedule['mode'];

const num = (s: string, lo: number, hi: number): number | null => (/^\d{1,2}$/.test(s) && +s >= lo && +s <= hi ? +s : null);

/** The days of a plain list («1», «4,1», «7»), 7 read as Sunday; null for ranges, steps or a day said twice. */
function dayList(dow: string): number[] | null {
  if (!/^[0-7](,[0-7])*$/.test(dow)) return null;
  const days = dow.split(',').map((d) => +d % 7);
  if (new Set(days).size !== days.length) return null;
  return days.sort((a, b) => a - b);
}

/** A cron as the picker shows it; «Avanzado» when it fits no mode (or is not a valid cron). */
export function scheduleOf(expr: string): Schedule {
  const advanced: Schedule = { mode: 'advanced', expr };
  const f = expr.trim().split(/\s+/);
  if (f.length !== 5 || !parseCron(expr)) return advanced;
  const [mi, h, dom, mon, dow] = f as [string, string, string, string, string];
  const minute = num(mi, 0, 59);
  if (minute === null || mon !== '*') return advanced;
  // «Cada X horas»: every hour, or a step of the hour that divides the day.
  const step = h === '*' ? 1 : /^\*\/\d+$/.test(h) ? +h.slice(2) : null;
  if (step !== null) return dom === '*' && dow === '*' && (HOUR_STEPS as readonly number[]).includes(step) ? { mode: 'hours', every: step, minute } : advanced;
  const hour = num(h, 0, 23);
  if (hour === null) return advanced;
  if (dom === '*' && dow === '*') return { mode: 'daily', hour, minute };
  if (dom === '*' && dow === '1-5') return { mode: 'weekdays', hour, minute };
  const days = dom === '*' ? dayList(dow) : null;
  if (days) return { mode: 'days', days, hour, minute };
  const day = dow === '*' ? num(dom, 1, MAX_MONTH_DAY) : null;
  if (day !== null) return { mode: 'monthly', day, hour, minute };
  return advanced;
}

/**
 * A mode written as a cron. Days go Monday first and Sunday last, as the week is read; all seven are
 * «every day» and Monday to Friday is «weekdays». Throws on what the picker never offers.
 */
export function cronOf(s: Schedule): string {
  if (s.mode === 'advanced') return s.expr;
  const time = (hour: number, minute: number) => {
    if (!Number.isInteger(hour) || !Number.isInteger(minute) || hour < 0 || hour > 23 || minute < 0 || minute > 59) throw new Error('bad-time');
    return `${minute} ${hour}`;
  };
  switch (s.mode) {
    case 'daily': return `${time(s.hour, s.minute)} * * *`;
    case 'weekdays': return `${time(s.hour, s.minute)} * * 1-5`;
    case 'days': {
      const days = [...new Set(s.days)].filter((d) => Number.isInteger(d) && d >= 0 && d <= 6);
      if (!days.length) throw new Error('no-days');
      if (days.length === 7) return `${time(s.hour, s.minute)} * * *`;
      const week = days.sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7));
      if (week.join(',') === '1,2,3,4,5') return `${time(s.hour, s.minute)} * * 1-5`;
      return `${time(s.hour, s.minute)} * * ${week.join(',')}`;
    }
    case 'monthly':
      if (!Number.isInteger(s.day) || s.day < 1 || s.day > MAX_MONTH_DAY) throw new Error('bad-day');
      return `${time(s.hour, s.minute)} ${s.day} * *`;
    case 'hours':
      if (!(HOUR_STEPS as readonly number[]).includes(s.every)) throw new Error('bad-every');
      if (!Number.isInteger(s.minute) || s.minute < 0 || s.minute > 59) throw new Error('bad-time');
      return s.every === 1 ? `${s.minute} * * * *` : `${s.minute} */${s.every} * * *`;
  }
}
