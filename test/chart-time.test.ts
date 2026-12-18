import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { formatWhen, parseWhen, partsIn, timeTicks, wallToUtc, zoneOk } from '../web/src/design/charts/time.ts';

const MAD = 'Europe/Madrid';
const iso = (ms: number) => new Date(ms).toISOString();

/** The same work under another zone of the machine: what is drawn never depends on it. */
function underZones<T>(work: () => T): T[] {
  const was = process.env.TZ;
  try {
    return ['UTC', 'America/Bogota', 'Asia/Tokyo', 'Pacific/Chatham'].map((tz) => { process.env.TZ = tz; return work(); });
  } finally {
    if (was === undefined) delete process.env.TZ; else process.env.TZ = was;
  }
}

describe('zoneOk', () => {
  it('knows a zone Intl knows, and says no to one misspelt', () => {
    assert.equal(zoneOk(MAD), true);
    assert.equal(zoneOk('UTC'), true);
    assert.equal(zoneOk('Europe/Madird'), false);
    assert.equal(zoneOk(''), false);
  });
});

describe('parseWhen', () => {
  it('reads a year, a month and a day as spans of the zone, from midnight to midnight', () => {
    const y = parseWhen('2024', MAD)!;
    assert.equal(y.precision, 'year');
    assert.equal(iso(y.start), '2023-12-31T23:00:00.000Z');
    assert.equal(iso(y.end), '2024-12-31T23:00:00.000Z');
    const m = parseWhen('2024-07', MAD)!;
    assert.equal(m.precision, 'month');
    assert.equal(iso(m.start), '2024-06-30T22:00:00.000Z', 'July in Madrid starts at 22:00 UTC (summer time)');
    assert.equal(iso(m.end), '2024-07-31T22:00:00.000Z');
    const d = parseWhen('2024-03-12', MAD)!;
    assert.equal(d.precision, 'day');
    assert.equal(d.end - d.start, 86_400_000);
    assert.equal(d.hasTime, false);
  });

  it('takes an instant with its zone as it is, and an hour without one as the given zone\'s clock', () => {
    const z = parseWhen('2024-12-14T11:30:00Z', MAD)!;
    assert.equal(iso(z.start), '2024-12-14T11:30:00.000Z');
    assert.equal(z.precision, 'second');
    assert.equal(z.hasTime, true);
    const off = parseWhen('2024-12-14T12:30+01:00', 'Asia/Tokyo')!;
    assert.equal(iso(off.start), '2024-12-14T11:30:00.000Z');
    assert.equal(off.precision, 'minute');
    const wall = parseWhen('2024-12-14T12:30', MAD)!;
    assert.equal(iso(wall.start), '2024-12-14T11:30:00.000Z', '12:30 in Madrid in winter is 11:30 UTC');
    assert.equal(wall.end - wall.start, 60_000);
  });

  it('refuses what is not a date', () => {
    for (const bad of ['', 'ayer', '2024-13', '2024-02-30', '2024-1-5', '24-01-01', '2024-01-01T25:00']) {
      assert.equal(parseWhen(bad, MAD), null, bad);
    }
  });

  it('gives the same instants whatever the zone of the machine', () => {
    const runs = underZones(() => ['2024', '2024-03', '2024-03-31', '2024-03-31T02:30', '2024-10-27T02:30', '2024-12-14T11:30:00Z']
      .map((s) => { const m = parseWhen(s, MAD)!; return [m.start, m.end]; }));
    for (const r of runs) assert.deepEqual(r, runs[0]);
  });

  it('puts an hour lost to the change of time just after the change, the same every time', () => {
    // 2024-03-31 02:30 does not exist in Madrid: the clock jumps from 02:00 to 03:00.
    const gap = parseWhen('2024-03-31T02:30', MAD)!;
    assert.equal(iso(gap.start), '2024-03-31T01:30:00.000Z');
    // 2024-10-27 02:30 happens twice; the first (summer) is taken.
    const twice = parseWhen('2024-10-27T02:30', MAD)!;
    assert.equal(iso(twice.start), '2024-10-27T00:30:00.000Z');
  });
});

