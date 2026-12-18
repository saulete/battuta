import { nextRun } from '../shared/cron.ts';
import type { Routine } from './routines.ts';

/**
 * The routine calendar as an iCalendar feed (spec 6): a read-only `.ics` with the
 * coming runs of the local routines, for Google Calendar, Outlook and Apple Calendar. Pure: routines
 * in, text out; no file system, no clock of its own (`now` is handed over).
 *
 * Only what a calendar needs to show: a name and a time. Never the prompt, the command, the project
 * or a path, because any of them can hold data the routine works with. A paused routine has no
 * events. Every instant goes out in UTC with no VTIMEZONE, so the client shows it in its zone and a
 * change of daylight saving cannot move it: the cron is read in the server's zone, as the clock
 * does, and converting that instant to UTC keeps the same moment.
 */

/** How far ahead the feed looks. */
export const ICS_HORIZON_MS = 30 * 864e5;
/** Occurrences of one routine, at most. */
export const ICS_PER_ROUTINE = 50;
/** Events in the whole feed, at most. */
export const ICS_MAX_EVENTS = 500;

export interface IcsInput {
  /** The instant the feed is built at: occurrences from now, and DTSTAMP. */
  now: number;
  routines: Pick<Routine, 'id' | 'name' | 'schedule' | 'paused'>[];
}

/**
 * An instant as an iCalendar UTC date-time (`YYYYMMDDTHHMMSSZ`), read with the UTC getters so the
 * server's time zone never changes it.
 */
export function icsInstant(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}Z`;
}

/** A text value as RFC 5545 wants it: backslash first, then `;`, `,` and line breaks. */
export function icsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r\n|\r|\n/g, '\\n');
}

/**
 * Folds one content line at 75 octets, never in the middle of a UTF-8 character: continuation lines
 * begin with a single space, which counts in their 75.
 */
export function icsFoldLine(line: string): string {
  const parts: string[] = [];
  let current = '';
  let octets = 0;
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8');
    if (octets + n > 75) {
      parts.push(current);
      current = ` ${ch}`;
      octets = 1 + n;
    } else {
      current += ch;
      octets += n;
    }
  }
  parts.push(current);
  return parts.join('\r\n');
}

/** Every occurrence of `schedule` in [now, now + ICS_HORIZON_MS), at most `max`. */
export function upcomingRuns(schedule: string, now: number, max = ICS_PER_ROUTINE): number[] {
  const out: number[] = [];
  // nextRun is strictly after its argument: one ms before «now» lets a run at this very instant in.
  let t = nextRun(schedule, now - 1);
  const until = now + ICS_HORIZON_MS;
  while (t !== null && t < until && out.length < max) {
    out.push(t);
    t = nextRun(schedule, t);
  }
  return out;
}

/** The whole feed: the calendar's headers, one VEVENT per coming run, CRLF line endings. */
export function routineIcs(x: IcsInput): string {
  const lines: string[] = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//Battuta//Routine calendar//ES',
    'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Rutinas de Battuta',
    'REFRESH-INTERVAL;VALUE=DURATION:PT30M',
    'X-PUBLISHED-TTL:PT30M',
  ];
  const stamp = icsInstant(x.now);
  let total = 0;
  for (const r of x.routines) {
    // A paused routine has no next runs.
    if (r.paused) continue;
    for (const at of upcomingRuns(r.schedule, x.now)) {
      if (total >= ICS_MAX_EVENTS) break;
      lines.push(
        'BEGIN:VEVENT',
        `UID:${r.id}-${at}@battuta`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${icsInstant(at)}`,
        `DTEND:${icsInstant(at + 60_000)}`,
        `SUMMARY:${icsText(r.name)}`,
        'TRANSP:TRANSPARENT',
        'END:VEVENT',
      );
      total += 1;
    }
    if (total >= ICS_MAX_EVENTS) break;
  }
  lines.push('END:VCALENDAR');
  return lines.map(icsFoldLine).join('\r\n') + '\r\n';
}
