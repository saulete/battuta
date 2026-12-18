import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ICS_HORIZON_MS, ICS_MAX_EVENTS, ICS_PER_ROUTINE, icsFoldLine, icsInstant, icsText, routineIcs, upcomingRuns,
} from '../src/core/routine-ics.ts';

// The cron is read in the server's zone, as the clock does. This file runs in its own process.
process.env.TZ = 'Europe/Madrid';

const at = (s: string) => new Date(s).getTime();
const starts = (ics: string) => [...ics.matchAll(/^DTSTART:(\S+)$/gm)].map((m) => m[1]!);
const events = (ics: string) => (ics.match(/^BEGIN:VEVENT$/gm) ?? []).length;
const r = (id: string, name: string, schedule: string, paused = false) => ({ id, name, schedule, paused });

test('a weekly routine gives its coming runs in UTC, one minute long and transparent', () => {
  const now = at('2026-11-10T12:00:00+01:00'); // a Tuesday
  const ics = routineIcs({ now, routines: [r('r1', 'resumen', '0 9 * * 1')] });
  // Monday 09:00 in Madrid (winter, +01:00) is 08:00 UTC; the client shows it in its own zone.
  assert.deepEqual(starts(ics).slice(0, 3), ['20261116T080000Z', '20261123T080000Z', '20261130T080000Z']);
  assert.match(ics, /^DTEND:20261116T080100Z$/m);
  assert.match(ics, /^SUMMARY:resumen$/m);
  assert.match(ics, /^TRANSP:TRANSPARENT$/m);
  assert.match(ics, /^DTSTAMP:20261110T110000Z$/m);
  assert.match(ics, new RegExp(`^UID:r1-${Date.UTC(2026, 10, 16, 8)}@battuta$`, 'm'));
  assert.match(ics, /^PRODID:-\/\/Battuta\/\/Routine calendar\/\/ES$/m);
  assert.match(ics, /^X-WR-CALNAME:Rutinas de Battuta$/m);
  assert.match(ics, /^REFRESH-INTERVAL;VALUE=DURATION:PT30M$/m);
  assert.match(ics, /^X-PUBLISHED-TTL:PT30M$/m);
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  assert.ok(!ics.includes('\n') || !/[^\r]\n/.test(ics), 'CRLF line endings');
});

test('a paused routine has no events; an empty calendar is still a valid one', () => {
  const now = at('2026-11-10T12:00:00+01:00');
  assert.equal(events(routineIcs({ now, routines: [r('r1', 'en pausa', '* * * * *', true)] })), 0);
  const empty = routineIcs({ now, routines: [] });
  assert.equal(empty, [
    'BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Battuta//Routine calendar//ES', 'CALSCALE:GREGORIAN',
    'X-WR-CALNAME:Rutinas de Battuta', 'REFRESH-INTERVAL;VALUE=DURATION:PT30M', 'X-PUBLISHED-TTL:PT30M', 'END:VCALENDAR', '',
  ].join('\r\n'));
});

test('an every-minute routine is capped at 50 in 30 days and the whole feed at 500', () => {
  const now = at('2026-11-10T12:00:00+01:00');
  assert.equal(events(routineIcs({ now, routines: [r('r1', 'cada minuto', '* * * * *')] })), ICS_PER_ROUTINE);
  assert.equal(upcomingRuns('* * * * *', now).length, ICS_PER_ROUTINE);
  // An hourly one is capped by its 50 too, long before the horizon runs out.
  assert.equal(upcomingRuns('0 * * * *', now).length, ICS_PER_ROUTINE);
  assert.ok(ICS_HORIZON_MS > ICS_PER_ROUTINE * 60_000);
  const many = Array.from({ length: 12 }, (_, i) => r(`r${i}`, `cada minuto ${i}`, '* * * * *'));
  assert.equal(events(routineIcs({ now, routines: many })), ICS_MAX_EVENTS);
});

test('names with commas, semicolons, backslashes, accents and line breaks are escaped and folded at 75 octets', () => {
  const now = at('2026-11-10T12:00:00+01:00');
  const name = 'Informes, ventas; ruta\\datos y café con leche; ' + 'muy largo con acentos íóú ñ '.repeat(6);
  const ics = routineIcs({ now, routines: [r('r1', name, '0 9 * * 1')] });
  assert.ok(ics.includes('SUMMARY:Informes\\, ventas\\; ruta\\\\datos y café con leche\\; '));
  assert.match(routineIcs({ now, routines: [r('r2', 'uno\ndos', '0 9 * * 1')] }), /^SUMMARY:uno\\ndos$/m);
  // No physical line over 75 octets, continuations begin with one space, and no character was cut.
  const lines = ics.split('\r\n');
  assert.equal(lines.at(-1), '');
  for (const line of lines) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, JSON.stringify(line));
  const physical = lines.filter(Boolean);
  const summaryAt = physical.findIndex((l) => l.startsWith('SUMMARY:'));
  assert.ok(summaryAt >= 0);
  assert.ok(physical[summaryAt + 1]?.startsWith(' '), 'a folded continuation');
  const unfolded = ics.replace(/\r\n /g, '');
  assert.ok(unfolded.includes(icsText(name)));
  assert.equal(icsText('a\\b;c,d\ne'), 'a\\\\b\\;c\\,d\\ne');
});

test('folding never splits a UTF-8 character', () => {
  const source = `Línea con muchos acentos: ${'áéíóúñ '.repeat(20)}`;
  const folded = icsFoldLine(source);
  const physical = folded.split('\r\n');
  for (const line of physical) assert.ok(Buffer.byteLength(line, 'utf8') <= 75);
  assert.equal(folded.replace(/\r\n /g, ''), source);
  assert.ok(!folded.includes('�'));
});

test('a routine with an empty or impossible schedule is skipped without throwing', () => {
  const now = at('2026-11-10T12:00:00+01:00');
  const ics = routineIcs({ now, routines: [r('r1', 'sin cron', ''), r('r2', 'imposible', '61 * * * *'), r('r3', 'tres campos', '* * *')] });
  assert.equal(events(ics), 0, 'no events for any of them');
  assert.match(ics, /^BEGIN:VCALENDAR\r$/m);
  assert.equal(upcomingRuns('', now).length, 0);
  assert.equal(upcomingRuns('61 * * * *', now).length, 0);
  assert.equal(upcomingRuns('* * *', now).length, 0);
  // The good ones still come out.
  assert.equal(events(routineIcs({ now, routines: [r('r4', 'buena', '0 9 * * 1')] })), 4);
});

test('the same scheduled instants come out in UTC whatever the server time zone is', () => {
  const now = Date.UTC(2026, 10, 10, 11, 0, 0); // 12:00 in Madrid, 06:00 in New York
  const routines = [r('r1', 'cada media hora', '*/30 * * * *')];
  process.env.TZ = 'Europe/Madrid';
  const madrid = routineIcs({ now, routines });
  process.env.TZ = 'America/New_York';
  const newYork = routineIcs({ now, routines });
  process.env.TZ = 'Europe/Madrid';
  assert.deepEqual(starts(madrid), starts(newYork), 'same UTC instants in both zones');
  assert.equal(starts(madrid)[0], '20261110T110000Z', 'the run at this very instant is included, in UTC');
  assert.ok(starts(madrid).every((s) => /^\d{8}T\d{6}Z$/.test(s)), 'UTC, no VTIMEZONE');
  assert.ok(!madrid.includes('VTIMEZONE'));
  assert.equal(icsInstant(now), '20261110T110000Z');
});