describe('partsIn and wallToUtc', () => {
  it('turn an instant into the zone\'s clock and back', () => {
    const t = Date.UTC(2024, 6, 1, 10, 5);
    const p = partsIn(t, MAD);
    assert.deepEqual([p.y, p.mo, p.d, p.h, p.mi], [2024, 7, 1, 12, 5]);
    assert.equal(wallToUtc(2024, 7, 1, 12, 5, 0, MAD), t);
    assert.equal(partsIn(Date.UTC(2024, 0, 1, 2), 'Asia/Kolkata').mi, 30, 'a zone half an hour off');
  });
});

describe('timeTicks', () => {
  const at = (s: string) => parseWhen(s, MAD)!.start;
  const hhmm = (ticks: { t: number }[]) => ticks.map((k) => { const p = partsIn(k.t, MAD); return `${p.h}:${String(p.mi).padStart(2, '0')}`; });

  it('falls on round minutes of the zone, never on 12:21', () => {
    const { ticks, unit } = timeTicks(at('2024-12-14T12:15'), at('2024-12-14T13:30'), MAD, 6);
    assert.equal(unit, 'minute');
    assert.deepEqual(hhmm(ticks), ['12:15', '12:30', '12:45', '13:00', '13:15', '13:30']);
  });

  it('chooses years, months, days or hours by the span, each on its round step', () => {
    assert.equal(timeTicks(at('1979'), at('2026-12-15'), MAD, 8).unit, 'year');
    const yrs = timeTicks(at('1979'), at('2026-12-15'), MAD, 8).ticks.map((k) => partsIn(k.t, MAD).y);
    assert.ok(yrs.every((y) => y % 5 === 0 || y % 10 === 0), `round years: ${yrs.join(' ')}`);
    assert.equal(timeTicks(at('2024-01'), at('2025-06'), MAD, 8).unit, 'month');
    assert.equal(timeTicks(at('2024-03-01'), at('2024-03-20'), MAD, 8).unit, 'day');
    const hours = timeTicks(at('2024-03-12T00:00'), at('2024-03-13T00:00'), MAD, 6);
    assert.equal(hours.unit, 'hour');
    assert.deepEqual(hhmm(hours.ticks), ['0:00', '6:00', '12:00', '18:00', '0:00']);
  });

  it('keeps the hours of the zone across the change of time', () => {
    const { ticks } = timeTicks(at('2024-03-31T00:00'), at('2024-03-31T08:00'), MAD, 5);
    const labels = hhmm(ticks);
    assert.ok(!labels.includes('2:00'), `02:00 does not exist that night: ${labels.join(' ')}`);
    assert.equal(new Set(ticks.map((k) => k.t)).size, ticks.length, 'no tick twice');
  });

  it('marks the first tick of each larger unit, for the row above', () => {
    const { ticks } = timeTicks(at('2024-11-01'), at('2025-03-01'), MAD, 6);
    const majors = ticks.filter((k) => k.major).map((k) => partsIn(k.t, MAD));
    assert.deepEqual(majors.map((p) => `${p.y}-${p.mo}`), ['2024-11', '2025-1']);
  });

  it('gives the same ticks whatever the zone of the machine', () => {
    const runs = underZones(() => timeTicks(at('2024-10-26T18:00'), at('2024-10-27T12:00'), MAD, 8).ticks.map((k) => k.t));
    for (const r of runs) assert.deepEqual(r, runs[0]);
  });
});

describe('formatWhen', () => {
  it('writes an instant at its precision, in the given zone and language', () => {
    assert.equal(formatWhen(parseWhen('2024', MAD)!, MAD, 'es'), '2024');
    assert.match(formatWhen(parseWhen('2024-03', MAD)!, MAD, 'es'), /^mar\.? (de )?2024$/);
    assert.equal(formatWhen(parseWhen('2024-12-14T11:30:00Z', MAD)!, MAD, 'es'), '14 dic 2024, 12:30');
    assert.equal(formatWhen(parseWhen('2024-12-14T11:30:00Z', MAD)!, 'America/Bogota', 'es'), '14 dic 2024, 6:30');
    const runs = underZones(() => formatWhen(parseWhen('2024-12-14T23:30:00Z', MAD)!, MAD, 'en'));
    for (const r of runs) assert.equal(r, runs[0]);
    assert.match(runs[0]!, /Dec 15, 2024/);
  });
});
